import { Db } from '@benchdog-ts/migrate-node'
import type { Executor } from '@benchdog-ts/migrate-node'

import type { SalesforceClient } from './client.js'
import { OptionError } from './errors.js'
import { positiveInteger } from './identifiers.js'
import { JOBS_TABLE } from './tables.js'

/** One allocation of `/limits`. `share` is `remaining / max`, or null when `max` is 0. */
export interface Allocation {
  max: number
  remaining: number
  share: number | null
}

/** The records and the errors of the recent ingest jobs of this package. */
export interface ErrorMix {
  jobs: number
  processed: number
  failed: number
  /** `failed / processed`, or 0 when no record was processed. */
  failedShare: number
  /** The count of failed records for each error code, for example `UNABLE_TO_LOCK_ROW`. */
  codes: Record<string, number>
}

export interface Signals {
  /** Each allocation that the org returned, by the name of the org. */
  allocations: Record<string, Allocation>
  /** Null when `signals` got no executor. */
  errorMix: ErrorMix | null
}

export interface SignalsOptions {
  /** The database with the job log. With no executor, `errorMix` is null. */
  executor?: Executor
  /** The number of recent jobs in the error mix. */
  recentJobs?: number
}

export interface ThrottleOptions {
  /** The names of the allocations to watch, as `/limits` of the org returns them. */
  limit: string | readonly string[]
  /** The work stops when the remaining share of one allocation is below this: 0 to 1. */
  floor: number
}

export interface ThrottleState {
  paused: boolean
  /** The reason for the pause, for a log. */
  reason: string | null
}

export const DEFAULT_RECENT_JOBS = 10

/** Reads `/limits`. It keeps each entry that has a numeric `Max` and `Remaining`. */
export async function allocations(client: SalesforceClient): Promise<Record<string, Allocation>> {
  const result: Record<string, Allocation> = {}
  for (const [name, value] of Object.entries(await client.limits())) {
    const entry = value as { Max?: unknown; Remaining?: unknown } | null
    if (entry === null || typeof entry !== 'object') continue
    const { Max: max, Remaining: remaining } = entry
    if (typeof max !== 'number' || typeof remaining !== 'number') continue
    result[name] = { max, remaining, share: max > 0 ? remaining / max : null }
  }
  return result
}

/** The error mix of the most recent finished jobs in the job log. */
export async function errorMix(
  executor: Executor,
  recentJobs = DEFAULT_RECENT_JOBS,
): Promise<ErrorMix> {
  const limit = positiveInteger(recentJobs, 'recentJobs')
  const rows = await new Db(executor).select(
    `SELECT processed, failed, errors FROM ${JOBS_TABLE} WHERE finished_at IS NOT NULL
     ORDER BY finished_at DESC, job_id DESC LIMIT ${limit}`,
  )
  const mix: ErrorMix = { jobs: rows.length, processed: 0, failed: 0, failedShare: 0, codes: {} }
  for (const row of rows) {
    mix.processed += Number(row.processed ?? 0)
    mix.failed += Number(row.failed ?? 0)
    const codes = JSON.parse(typeof row.errors === 'string' ? row.errors : '{}') as Record<
      string,
      number
    >
    for (const [code, count] of Object.entries(codes)) {
      mix.codes[code] = (mix.codes[code] ?? 0) + count
    }
  }
  mix.failedShare = mix.processed > 0 ? mix.failed / mix.processed : 0
  return mix
}

/** The throttle signals: the allocations that remain, and the error mix of the recent jobs. */
export async function signals(
  client: SalesforceClient,
  options: SignalsOptions = {},
): Promise<Signals> {
  return {
    allocations: await allocations(client),
    errorMix: options.executor ? await errorMix(options.executor, options.recentJobs) : null,
  }
}

/**
 * Reads `/limits` and compares each watched allocation with the floor. With no throttle
 * option, it sends no request. A name that the org did not return is an error.
 */
export async function throttleState(
  client: SalesforceClient,
  throttle: ThrottleOptions | undefined,
): Promise<ThrottleState> {
  if (throttle === undefined) return { paused: false, reason: null }
  const names = throttleNames(throttle)
  const current = await allocations(client)
  for (const name of names) {
    const allocation = current[name]
    if (allocation === undefined) {
      throw new OptionError(`The org did not return the limit ${JSON.stringify(name)}.`)
    }
    if (allocation.share !== null && allocation.share < throttle.floor) {
      return {
        paused: true,
        reason: `${name} has ${allocation.remaining} of ${allocation.max} left, below the floor ${throttle.floor}.`,
      }
    }
  }
  return { paused: false, reason: null }
}

/** The names of the watched limits. It checks the limit names and the floor. */
function throttleNames(throttle: ThrottleOptions): string[] {
  const names = typeof throttle.limit === 'string' ? [throttle.limit] : [...throttle.limit]
  if (names.length === 0) throw new OptionError('The throttle needs one limit name at least.')
  if (typeof throttle.floor !== 'number' || !(throttle.floor >= 0 && throttle.floor <= 1)) {
    throw new OptionError('The throttle floor must be a number from 0 to 1.')
  }
  return names
}
