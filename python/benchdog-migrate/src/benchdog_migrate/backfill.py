"""The pace of the backfill."""

from .types import BackfillConfig, BackfillJob, BackfillSignals, BatchDecision, Throttle


def next_batch(job: BackfillJob, config: BackfillConfig, signals: BackfillSignals) -> BatchDecision:
    """What the backfill runner does next: run a batch, wait, or pause.

    It is pure. The runner reads the signals and calls it before each batch. A signal that is
    not there does not stop the run.
    """
    throttle = config["throttle"]
    limits = config["limits"]
    if "observe_guard" in throttle and signals.get("observeGuard") == "harm":
        return {"action": "pause", "reason": "observe_guard"}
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
    for reason, is_over in over:
        if reason in throttle and is_over:
            return {"action": "wait", "reason": reason, "sleepMs": config["backoffMs"]}
    batch_size = job["batchSize"]
    last = signals.get("lastBatchMs")
    if last is not None:
        if last > config["targetBatchMs"]:
            batch_size = max(config["minBatch"], batch_size // 2)
        elif last * 2 < config["targetBatchMs"]:
            batch_size = min(config["maxBatch"], (batch_size * 3) // 2)
    return {
        "action": "run",
        "batchSize": batch_size,
        "sleepMs": config["sleepMs"] if "fixed" in throttle else 0,
    }
