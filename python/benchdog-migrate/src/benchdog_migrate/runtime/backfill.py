"""The backfill runner."""

import json
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Final, cast

from .. import behaviour, next_batch
from ..types import BackfillSignals
from .errors import MigrateError
from .manifest import Manifest, Row
from .sync import Sync

if TYPE_CHECKING:
    from .control import Control
    from .core import Runtime

MAX_ATTEMPTS: Final = 3


def _sleep(ms: float) -> None:
    time.sleep(ms / 1000.0)


@dataclass
class _Pace:
    """The state of one run: when it started, the batches that it ran and the limits."""

    started: float
    budget_seconds: float | None
    max_batches: int | None
    batches: int = 0
    last_ms: int | None = None

    def over(self) -> bool:
        """True when the batch limit or the time limit ended."""
        if self.max_batches is not None and self.batches >= self.max_batches:
            return True
        return (
            self.budget_seconds is not None
            and time.monotonic() - self.started >= self.budget_seconds
        )


class BackfillRunner:
    """Copies the old side to the new side in key ranges.

    The cursor of the job moves in the transaction of each batch, so a batch runs one time.
    """

    def __init__(
        self, runtime: "Runtime", manifest: Manifest, sleeper: Callable[[float], None] = _sleep
    ) -> None:
        self._runtime = runtime
        self._manifest = manifest
        self._sleeper = sleeper
        self._sync = Sync(runtime, manifest)

    def run(self, budget_seconds: float | None = None, max_batches: int | None = None) -> str:
        """Runs batches.

        It gives "done", "stopped" (the phase or the status does not permit the backfill),
        "paused", "failed" or "budget" (the time or the batch limit ended).
        """
        pace = _Pace(time.monotonic(), budget_seconds, max_batches)
        while True:
            ended = self._step(pace)
            if ended is not None:
                return ended
            if pace.over():
                return "budget"

    def _step(self, pace: "_Pace") -> str | None:
        """One turn of the run: the result when the run ends, or None to go on."""
        if not self._backfill_phase():
            return "stopped"
        job = self._current_job()
        if job["status"] == "succeeded":
            return self._finish()
        decision = self._decide(job, pace.last_ms)
        if decision["action"] == "pause":
            return self._pause(job, decision["reason"])
        if decision["action"] == "wait":
            self._ledger.update_job(job["id"], {"throttle_reason": decision["reason"]})
            self._sleeper(decision["sleepMs"])
            return None
        return self._run_batch(pace, job, decision)

    def _decide(self, job: Row, last_ms: int | None) -> Any:
        signals = self._runtime.signals(self._manifest)
        if last_ms is not None:
            signals["lastBatchMs"] = last_ms
        return next_batch(
            {"batchSize": int(job["batch_size"])},
            self._manifest.backfill,
            cast(BackfillSignals, signals),
        )

    def _run_batch(self, pace: "_Pace", job: Row, decision: Any) -> str | None:
        before = time.monotonic()
        outcome = self._attempt(job, decision["batchSize"])
        if outcome == "failed":
            return outcome
        if outcome == "done":
            return self._finish()
        if outcome == "ran":
            pace.last_ms = round((time.monotonic() - before) * 1000)
        pace.batches += 1
        if decision["sleepMs"] > 0:
            self._sleeper(decision["sleepMs"])
        return None

    def finalize(self, who: str) -> None:
        """The pass before the verify phase.

        It copies the rows that came after the end of the job.
        """
        job = self._ledger.job(self._id, "backfill")
        if job is None or job["status"] != "succeeded":
            raise MigrateError(f"The backfill of {self._id} did not end.")
        size = int(job["batch_size"])
        while self.batch(cast(Row, self._ledger.job(self._id, "backfill")), size) != "done":
            pass
        self._ledger.finalized_by(self._id, who)

    def batch(self, job: Row, size: int) -> str:
        """One range. It gives "done" when there are no more rows."""
        low = json.loads(job["cursor"]) if job["cursor"] else None
        high = self._range_end(low, size)
        if high is None:
            self._ledger.update_job(
                job["id"],
                {"status": "succeeded", "finished_at": self._ledger.now(), "throttle_reason": None},
            )
            return "done"
        with self._db.transaction():
            rows = self._copy(low, high)
            self._ledger.update_job(
                job["id"],
                {
                    "cursor": json.dumps(high, default=str),
                    "rows_done": int(job["rows_done"]) + rows,
                    "batch_size": size,
                    "status": "running",
                    "attempts": 0,
                    "throttle_reason": None,
                    "last_error": None,
                },
            )
        return "ran"

    @property
    def _id(self) -> str:
        return self._manifest.id

    @property
    def _db(self) -> Any:
        return self._runtime.db

    @property
    def _ledger(self) -> Any:
        return self._runtime.ledger

    def _control(self) -> "Control":
        from .control import Control

        return Control(self._runtime, self._manifest)

    def _backfill_phase(self) -> bool:
        state = self._runtime.fresh_state(self._id)
        return behaviour(state["phase"], state["status"], None)["backfill"]

    def _current_job(self) -> Row:
        job: Row | None = self._ledger.job(self._id, "backfill")
        if job is None or job["status"] == "cancelled":
            job = self._ledger.create_job(
                self._id, "backfill", batch_size=self._manifest.backfill["batch"]
            )
        assert job is not None
        if job["started_at"] is None:
            total = int(self._db.run(self._manifest.statement("total"))[0]["n"])
            self._ledger.update_job(
                job["id"],
                {"started_at": self._ledger.now(), "rows_total": total, "status": "running"},
            )
        return job

    def _range_end(self, low: Any, size: int) -> Any:
        if low is None:
            rows = self._db.run(self._manifest.statement("rangeEndFirst"), {"limit": size})
        else:
            rows = self._db.run(self._manifest.statement("rangeEnd"), {"lo": low, "limit": size})
        return rows[0]["hi"]

    def _copy(self, low: Any, high: Any) -> int:
        suffix = "First" if low is None else ""
        binds = {"lo": low, "hi": high}
        hook = self._manifest.hook("forward")
        if hook is None:
            statement = self._manifest.statement(f"backfillForward{suffix}")
            return int(self._db.run_update(statement, binds))
        rows = self._db.run(self._manifest.statement(f"lockRange{suffix}"), binds)
        for row in rows:
            self._sync.write_hook(row, hook, "forward")
        return len(rows)

    def _attempt(self, job: Row, size: int) -> str:
        from .control import AUTOMATION

        try:
            return self.batch(job, size)
        except Exception as error:
            attempts = int(job["attempts"]) + 1
            failed = attempts >= MAX_ATTEMPTS
            self._ledger.update_job(
                job["id"],
                {
                    "attempts": attempts,
                    "last_error": f"{type(error).__name__}: {error}"[:2000],
                    "status": "failed" if failed else "running",
                },
            )
            if failed:
                self._control().change("fail", actor=AUTOMATION, reason=f"backfill: {error}"[:500])
                return "failed"
            self._sleeper(self._manifest.backfill["backoffMs"])
            return "retry"

    def _pause(self, job: Row, reason: str) -> str:
        from .control import AUTOMATION

        self._ledger.update_job(job["id"], {"throttle_reason": reason})
        self._control().change("pause", actor=AUTOMATION, reason=f"backfill: {reason}")
        return "paused"

    def _finish(self) -> str:
        self._control().auto_advance()
        return "done"
