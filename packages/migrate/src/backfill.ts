import type { BackfillConfig, BackfillSignals, BatchDecision, Throttle } from './types.js'

const isAbove = (value: number | null | undefined, limit: number): boolean =>
  value != null && value > limit

/** The first throttle of the plan whose signal is over its limit. */
function throttleOver(config: BackfillConfig, signals: BackfillSignals): Throttle | undefined {
  const { limits } = config
  const { apiRemaining } = signals
  const over: [Throttle, boolean][] = [
    ['replication_lag', isAbove(signals.replicationLagMs, limits.replicationLagMs)],
    ['lock_waits', isAbove(signals.lockWaits, limits.lockWaits)],
    ['load', isAbove(signals.load, limits.load)],
    ['api_allocation', apiRemaining != null && apiRemaining < limits.apiRemaining],
  ]
  return over.find(([name, isOver]) => isOver && config.throttle.includes(name))?.[0]
}

/** A smaller batch after a slow batch, and a larger batch after a fast one. */
function nextSize(size: number, config: BackfillConfig, last: number | null | undefined): number {
  if (last == null) return size
  if (last > config.targetBatchMs) return Math.max(config.minBatch, Math.floor(size / 2))
  if (last * 2 < config.targetBatchMs) {
    return Math.min(config.maxBatch, Math.floor((size * 3) / 2))
  }
  return size
}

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
  if (uses('observe_guard') && signals.observeGuard === 'harm') {
    return { action: 'pause', reason: 'observe_guard' }
  }
  const reason = throttleOver(config, signals)
  if (reason) return { action: 'wait', reason, sleepMs: config.backoffMs }
  return {
    action: 'run',
    batchSize: nextSize(job.batchSize, config, signals.lastBatchMs),
    sleepMs: uses('fixed') ? config.sleepMs : 0,
  }
}
