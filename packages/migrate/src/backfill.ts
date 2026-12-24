import type { BackfillConfig, BackfillSignals, BatchDecision, Throttle } from './types.js'

/**
 * What the backfill runner does next: run a batch, wait, or pause. It is pure. The runner
 * reads the signals and calls it before each batch.
 *
 * A signal that is not there does not stop the run.
 */
export function nextBatch(
  job: { batchSize: number },
  config: BackfillConfig,
  signals: BackfillSignals,
): BatchDecision {
  const uses = (name: Throttle): boolean => config.throttle.includes(name)
  const { limits } = config
  if (uses('observe_guard') && signals.observeGuard === 'harm') {
    return { action: 'pause', reason: 'observe_guard' }
  }
  const over: [Throttle, boolean][] = [
    [
      'replication_lag',
      signals.replicationLagMs != null && signals.replicationLagMs > limits.replicationLagMs,
    ],
    ['lock_waits', signals.lockWaits != null && signals.lockWaits > limits.lockWaits],
    ['load', signals.load != null && signals.load > limits.load],
    ['api_allocation', signals.apiRemaining != null && signals.apiRemaining < limits.apiRemaining],
  ]
  for (const [reason, isOver] of over) {
    if (uses(reason) && isOver) return { action: 'wait', reason, sleepMs: config.backoffMs }
  }
  let batchSize = job.batchSize
  const last = signals.lastBatchMs
  if (last != null) {
    if (last > config.targetBatchMs) {
      batchSize = Math.max(config.minBatch, Math.floor(batchSize / 2))
    } else if (last * 2 < config.targetBatchMs) {
      batchSize = Math.min(config.maxBatch, Math.floor((batchSize * 3) / 2))
    }
  }
  return { action: 'run', batchSize, sleepMs: uses('fixed') ? config.sleepMs : 0 }
}
