"""Scheduled changes (``packages/core/src/schedule.ts``)."""

import time
from typing import Any

from .evaluate import apply_schedule, due_steps
from .store import FlagStore

SCHEDULER_ACTOR: dict[str, Any] = {"id": "benchdog:scheduler", "name": "Scheduler"}
"""The audit actor of the scheduler."""


def apply_due_schedules(store: FlagStore, environment: str, now: float | None = None) -> list[str]:
    """Writes each due schedule step into its flag, with a ``schedule.apply`` audit entry.

    The evaluator already applies due steps at read time, so this changes no result. It keeps the
    stored flag the same as what users get, and puts the change in the audit log. Gives the keys
    of the changed flags. Run it from cron: ``manage.py benchdog_schedules`` in Django.
    """
    now = time.time() if now is None else now
    changed: list[str] = []
    for flag in store.load(environment)["flags"].values():
        due = due_steps(flag, now)
        if not due:
            continue
        store.write(
            environment,
            {"kind": "putFlag", "flag": apply_schedule(flag, now)},
            {
                "actor": SCHEDULER_ACTOR,
                "source": "worker",
                "action": "schedule.apply",
                "reason": "Scheduled change at " + ", ".join(step["at"] for _at, _i, step in due),
            },
        )
        changed.append(flag["key"])
    return changed
