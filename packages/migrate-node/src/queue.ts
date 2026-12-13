import type { BackfillOptions, BackfillOutcome } from './backfill.js'
import type { Runtime } from './runtime.js'

/** The part of a BullMQ job that the processor reads. */
export interface BackfillJobLike {
  data: { id: string }
}

export interface BackfillProcessorOptions extends BackfillOptions {
  /**
   * Puts the next run in the queue, for example `id => queue.add('backfill', { id })`. With
   * it, each run has a time budget, so a deploy or a restart does not stop the backfill.
   */
  enqueue?: (id: string) => unknown
  /** The time budget of one run, in seconds. The default is 50 when `enqueue` is there. */
  budgetSeconds?: number
}

export interface BackfillJobResult {
  id: string
  outcome: BackfillOutcome
  rowsDone: number
}

const BUDGET_SECONDS = 50

/**
 * The backfill as a queue processor. BullMQ takes it as it is:
 *
 *   new Worker('benchdog_migrate', backfillProcessor(runtime, { enqueue }), { connection })
 *
 * The data of a job is `{ id }`. With no `enqueue`, one job runs the backfill to its end.
 */
export function backfillProcessor(
  runtime: Runtime,
  options: BackfillProcessorOptions = {},
): (job: BackfillJobLike) => Promise<BackfillJobResult> {
  const { enqueue, budgetSeconds, ...runner } = options
  const budget = budgetSeconds ?? (enqueue ? BUDGET_SECONDS : undefined)
  return async job => {
    const { id } = job.data
    const outcome = await runtime
      .backfillRunner(id, runner)
      .run(budget === undefined ? {} : { budgetSeconds: budget })
    if (outcome === 'budget') await enqueue?.(id)
    const row = await runtime.ledger.job(id, 'backfill')
    return { id, outcome, rowsDone: row?.rows_done ?? 0 }
  }
}

/**
 * Runs the backfill of a migration in this process, for an app with no queue. With no budget
 * it runs to the end: `done`, `stopped`, `paused` or `failed`.
 */
export function runBackfill(
  runtime: Runtime,
  id: string,
  options: BackfillOptions & { budgetSeconds?: number } = {},
): Promise<BackfillOutcome> {
  const { budgetSeconds, ...runner } = options
  return runtime
    .backfillRunner(id, runner)
    .run(budgetSeconds === undefined ? {} : { budgetSeconds })
}
