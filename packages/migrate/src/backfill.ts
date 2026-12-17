import type {
  BackfillConfig,
  BackfillLimits,
  BackfillSignals,
  BatchDecision,
  Throttle,
} from './types.js'

/** The throttles that a signal can trip, and the test of each against its limit. */
const LIMIT_CHECKS: [Throttle, (signals: BackfillSignals, limits: BackfillLimits) => boolean][] = [
  [
    'replication_lag',
    (s, l) => s.replicationLagMs != null && s.replicationLagMs > l.replicationLagMs,
  ],
  ['lock_waits', (s, l) => s.lockWaits != null && s.lockWaits > l.lockWaits],
  ['load', (s, l) => s.load != null && s.load > l.load],
  ['api_allocation', (s, l) => s.apiRemaining != null && s.apiRemaining < l.apiRemaining],
]

/** The size of the next batch: half after a slow batch, and one and a half after a fast one. */
function adaptSize(
  size: number,
  lastMs: number | null | undefined,
  config: BackfillConfig,
): number {
  if (lastMs == null) return size
  if (lastMs > config.targetBatchMs) return Math.max(config.minBatch, Math.floor(size / 2))
  if (lastMs * 2 < config.targetBatchMs) {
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
  const { limits } = config
  if (uses('observe_guard') && signals.observeGuard === 'harm') {
    return { action: 'pause', reason: 'observe_guard' }
  }
  // Each limit is read before the throttles are tested, as the first version did.
  const over = LIMIT_CHECKS.map(([reason, isOver]) => [reason, isOver(signals, limits)] as const)
  for (const [reason, isOver] of over) {
    if (uses(reason) && isOver) return { action: 'wait', reason, sleepMs: config.backoffMs }
  }
  const batchSize = adaptSize(job.batchSize, signals.lastBatchMs, config)
  return { action: 'run', batchSize, sleepMs: uses('fixed') ? config.sleepMs : 0 }
}
