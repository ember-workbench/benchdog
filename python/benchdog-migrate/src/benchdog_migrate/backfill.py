"""The pace of the backfill."""

from .types import (
    BackfillConfig,
    BackfillJob,
    BackfillLimits,
    BackfillSignals,
    BatchDecision,
    Throttle,
)


def next_batch(job: BackfillJob, config: BackfillConfig, signals: BackfillSignals) -> BatchDecision:
    """What the backfill runner does next: run a batch, wait, or pause.

    It is pure. The runner reads the signals and calls it before each batch. A signal that is
    not there does not stop the run.
    """
    throttle = config["throttle"]
    limits = config["limits"]
    if "observe_guard" in throttle and signals.get("observeGuard") == "harm":
        return {"action": "pause", "reason": "observe_guard"}
    for reason in _over_limits(limits, signals):
        if reason in throttle:
            return {"action": "wait", "reason": reason, "sleepMs": config["backoffMs"]}
    return {
        "action": "run",
        "batchSize": _batch_size(job, config, signals),
        "sleepMs": config["sleepMs"] if "fixed" in throttle else 0,
    }


def _over_limits(limits: BackfillLimits, signals: BackfillSignals) -> list[Throttle]:
    """The signals that are over their limit, in the order of the checks."""
    lag = signals.get("replicationLagMs")
    lock_waits = signals.get("lockWaits")
    load = signals.get("load")
    api_remaining = signals.get("apiRemaining")
    over: list[tuple[Throttle, bool]] = [
        ("replication_lag", lag is not None and lag > limits["replicationLagMs"]),
        ("lock_waits", lock_waits is not None and lock_waits > limits["lockWaits"]),
        ("load", load is not None and load > limits["load"]),
        ("api_allocation", api_remaining is not None and api_remaining < limits["apiRemaining"]),
    ]
    return [reason for reason, is_over in over if is_over]


def _batch_size(job: BackfillJob, config: BackfillConfig, signals: BackfillSignals) -> int:
    """The size of the next batch: half after a slow batch, one and a half after a fast one."""
    batch_size = job["batchSize"]
    last = signals.get("lastBatchMs")
    if last is None:
        return batch_size
    if last > config["targetBatchMs"]:
        return max(config["minBatch"], batch_size // 2)
    if last * 2 < config["targetBatchMs"]:
        return min(config["maxBatch"], (batch_size * 3) // 2)
    return batch_size
