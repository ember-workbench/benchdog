"""What the app does in a phase."""

from .types import Behaviour, Phase, Status


def behaviour(phase: Phase, status: Status, variant: str | None) -> Behaviour:
    """What the app does in a phase.

    `variant` is the variation of the managed flag of the migration (`old`, `shadow` or `new`),
    or None when the flag store gives no answer.

    The phase sets the write mode. The flag only selects the read mode, and only in the phases
    that have a choice. With no answer from the flag, the app reads the old side.
    """
    backfill = phase == "backfilling" and status == "active"
    if phase in ("planned", "expanded", "rolled_back"):
        return {"write": "old", "authority": "old", "read": "old", "backfill": backfill}
    if phase in ("dual_writing", "backfilling", "backfilled"):
        return {"write": "both", "authority": "old", "read": "old", "backfill": backfill}
    moved = variant == "shadow" or variant == "new"
    if phase == "verifying":
        return {
            "write": "both",
            "authority": "old",
            "read": "shadow" if moved else "old",
            "backfill": backfill,
        }
    if phase == "reads_ramping":
        if variant == "shadow":
            return {"write": "both", "authority": "old", "read": "shadow", "backfill": backfill}
        if variant == "new":
            return {"write": "both", "authority": "old", "read": "new", "backfill": backfill}
        return {"write": "both", "authority": "old", "read": "old", "backfill": backfill}
    if phase in ("cut_over", "soaking"):
        return {
            "write": "both",
            "authority": "new",
            "read": "new" if moved else "old",
            "backfill": backfill,
        }
    return {"write": "new", "authority": "new", "read": "new", "backfill": backfill}
