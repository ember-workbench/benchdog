import type { BooleanKey, FlagDeclarations, ValueOf } from './define.js'
import { evaluate } from './evaluate.js'
import { clientPayload } from './payload.js'
import type { ClientPayload } from './payload.js'
import type { ChangeFeed, FlagStore } from './store.js'
import { mergeUsage } from './usage.js'
import type { UsageEntry, UsageStore } from './usage.js'
import type { Actor, Context, EvaluationResult, FlagSet, GroupRegistry } from './types.js'

/** Options for {@link createBenchdog}. */
export interface BenchdogOptions<D extends FlagDeclarations> {
  store: FlagStore
  environment: string
  /** The flag declarations from {@link defineFlags}. They give types and type checks. */
  flags?: D
  groups?: GroupRegistry
  /** Loads the flag set again when another process reports a change. */
  feed?: ChangeFeed
  /** Loads the flag set again at this interval, for hosts with no feed (serverless). */
  pollIntervalMs?: number
  clock?: () => number
  random?: () => number
  /**
   * Records when each flag was last evaluated, for the stale-flag report. The client counts in
   * memory and writes to the store every `flushIntervalMs` (default 60 seconds), so evaluation
   * does no I/O. Call `flushUsage()` before the process ends.
   */
  usage?: { store: UsageStore; flushIntervalMs?: number }
  /** Called after each evaluation, for example with `createExposureLogger` (OBSERVE.md section 2). */
  onEvaluation?: (key: string, variation: string | null, actor: Actor | undefined) => void
}

/** A Benchdog client: it keeps a snapshot of one environment and evaluates from it. */
export interface Benchdog<D extends FlagDeclarations> {
  /** Resolves after the first load. */
  ready(): Promise<void>
  /** Loads the flag set again now. */
  refresh(): Promise<void>
  /** Resolves when no load is in progress. */
  settled(): Promise<void>
  /** Is a boolean flag on for the actor? `false` before the first load. */
  enabled(key: BooleanKey<D>, actor?: Actor, context?: Omit<Context, 'actor'>): boolean
  /** The value of a flag, or `defaultValue` on an error. */
  value<K extends keyof D & string>(
    key: K,
    actor: Actor | undefined,
    defaultValue: ValueOf<D[K]>,
    context?: Omit<Context, 'actor'>,
  ): ValueOf<D[K]>
  /** The full result (SPEC section 5.2). */
  details<K extends keyof D & string>(
    key: K,
    actor?: Actor,
    defaultValue?: ValueOf<D[K]>,
    context?: Omit<Context, 'actor'>,
  ): EvaluationResult<ValueOf<D[K]> | undefined>
  /**
   * The names of the registered groups whose predicate is true for the actor. Each predicate runs
   * once. Give the result as `memberOf` in the context, so that the next evaluations do not call
   * the predicates again (SPEC section 5.5).
   */
  groupsFor(actor: Actor): string[]
  /** The client payload for an actor (SPEC section 9). */
  payload(actor?: Actor): ClientPayload
  /** The current snapshot. */
  readonly snapshot: FlagSet
  /** Calls `listener` after each load. Returns a function that removes it. */
  onChange(listener: () => void): () => void
  /** Writes the usage counts to the usage store now. */
  flushUsage(): Promise<void>
  /** Stops the feed subscription and the poll and flush timers. */
  close(): void
}

/** In Node, a timer must not keep the process alive. Browsers return a number, so they skip it. */
function unrefTimer(timer: unknown): void {
  if (timer && typeof timer === 'object' && 'unref' in timer && typeof timer.unref === 'function') {
    timer.unref()
  }
}

interface UsageRecorder {
  record(key: string, variation: string | null): void
  flush(): Promise<void>
  timer: ReturnType<typeof setInterval> | undefined
}

/** The usage counts of the evaluations, and the timer that writes them to the usage store. */
function createUsageRecorder(options: BenchdogOptions<FlagDeclarations>): UsageRecorder {
  const { environment, clock } = options
  const counts = new Map<string, UsageEntry>()
  const record = (key: string, variation: string | null) => {
    const now = new Date((clock ?? Date.now)()).toISOString()
    counts.set(
      key,
      mergeUsage(counts.get(key), {
        flag: key,
        lastEvaluatedAt: now,
        lastVariation: variation,
        count: 1,
      }),
    )
  }
  const flush = async () => {
    if (!options.usage || counts.size === 0) return
    const entries = [...counts.values()]
    counts.clear()
    try {
      await options.usage.store.record(environment, entries)
    } catch (error) {
      // The store did not confirm the write, so the counts wait for the next flush.
      for (const entry of entries) counts.set(entry.flag, mergeUsage(counts.get(entry.flag), entry))
      throw error
    }
  }
  const timer = options.usage
    ? setInterval(
        () => void flush().catch(() => undefined),
        options.usage.flushIntervalMs ?? 60_000,
      )
    : undefined
  unrefTimer(timer)
  return { record, flush, timer }
}

/** The flag set that the client reads, and the queue of its loads. */
function createSnapshotSource({ store, environment }: BenchdogOptions<FlagDeclarations>) {
  let snapshot: FlagSet = { environment, flags: {}, segments: {} }
  let pending: Promise<void> = Promise.resolve()
  const listeners = new Set<() => void>()

  const load = async (): Promise<void> => {
    snapshot = await store.load(environment)
    for (const listener of listeners) listener()
  }
  return {
    get snapshot() {
      return snapshot
    },
    refresh(): Promise<void> {
      const next = pending.then(load, load)
      pending = next.catch(() => undefined)
      return next
    },
    settled: () => pending,
    onChange(listener: () => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

/**
 * Creates a client for one environment:
 *
 * ```ts
 * const benchdog = createBenchdog({ store, environment: 'production', flags })
 * await benchdog.ready()
 * if (benchdog.enabled('new-checkout', { id: `user:${user.id}` })) { ... }
 * ```
 */
export function createBenchdog<D extends FlagDeclarations = FlagDeclarations>(
  options: BenchdogOptions<D>,
): Benchdog<D> {
  const { environment, flags, groups, clock, random } = options
  const source = createSnapshotSource(options)
  const { refresh } = source
  const first = refresh()

  const unsubscribe = options.feed?.subscribe(environment, () => void refresh())
  const timer =
    options.pollIntervalMs === undefined
      ? undefined
      : setInterval(() => void refresh(), options.pollIntervalMs)
  unrefTimer(timer)

  const evaluateOptions = { groups, ...(clock ? { clock } : {}), ...(random ? { random } : {}) }

  const usage = createUsageRecorder(options)

  const details = <K extends keyof D & string>(
    key: K,
    actor?: Actor,
    defaultValue?: ValueOf<D[K]>,
    context: Omit<Context, 'actor'> = {},
  ) => {
    const result = evaluate(
      source.snapshot,
      key,
      { ...context, ...(actor ? { actor } : {}) },
      defaultValue,
      {
        ...evaluateOptions,
        expectedType: flags?.[key]?.type,
      },
    )
    if (options.usage && result.reason !== 'ERROR') usage.record(key, result.variation)
    options.onEvaluation?.(key, result.variation, actor)
    return result
  }

  return {
    ready: () => first,
    refresh,
    settled: source.settled,
    enabled: (key, actor, context) => details(key, actor, false as never, context).value === true,
    value: (key, actor, defaultValue, context) =>
      details(key, actor, defaultValue, context).value as typeof defaultValue,
    details,
    groupsFor: actor =>
      Object.entries(groups ?? {})
        .filter(([, predicate]) => predicate(actor) === true)
        .map(([name]) => name),
    payload: actor => clientPayload(source.snapshot, actor ? { actor } : {}, evaluateOptions),
    get snapshot() {
      return source.snapshot
    },
    onChange: source.onChange,
    flushUsage: usage.flush,
    close() {
      unsubscribe?.()
      if (timer) clearInterval(timer)
      if (usage.timer) clearInterval(usage.timer)
    },
  }
}
