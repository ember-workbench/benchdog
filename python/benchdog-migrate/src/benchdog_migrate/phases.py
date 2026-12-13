"""The phase machine: the gates, the edges and `transition`."""

from collections.abc import Mapping
from typing import Final

from .types import (
    PHASES,
    STATUSES,
    Facts,
    Gate,
    MigrationState,
    Phase,
    TransitionRequest,
    TransitionResult,
    VerifyPolicy,
)

_ALL_PHASES: Final[tuple[str, ...]] = (*PHASES, "rolled_back")
_TERMINAL: Final[tuple[str, ...]] = ("closed", "rolled_back")
_ACTIONS: Final[tuple[str, ...]] = (
    "advance",
    "retreat",
    "rollback",
    "pause",
    "resume",
    "fail",
    "retry",
)

GATES: Final[Mapping[Phase, tuple[Gate, ...]]] = {
    "expanded": ("expand_applied",),
    "dual_writing": ("writers_ready",),
    "backfilling": ("writers_ready", "old_builds_drained"),
    "backfilled": ("jobs_succeeded",),
    "verifying": ("backfill_finalized",),
    "reads_ramping": (
        "invariants_passed",
        "offline_mismatches",
        "full_diff_passed",
        "shadow_mismatches",
    ),
    "cut_over": ("reads_at_100",),
    "soaking": ("reverse_verify_running",),
    "cleanup_merged": (
        "soak_elapsed",
        "reverse_mismatches",
        "reference_scan_clean",
        "cleanup_deployed",
    ),
    "contracted": ("drop_applied",),
    "closed": ("flag_archived", "scaffolding_removed"),
}
"""The gates of each forward edge, by the phase that the edge enters."""

AUTOMATION_OK: Final[tuple[Phase, ...]] = ("backfilled", "soaking", "contracted", "closed")
"""The forward edges that do not change what the app reads or writes. Automation can take them."""

APPROVAL: Final[tuple[Phase, ...]] = ("cut_over", "cleanup_merged")
"""The forward edges that need the approval of a second person."""

RETREATS: Final[Mapping[Phase, tuple[Phase, ...]]] = {
    "reads_ramping": ("verifying",),
    "cut_over": ("verifying",),
    "soaking": ("verifying",),
    "verifying": ("backfilling",),
    "backfilled": ("backfilling",),
}
"""The edges back. A person or automation can take them, in each status."""

ROLLBACK_FROM: Final[tuple[Phase, ...]] = (
    "planned",
    "expanded",
    "dual_writing",
    "backfilling",
    "backfilled",
    "verifying",
)
"""The phases that a person can roll back from: the app still reads the old side."""


def _number(value: object) -> bool:
    """True for an int or a float. A bool is not a number."""
    return isinstance(value, int | float) and not isinstance(value, bool)


def _is(value: object, number: int) -> bool:
    """True when `value` is a number that is equal to `number`. `False` is not 0."""
    return _number(value) and value == number


def _same(a: object, b: object) -> bool:
    """True when the two values are numbers and are equal."""
    return _number(a) and _number(b) and a == b


def gate_open(gate: Gate, facts: Facts, policy: VerifyPolicy) -> bool:
    """True when the facts open the gate. A fact that is not there, or is None, closes it."""
    if gate == "expand_applied":
        return facts.get("expandApplied") is True
    if gate == "writers_ready":
        writers = facts.get("writers")
        return (
            writers is not None
            and writers["registered"] >= 1
            and _same(writers["ready"], writers["registered"])
        )
    if gate == "old_builds_drained":
        return facts.get("oldBuildsDrained") is True
    if gate == "jobs_succeeded":
        jobs = facts.get("jobs")
        return jobs is not None and jobs["total"] >= 1 and _same(jobs["succeeded"], jobs["total"])
    if gate == "backfill_finalized":
        return _is(facts.get("rowsRemaining"), 0)
    if gate == "invariants_passed":
        return facts.get("invariantsPassed") is True
    if gate == "offline_mismatches":
        offline = facts.get("offlineMismatches")
        return offline is not None and offline <= policy["offlineBudget"]
    if gate == "full_diff_passed":
        return not policy["fullDiff"] or facts.get("fullDiffPassed") is True
    if gate == "shadow_mismatches":
        if not policy["shadowReads"]:
            return True
        shadow = facts.get("shadow")
        if shadow is None or shadow["compared"] < policy["minSamples"]:
            return False
        return (
            _is(shadow["compared"], 0)
            or shadow["mismatches"] / shadow["compared"] <= policy["shadowRate"]
        )
    if gate == "reads_at_100":
        return _is(facts.get("readPercent"), 100)
    if gate == "reverse_verify_running":
        return facts.get("reverseVerifyRunning") is True
    if gate == "soak_elapsed":
        elapsed = facts.get("soakHoursElapsed")
        return elapsed is not None and elapsed >= policy["soakHours"]
    if gate == "reverse_mismatches":
        return _is(facts.get("reverseMismatches"), 0)
    if gate == "reference_scan_clean":
        return _is(facts.get("referenceCount"), 0)
    if gate == "cleanup_deployed":
        return facts.get("cleanupDeployed") is True
    if gate == "drop_applied":
        return facts.get("dropApplied") is True
    if gate == "flag_archived":
        return facts.get("flagArchived") is True
    if gate == "scaffolding_removed":
        return facts.get("scaffoldingRemoved") is True
    return False


def next_phase(phase: Phase) -> Phase | None:
    """The phase after `phase`, or None at the end."""
    if phase not in PHASES:
        return None
    index = PHASES.index(phase) + 1
    return PHASES[index] if index < len(PHASES) else None


def transition(
    state: MigrationState, request: TransitionRequest, policy: VerifyPolicy
) -> TransitionResult:
    """The phase machine. It is pure: the caller reads the facts and writes the result.

    A person moves a migration forward. Automation takes only the edges that do not change what
    the app reads or writes, and the edges back.
    """
    phase = state.get("phase")
    status = state.get("status")
    action = request.get("action")
    actor = request["actor"]
    to = request.get("to")
    if phase is None or status is None or phase not in _ALL_PHASES or status not in STATUSES:
        return {"ok": False, "code": "unknown_phase"}
    if action not in _ACTIONS:
        return {"ok": False, "code": "unknown_action"}
    if phase in _TERMINAL:
        return {"ok": False, "code": "terminal"}
    person = actor["kind"] == "person"

    if action == "advance":
        if to is None or to not in _ALL_PHASES:
            return {"ok": False, "code": "unknown_phase"}
        if next_phase(phase) != to:
            return {"ok": False, "code": "not_next"}
        if status != "active":
            return {"ok": False, "code": "not_active"}
        if not person and to not in AUTOMATION_OK:
            return {"ok": False, "code": "person_required"}
        facts = request.get("facts")
        if facts is None:
            facts = {}
        missing = [gate for gate in GATES[to] if not gate_open(gate, facts, policy)]
        if missing:
            return {"ok": False, "code": "gate_failed", "missing": missing}
        if to in APPROVAL:
            approval = request.get("approval")
            # An empty approval is an approval, as in the TypeScript core. Only None is not.
            if approval is None:
                return {"ok": False, "code": "approval_required"}
            if approval.get("by") == actor.get("id"):
                return {"ok": False, "code": "self_approval"}
        return {"ok": True, "phase": to, "status": "active"}
    if action == "retreat":
        if to is None or to not in _ALL_PHASES:
            return {"ok": False, "code": "unknown_phase"}
        if to not in RETREATS.get(phase, ()):
            return {"ok": False, "code": "no_edge"}
        return {"ok": True, "phase": to, "status": status}
    if action == "rollback":
        if phase not in ROLLBACK_FROM:
            return {"ok": False, "code": "no_edge"}
        if not person:
            return {"ok": False, "code": "person_required"}
        return {"ok": True, "phase": "rolled_back", "status": "active"}
    if action == "pause":
        if status != "active":
            return {"ok": False, "code": "bad_status"}
        return {"ok": True, "phase": phase, "status": "paused"}
    if action == "fail":
        if status == "failed":
            return {"ok": False, "code": "bad_status"}
        return {"ok": True, "phase": phase, "status": "failed"}
    # resume or retry
    if status != ("paused" if action == "resume" else "failed"):
        return {"ok": False, "code": "bad_status"}
    if not person:
        return {"ok": False, "code": "person_required"}
    return {"ok": True, "phase": phase, "status": "active"}
