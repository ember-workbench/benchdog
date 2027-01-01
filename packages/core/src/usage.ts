import type { Flag, FlagSet } from './types.js'

/** When a flag was last evaluated, and how often, in one environment. */
export interface UsageEntry {
  flag: string
  lastEvaluatedAt: string
  lastVariation: string | null
  count: number
}

/** Where usage is kept. `record` adds counts and keeps the latest evaluation. */
export interface UsageStore {
  record(environment: string, entries: UsageEntry[]): Promise<void>
  list(environment: string): Promise<UsageEntry[]>
}

/** Adds one entry to another: the counts add, and the later evaluation wins. */
export function mergeUsage(a: UsageEntry | undefined, b: UsageEntry): UsageEntry {
  if (!a) return { ...b }
  const later = a.lastEvaluatedAt >= b.lastEvaluatedAt ? a : b
  return {
    flag: b.flag,
    lastEvaluatedAt: later.lastEvaluatedAt,
    lastVariation: later.lastVariation,
    count: a.count + b.count,
  }
}

/** Usage in memory. */
export class MemoryUsageStore implements UsageStore {
  readonly #items = new Map<string, Map<string, UsageEntry>>()

  async record(environment: string, entries: UsageEntry[]) {
    const env = this.#items.get(environment) ?? new Map<string, UsageEntry>()
    for (const entry of entries) env.set(entry.flag, mergeUsage(env.get(entry.flag), entry))
    this.#items.set(environment, env)
  }

  async list(environment: string) {
    return [...(this.#items.get(environment)?.values() ?? [])].map(e => ({ ...e }))
  }
}

/** The usage of one flag, and whether it is stale. */
export interface FlagUsage {
  lastEvaluatedAt: string | null
  lastVariation: string | null
  count: number
  stale: boolean
  staleReason?: string
}

/** Each way that a flag can give different actors different values. */
const TARGETING: ((flag: Flag) => boolean)[] = [
  flag => (flag.gates?.actors?.length ?? 0) > 0,
  flag => (flag.gates?.groups?.length ?? 0) > 0,
  flag => flag.gates?.expression != null,
  flag => (flag.gates?.percentageOfActors ?? 0) > 0,
  flag => (flag.gates?.percentageOfTime ?? 0) > 0,
  flag => (flag.rules?.length ?? 0) > 0,
  flag => flag.fallthrough !== undefined && 'rollout' in flag.fallthrough,
  flag => (flag.schedule?.length ?? 0) > 0,
]

const uniform = (set: FlagSet, key: string): boolean => {
  const flag = set.flags[key]!
  if (flag.enabled === false) return true
  const g = flag.gates ?? {}
  if (g.boolean === true || (g.percentageOfActors ?? 0) >= 100) return true
  return !TARGETING.some(targets => targets(flag))
}

const usageOf = (u: UsageEntry | undefined, reason: string | undefined): FlagUsage => {
  const base = {
    lastEvaluatedAt: u?.lastEvaluatedAt ?? null,
    lastVariation: u?.lastVariation ?? null,
    count: u?.count ?? 0,
  }
  return reason === undefined
    ? { ...base, stale: false }
    : { ...base, stale: true, staleReason: reason }
}

const staleReason = (sameForAll: boolean, unused: boolean, days: number): string | undefined => {
  if (sameForAll) return `The same for everyone for ${days} days`
  if (unused) return `Not evaluated for ${days} days`
  return undefined
}

/**
 * Finds the flags to remove from the code: a flag that gives every actor the same value and did
 * not change for `days`, or a flag that no one evaluated for `days`. `lastChanged` maps each flag
 * to the time of its last audit entry.
 */
export function staleFlags(
  set: FlagSet,
  usage: UsageEntry[],
  lastChanged: Record<string, string>,
  options: { now?: number; days?: number } = {},
): Record<string, FlagUsage> {
  const now = options.now ?? Date.now()
  const days = options.days ?? 30
  const limit = now - days * 86_400_000
  const byFlag = new Map(usage.map(u => [u.flag, u]))
  const reasonOf = (key: string, u: UsageEntry | undefined): string | undefined => {
    const changed = lastChanged[key] ? Date.parse(lastChanged[key]) : now
    const lastUse = u ? Date.parse(u.lastEvaluatedAt) : changed
    return staleReason(uniform(set, key) && changed < limit, lastUse < limit, days)
  }
  const result: Record<string, FlagUsage> = {}
  for (const key of Object.keys(set.flags)) {
    const u = byFlag.get(key)
    result[key] = usageOf(u, reasonOf(key, u))
  }
  return result
}
