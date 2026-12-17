import { behaviour, nextBatch } from '@benchdog-ts/migrate'
import type { Manifest } from '@benchdog-ts/migrate/compiler'

import { AUTOMATION, Control } from './control.js'
import { CrossStore } from './cross-store.js'
import { num } from './db.js'
import { MigrateError } from './errors.js'
import type { JobRow } from './ledger.js'
import { crossStore, statementOf } from './manifest.js'
import type { Runtime } from './runtime.js'

/** How a run of the backfill ended. */
export type BackfillOutcome = 'done' | 'stopped' | 'paused' | 'failed' | 'budget'

export interface BackfillOptions {
  /** Waits for a number of milliseconds. The tests give one that does not wait. */
  sleep?: (ms: number) => Promise<void> | void
}

export interface BackfillRunOptions {
  /** The run stops after this number of seconds, with the outcome `budget`. */
  budgetSeconds?: number
  /** The run stops after this number of batches, with the outcome `budget`. */
  maxBatches?: number
}

const MAX_ATTEMPTS = 3

const wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

/** What a run knows about its batches. */
interface Progress {
  batches: number
  lastMs: number | null
}

/** True when the run used its batches or its time. */
function overBudget(options: BackfillRunOptions, batches: number, started: number): boolean {
  const { maxBatches, budgetSeconds } = options
  if (maxBatches !== undefined && batches >= maxBatches) return true
  return budgetSeconds !== undefined && performance.now() - started >= budgetSeconds * 1000
}

/**
 * The backfill runner. It copies the old side to the new side in key ranges. The cursor of
 * the job moves in the transaction of each batch, so a batch runs one time.
 */
export class BackfillRunner {
  readonly #runtime: Runtime
  readonly #manifest: Manifest
  readonly #sleep: (ms: number) => Promise<void> | void

  constructor(runtime: Runtime, manifest: Manifest, options: BackfillOptions = {}) {
    this.#runtime = runtime
    this.#manifest = manifest
    this.#sleep = options.sleep ?? wait
  }

  /**
   * Runs batches. It gives `done`, `stopped` (the phase or the status does not permit the
   * backfill), `paused`, `failed` or `budget` (the time or the batch limit ended).
   */
  async run(options: BackfillRunOptions = {}): Promise<BackfillOutcome> {
    const started = performance.now()
    const progress: Progress = { batches: 0, lastMs: null }
    for (;;) {
      if (!(await this.#backfillPhase())) return 'stopped'
      const job = await this.#currentJob()
      if (job.status === 'succeeded') return this.#finish()
      const outcome = await this.#step(job, progress)
      if (outcome !== null) return outcome
      if (overBudget(options, progress.batches, started)) return 'budget'
    }
  }

  /** The pass before the verify phase: it copies the rows that came after the end of the job. */
  async finalize(who: string): Promise<void> {
    const ledger = this.#runtime.ledger
    const id = this.#manifest.id
    const job = await ledger.job(id, 'backfill')
    if (!job || job.status !== 'succeeded') {
      throw new MigrateError(`The backfill of ${id} did not end.`)
    }
    // The scan of a cross-store plan has no second pass: the dual write has the new keys.
    if (crossStore(this.#manifest)) return ledger.finalizedBy(id, who)
    while ((await this.batch((await ledger.job(id, 'backfill'))!, job.batch_size)) !== 'done') {
      // The next range.
    }
    await ledger.finalizedBy(id, who)
  }

  /** One range. It gives `done` when there are no more rows. */
  async batch(job: JobRow, size: number): Promise<'done' | 'ran'> {
    const { db, ledger } = this.#runtime
    if (crossStore(this.#manifest)) {
      return new CrossStore(this.#runtime, this.#manifest).backfillBatch(job, size)
    }
    const lo: unknown = job.cursor === null ? null : JSON.parse(job.cursor)
    const hi = await this.#rangeEnd(lo, size)
    if (hi == null) {
      await ledger.updateJob(job.id, {
        status: 'succeeded',
        finished_at: ledger.stamp(),
        throttle_reason: null,
      })
      return 'done'
    }
    await db.transaction(async () => {
      const rows = await this.#copy(lo, hi)
      await ledger.updateJob(job.id, {
        cursor: JSON.stringify(hi),
        rows_done: job.rows_done + rows,
        batch_size: size,
        status: 'running',
        attempts: 0,
        throttle_reason: null,
        last_error: null,
      })
    })
    return 'ran'
  }

  get #control(): Control {
    return new Control(this.#runtime, this.#manifest)
  }

  /** One turn of the loop. It gives the outcome that ends the run, or null to go on. */
  async #step(job: JobRow, progress: Progress): Promise<BackfillOutcome | null> {
    const ledger = this.#runtime.ledger
    const signals = await this.#runtime.signals(this.#manifest)
    const decision = nextBatch({ batchSize: job.batch_size }, this.#manifest.backfill, {
      ...signals,
      ...(progress.lastMs === null ? {} : { lastBatchMs: progress.lastMs }),
    })
    if (decision.action === 'pause') {
      await ledger.updateJob(job.id, { throttle_reason: decision.reason })
      await this.#control.change('pause', {
        actor: AUTOMATION,
        reason: `backfill: ${decision.reason}`,
      })
      return 'paused'
    }
    if (decision.action === 'wait') {
      await ledger.updateJob(job.id, { throttle_reason: decision.reason })
      await this.#sleep(decision.sleepMs)
      return null
    }
    const before = performance.now()
    const outcome = await this.#attempt(job, decision.batchSize)
    if (outcome === 'failed') return 'failed'
    if (outcome === 'done') return this.#finish()
    if (outcome === 'ran') progress.lastMs = Math.round(performance.now() - before)
    progress.batches += 1
    if (decision.sleepMs > 0) await this.#sleep(decision.sleepMs)
    return null
  }

  async #backfillPhase(): Promise<boolean> {
    const state = await this.#runtime.freshState(this.#manifest.id)
    return behaviour(state.phase, state.status, null).backfill
  }

  async #currentJob(): Promise<JobRow> {
    const { db, ledger } = this.#runtime
    const id = this.#manifest.id
    let job = await ledger.job(id, 'backfill')
    if (!job || job.status === 'cancelled') {
      job = await ledger.createJob(id, 'backfill', this.#manifest.backfill.batch)
    }
    if (job.started_at === null) {
      // Redis has no count of the keys with a prefix.
      const total = crossStore(this.#manifest)
        ? null
        : num((await db.run(statementOf(this.#manifest, 'total'))).rows[0]?.n)
      await ledger.updateJob(job.id, {
        started_at: ledger.stamp(),
        rows_total: total,
        status: 'running',
      })
    }
    return job
  }

  async #rangeEnd(lo: unknown, size: number): Promise<unknown> {
    const name = lo === null ? 'rangeEndFirst' : 'rangeEnd'
    const result = await this.#runtime.db.run(statementOf(this.#manifest, name), {
      lo,
      limit: size,
    })
    return result.rows[0]?.hi
  }

  async #copy(lo: unknown, hi: unknown): Promise<number> {
    const { db } = this.#runtime
    const suffix = lo === null ? 'First' : ''
    const hook = this.#runtime.hookOf(this.#manifest, 'forward')
    if (hook === null) {
      const statement = statementOf(this.#manifest, `backfillForward${suffix}`)
      return (await db.run(statement, { lo, hi })).affected
    }
    const { rows } = await db.run(statementOf(this.#manifest, `lockRange${suffix}`), { lo, hi })
    for (const row of rows) await this.#runtime.writeHook(this.#manifest, row, hook, 'forward')
    return rows.length
  }

  async #attempt(job: JobRow, size: number): Promise<'done' | 'ran' | 'retry' | 'failed'> {
    try {
      return await this.batch(job, size)
    } catch (error) {
      const { ledger } = this.#runtime
      const attempts = job.attempts + 1
      const failed = attempts >= MAX_ATTEMPTS
      const message = error instanceof Error ? error.message : String(error)
      const name = error instanceof Error ? error.name : 'Error'
      await ledger.updateJob(job.id, {
        attempts,
        last_error: `${name}: ${message}`.slice(0, 2000),
        status: failed ? 'failed' : 'running',
      })
      if (failed) {
        await this.#control.change('fail', {
          actor: AUTOMATION,
          reason: `backfill: ${message}`.slice(0, 500),
        })
        return 'failed'
      }
      await this.#sleep(this.#manifest.backfill.backoffMs)
      return 'retry'
    }
  }

  async #finish(): Promise<'done'> {
    await this.#control.autoAdvance()
    return 'done'
  }
}
