"""The phase machine: the gates, the edges and `transition`."""

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Final

from ._lookup import find
from .types import (
    PHASES,
    STATUSES,
    Facts,
    Gate,
    MigrationState,
    Phase,
    Status,
    TransitionCode,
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


_GateRule = Callable[[Facts, VerifyPolicy], bool]
"""A rule of a gate: it reads the facts and the policy."""


@dataclass(frozen=True)
class _Context:
    """What an action handler of `transition` reads."""

    phase: Phase
    status: Status
    request: TransitionRequest
    policy: VerifyPolicy
    person: bool


def _number(value: object) -> bool:
    """True for an int or a float. A bool is not a number."""
    return isinstance(value, int | float) and not isinstance(value, bool)


def _is(value: object, number: int) -> bool:
    """True when `value` is a number that is equal to `number`. `False` is not 0."""
    return _number(value) and value == number


def _same(a: object, b: object) -> bool:
    """True when the two values are numbers and are equal."""
    return _number(a) and _number(b) and a == b


def _writers_ready(facts: Facts, policy: VerifyPolicy) -> bool:
    writers = facts.get("writers")
    return (
        writers is not None
        and writers["registered"] >= 1
        and _same(writers["ready"], writers["registered"])
    )


def _jobs_succeeded(facts: Facts, policy: VerifyPolicy) -> bool:
    jobs = facts.get("jobs")
    return jobs is not None and jobs["total"] >= 1 and _same(jobs["succeeded"], jobs["total"])


def _offline_mismatches(facts: Facts, policy: VerifyPolicy) -> bool:
    offline = facts.get("offlineMismatches")
    return offline is not None and offline <= policy["offlineBudget"]


def _full_diff_passed(facts: Facts, policy: VerifyPolicy) -> bool:
    return not policy["fullDiff"] or facts.get("fullDiffPassed") is True


def _shadow_mismatches(facts: Facts, policy: VerifyPolicy) -> bool:
    if not policy["shadowReads"]:
        return True
    shadow = facts.get("shadow")
    if shadow is None or shadow["compared"] < policy["minSamples"]:
        return False
    return (
        _is(shadow["compared"], 0)
        or shadow["mismatches"] / shadow["compared"] <= policy["shadowRate"]
    )


def _soak_elapsed(facts: Facts, policy: VerifyPolicy) -> bool:
    elapsed = facts.get("soakHoursElapsed")
    return elapsed is not None and elapsed >= policy["soakHours"]


def _fact_is_true(key: str) -> _GateRule:
    """A gate rule that opens when the fact `key` is True."""
    return lambda facts, policy: facts.get(key) is True


def _fact_is(key: str, number: int) -> _GateRule:
    """A gate rule that opens when the fact `key` is the number `number`."""
    return lambda facts, policy: _is(facts.get(key), number)


_GATE_RULES: Final[Mapping[str, _GateRule]] = {
    "expand_applied": _fact_is_true("expandApplied"),
    "writers_ready": _writers_ready,
    "old_builds_drained": _fact_is_true("oldBuildsDrained"),
    "jobs_succeeded": _jobs_succeeded,
    "backfill_finalized": _fact_is("rowsRemaining", 0),
    "invariants_passed": _fact_is_true("invariantsPassed"),
    "offline_mismatches": _offline_mismatches,
    "full_diff_passed": _full_diff_passed,
    "shadow_mismatches": _shadow_mismatches,
    "reads_at_100": _fact_is("readPercent", 100),
    "reverse_verify_running": _fact_is_true("reverseVerifyRunning"),
    "soak_elapsed": _soak_elapsed,
    "reverse_mismatches": _fact_is("reverseMismatches", 0),
    "reference_scan_clean": _fact_is("referenceCount", 0),
    "cleanup_deployed": _fact_is_true("cleanupDeployed"),
    "drop_applied": _fact_is_true("dropApplied"),
    "flag_archived": _fact_is_true("flagArchived"),
    "scaffolding_removed": _fact_is_true("scaffoldingRemoved"),
}


def gate_open(gate: Gate, facts: Facts, policy: VerifyPolicy) -> bool:
    """True when the facts open the gate. A fact that is not there, or is None, closes it."""
    rule = find(_GATE_RULES, gate)
    return False if rule is None else rule(facts, policy)


def next_phase(phase: Phase) -> Phase | None:
    """The phase after `phase`, or None at the end."""
    if phase not in PHASES:
        return None
    index = PHASES.index(phase) + 1
    return PHASES[index] if index < len(PHASES) else None


def _refuse(code: TransitionCode) -> TransitionResult:
    return {"ok": False, "code": code}


def _advance(ctx: _Context) -> TransitionResult:
    to = ctx.request.get("to")
    if to is None or to not in _ALL_PHASES:
        return _refuse("unknown_phase")
    if next_phase(ctx.phase) != to:
        return _refuse("not_next")
    if ctx.status != "active":
        return _refuse("not_active")
    if not ctx.person and to not in AUTOMATION_OK:
        return _refuse("person_required")
    facts = ctx.request.get("facts")
    if facts is None:
        facts = {}
    missing = [gate for gate in GATES[to] if not gate_open(gate, facts, ctx.policy)]
    if missing:
        return {"ok": False, "code": "gate_failed", "missing": missing}
    if to in APPROVAL:
        refusal = _approval_refusal(ctx.request)
        if refusal is not None:
            return refusal
    return {"ok": True, "phase": to, "status": "active"}


def _approval_refusal(request: TransitionRequest) -> TransitionResult | None:
    """The refusal of an approval edge, or None when a second person approved."""
    approval = request.get("approval")
    # An empty approval is an approval, as in the TypeScript core. Only None is not.
    if approval is None:
        return _refuse("approval_required")
    if approval.get("by") == request["actor"].get("id"):
        return _refuse("self_approval")
    return None


def _retreat(ctx: _Context) -> TransitionResult:
    to = ctx.request.get("to")
    if to is None or to not in _ALL_PHASES:
        return _refuse("unknown_phase")
    if to not in RETREATS.get(ctx.phase, ()):
        return _refuse("no_edge")
    return {"ok": True, "phase": to, "status": ctx.status}


def _rollback(ctx: _Context) -> TransitionResult:
    if ctx.phase not in ROLLBACK_FROM:
        return _refuse("no_edge")
    if not ctx.person:
        return _refuse("person_required")
    return {"ok": True, "phase": "rolled_back", "status": "active"}


def _pause(ctx: _Context) -> TransitionResult:
    if ctx.status != "active":
        return _refuse("bad_status")
    return {"ok": True, "phase": ctx.phase, "status": "paused"}


def _fail_action(ctx: _Context) -> TransitionResult:
    if ctx.status == "failed":
        return _refuse("bad_status")
    return {"ok": True, "phase": ctx.phase, "status": "failed"}


def _restart(ctx: _Context) -> TransitionResult:
    """The `resume` and `retry` actions: a person moves a paused or failed migration back."""
    if ctx.status != ("paused" if ctx.request.get("action") == "resume" else "failed"):
        return _refuse("bad_status")
    if not ctx.person:
        return _refuse("person_required")
    return {"ok": True, "phase": ctx.phase, "status": "active"}


_HANDLERS: Final[Mapping[str, Callable[[_Context], TransitionResult]]] = {
    "advance": _advance,
    "retreat": _retreat,
    "rollback": _rollback,
    "pause": _pause,
    "fail": _fail_action,
    "resume": _restart,
    "retry": _restart,
}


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
    if phase is None or status is None or phase not in _ALL_PHASES or status not in STATUSES:
        return _refuse("unknown_phase")
    if action not in _ACTIONS:
        return _refuse("unknown_action")
    if phase in _TERMINAL:
        return _refuse("terminal")
    person = actor["kind"] == "person"
    return _HANDLERS[action](_Context(phase, status, request, policy, person))
