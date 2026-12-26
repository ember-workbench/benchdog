import { GENESIS_HASH, sealAuditEntry } from './audit.js'
import type { AuditAction, AuditEntry, AuditSource } from './audit.js'
import { own } from './own.js'
import type { Expression, Flag, FlagSet, Json } from './types.js'

/** What a backend can do. The dashboard hides the controls for a missing capability. */
export type Capability =
  | 'boolean'
  | 'actors'
  | 'groups'
  | 'percentageOfActors'
  | 'percentageOfTime'
  | 'expressions'
  | 'variants'
  | 'jsonValues'
  | 'segments'
  | 'environments'
  | 'schedules'
  | 'approvals'
  | 'prerequisites'
  | 'nativeAudit'
  | 'write'

/** All capabilities: the Benchdog stores have each one. */
export const ALL_CAPABILITIES: readonly Capability[] = [
  'boolean',
  'actors',
  'groups',
  'percentageOfActors',
  'percentageOfTime',
  'expressions',
  'variants',
  'jsonValues',
  'segments',
  'environments',
  'schedules',
  'approvals',
  'prerequisites',
  'write',
]

/** One change to a flag set. */
export type Change =
  | { kind: 'putFlag'; flag: Flag }
  | { kind: 'deleteFlag'; key: string }
  | { kind: 'putSegment'; name: string; expression: Expression }
  | { kind: 'deleteSegment'; name: string }

/** Who made a change, from where, and why. It goes into the audit entry. */
export interface AuditInput {
  actor: { id: string; name?: string }
  source: AuditSource
  reason?: string
  /** The action, when it is not the plain one (`flag.kill`, `flag.promote`, `schedule.apply`, `rollout.*`). */
  action?: AuditAction
}

/** Thrown when a change names a flag or segment that does not exist. */
export class NotFoundError extends Error {
  override name = 'NotFoundError'
}

/**
 * A place that keeps flag sets. `write` MUST apply the change and append its audit entry in one
 * step (one transaction in a database store).
 */
export interface FlagStore {
  readonly capabilities: readonly Capability[]
  /** The flag set of an environment. An unknown environment is an empty flag set. */
  load(environment: string): Promise<FlagSet>
  /** A tag that changes on each write to the environment. */
  version(environment: string): Promise<string>
  write(environment: string, change: Change, audit: AuditInput): Promise<AuditEntry>
  /** The audit entries of an environment, oldest first. */
  auditLog(environment: string): Promise<AuditEntry[]>
}

/** Tells other processes that an environment changed (Redis pub/sub, Postgres NOTIFY, SSE). */
export interface ChangeFeed {
  subscribe(environment: string, listener: () => void): () => void
  publish(environment: string): Promise<void>
}

const isoSeconds = (ms: number): string => new Date(ms).toISOString().replace(/\.000Z$/, 'Z')

const asJson = (value: unknown): { [key: string]: Json } | null =>
  value === undefined ? null : (structuredClone(value) as { [key: string]: Json })

type Described = {
  action: AuditAction
  flag?: string
  segment?: string
  before: unknown
  after: unknown
}

function describePutFlag(set: FlagSet, flag: Flag): Described {
  const before = own(set.flags, flag.key)
  return { action: before ? 'flag.update' : 'flag.create', flag: flag.key, before, after: flag }
}

function describeDeleteFlag(set: FlagSet, key: string): Described {
  const before = own(set.flags, key)
  if (!before) throw new NotFoundError(`No flag "${key}"`)
  return { action: 'flag.delete', flag: key, before, after: undefined }
}

function describePutSegment(set: FlagSet, name: string, expression: Expression): Described {
  const before = own(set.segments ?? {}, name)
  return {
    action: before === undefined ? 'segment.create' : 'segment.update',
    segment: name,
    before: before === undefined ? undefined : { expression: before },
    after: { expression },
  }
}

function describeDeleteSegment(set: FlagSet, name: string): Described {
  const before = own(set.segments ?? {}, name)
  if (before === undefined) throw new NotFoundError(`No segment "${name}"`)
  return {
    action: 'segment.delete',
    segment: name,
    before: { expression: before },
    after: undefined,
  }
}

/** The audit entry for a change, before it is sealed. A store calls this inside its write. */
export function describeChange(set: FlagSet, change: Change): Described {
  switch (change.kind) {
    case 'putFlag':
      return describePutFlag(set, change.flag)
    case 'deleteFlag':
      return describeDeleteFlag(set, change.key)
    case 'putSegment':
      return describePutSegment(set, change.name, change.expression)
    case 'deleteSegment':
      return describeDeleteSegment(set, change.name)
  }
}

/** Applies a change to a copy of a flag set. */
export function applyChange(set: FlagSet, change: Change): FlagSet {
  const next: FlagSet = { ...set, flags: { ...set.flags }, segments: { ...set.segments } }
  switch (change.kind) {
    case 'putFlag':
      next.flags[change.flag.key] = change.flag
      break
    case 'deleteFlag':
      delete next.flags[change.key]
      break
    case 'putSegment':
      next.segments![change.name] = change.expression
      break
    case 'deleteSegment':
      delete next.segments![change.name]
      break
  }
  return next
}

/** Builds and seals the next audit entry of a chain. */
// skillsaw-exempt CQ-PARAM: Public API. A change of the parameters breaks the callers.
export async function nextAuditEntry(
  environment: string,
  last: AuditEntry | undefined,
  set: FlagSet,
  change: Change,
  input: AuditInput,
  now: number,
): Promise<AuditEntry> {
  const { action, flag, segment, before, after } = describeChange(set, change)
  return sealAuditEntry(
    {
      seq: (last?.seq ?? 0) + 1,
      at: isoSeconds(now),
      environment,
      ...(flag === undefined ? {} : { flag }),
      ...(segment === undefined ? {} : { segment }),
      action: input.action ?? action,
      actor: input.actor,
      source: input.source,
      ...(input.reason === undefined ? {} : { reason: input.reason }),
      before: asJson(before),
      after: asJson(after),
    },
    last?.hash ?? GENESIS_HASH,
  )
}

/** A store in memory, for tests, the guide's live demo and single-process apps. */
export class MemoryStore implements FlagStore {
  readonly capabilities = ALL_CAPABILITIES
  readonly #sets = new Map<string, FlagSet>()
  readonly #logs = new Map<string, AuditEntry[]>()
  readonly #versions = new Map<string, number>()
  readonly #clock: () => number
  #queue: Promise<unknown> = Promise.resolve()

  constructor(options: { clock?: () => number } = {}) {
    this.#clock = options.clock ?? Date.now
  }

  async load(environment: string): Promise<FlagSet> {
    return structuredClone(this.#sets.get(environment) ?? { environment, flags: {}, segments: {} })
  }

  async version(environment: string): Promise<string> {
    return String(this.#versions.get(environment) ?? 0)
  }

  write(environment: string, change: Change, audit: AuditInput): Promise<AuditEntry> {
    // One write at a time, so that two writes cannot take the same seq.
    const result = this.#queue.then(async () => {
      const set = await this.load(environment)
      const log = this.#logs.get(environment) ?? []
      const entry = await nextAuditEntry(environment, log.at(-1), set, change, audit, this.#clock())
      this.#sets.set(environment, structuredClone(applyChange(set, change)))
      this.#logs.set(environment, [...log, entry])
      this.#versions.set(environment, (this.#versions.get(environment) ?? 0) + 1)
      return structuredClone(entry)
    })
    this.#queue = result.catch(() => undefined)
    return result
  }

  async auditLog(environment: string): Promise<AuditEntry[]> {
    return structuredClone(this.#logs.get(environment) ?? [])
  }
}

/** A change feed inside one process. */
export class MemoryChangeFeed implements ChangeFeed {
  readonly #listeners = new Map<string, Set<() => void>>()

  subscribe(environment: string, listener: () => void): () => void {
    const set = this.#listeners.get(environment) ?? new Set()
    set.add(listener)
    this.#listeners.set(environment, set)
    return () => set.delete(listener)
  }

  async publish(environment: string): Promise<void> {
    for (const listener of this.#listeners.get(environment) ?? []) listener()
  }
}
