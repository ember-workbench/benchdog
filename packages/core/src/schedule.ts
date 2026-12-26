import { applySchedule } from './evaluate.js'
import type { FlagStore } from './store.js'

/** The audit actor of the scheduler. */
export const SCHEDULER_ACTOR = { id: 'benchdog:scheduler', name: 'Scheduler' }

/**
 * Writes each due schedule step into its flag, with a `schedule.apply` audit entry. The evaluator
 * already applies due steps at read time, so this changes no result: it keeps the stored flag the
 * same as what users get, and puts the change in the audit log. Returns the changed flag keys.
 */
export async function applyDueSchedules(
  store: FlagStore,
  environment: string,
  now = Date.now(),
): Promise<string[]> {
  const set = await store.load(environment)
  const changed: string[] = []
  for (const flag of Object.values(set.flags)) {
    const { flag: next, applied } = applySchedule(flag, now)
    if (applied.length === 0) continue
    await store.write(
      environment,
      { kind: 'putFlag', flag: next },
      {
        actor: SCHEDULER_ACTOR,
        source: 'worker',
        action: 'schedule.apply',
        reason: `Scheduled change at ${applied.map(s => s.at).join(', ')}`,
      },
    )
    changed.push(flag.key)
  }
  return changed
}

/** Options for {@link startScheduler}. */
export interface SchedulerOptions {
  store: FlagStore
  environments: string[]
  /** Default 60 seconds. */
  intervalMs?: number
  clock?: () => number
  /** Called with each error. The scheduler keeps running. */
  onError?: (error: unknown) => void
}

/**
 * Runs {@link applyDueSchedules} for each environment at an interval, in a long-running Node
 * process. Serverless hosts call the cron route of the admin API instead. Returns `stop`.
 */
export function startScheduler(options: SchedulerOptions): () => void {
  const { store, environments, clock = Date.now } = options
  let running = false
  const tick = async () => {
    if (running) return
    running = true
    try {
      for (const env of environments) {
        // One environment that fails must not stop the next ones.
        try {
          await applyDueSchedules(store, env, clock())
        } catch (error) {
          options.onError?.(error)
        }
      }
    } finally {
      running = false
    }
  }
  const timer = setInterval(() => void tick(), options.intervalMs ?? 60_000)
  const handle: unknown = timer
  if (
    handle &&
    typeof handle === 'object' &&
    'unref' in handle &&
    typeof handle.unref === 'function'
  ) {
    handle.unref()
  }
  void tick()
  return () => clearInterval(timer)
}
