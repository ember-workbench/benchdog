"""What the app does in a phase."""

from collections.abc import Mapping
from typing import Final, Literal

from ._lookup import find
from .types import Behaviour, Phase, ReadMode, Status

_Write = Literal["old", "both", "new"]
_Authority = Literal["old", "new"]

_OLD: Final = ("old", "old")
_BOTH: Final = ("both", "old")
_MOVED: Final = ("both", "new")
_MODES: Final[Mapping[str, tuple[_Write, _Authority]]] = {
    "planned": _OLD,
    "expanded": _OLD,
    "rolled_back": _OLD,
    "dual_writing": _BOTH,
    "backfilling": _BOTH,
    "backfilled": _BOTH,
    "verifying": _BOTH,
    "reads_ramping": _BOTH,
    "cut_over": _MOVED,
    "soaking": _MOVED,
}
"""The write mode and the authority of each phase. A phase that is not here is the last one."""

_READ_OLD: Final = (
    "planned",
    "expanded",
    "rolled_back",
    "dual_writing",
    "backfilling",
    "backfilled",
)


def _read_mode(phase: Phase, variant: str | None) -> ReadMode:
    if phase in _READ_OLD:
        return "old"
    if phase == "reads_ramping":
        return "shadow" if variant == "shadow" else "new" if variant == "new" else "old"
    if phase == "verifying":
        return "shadow" if variant in ("shadow", "new") else "old"
    if phase in ("cut_over", "soaking"):
        return "new" if variant in ("shadow", "new") else "old"
    return "new"


def behaviour(phase: Phase, status: Status, variant: str | None) -> Behaviour:
    """What the app does in a phase.

    `variant` is the variation of the managed flag of the migration (`old`, `shadow` or `new`),
    or None when the flag store gives no answer.

    The phase sets the write mode. The flag only selects the read mode, and only in the phases
    that have a choice. With no answer from the flag, the app reads the old side.
    """
    write, authority = find(_MODES, phase) or ("new", "new")
    return {
        "write": write,
        "authority": authority,
        "read": _read_mode(phase, variant),
        "backfill": phase == "backfilling" and status == "active",
    }
