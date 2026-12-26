"""Flag evaluation (SPEC sections 4 and 5)."""

import random as _random
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any

from .bucket import bucket
from .expression import Scope, evaluate_expression, truthy
from .values import parse_time

BOOLEAN_VARIATIONS: list[dict[str, Any]] = [
    {"key": "off", "value": False},
    {"key": "on", "value": True},
]

Groups = Mapping[str, Callable[[dict[str, Any]], bool]]


@dataclass(frozen=True)
class Result:
    """The result of one evaluation (SPEC section 5.2)."""

    value: Any
    variation: str | None
    reason: str
    gate: str | None
    rule_id: str | None = None
    error_code: str | None = None

    def to_dict(self) -> dict[str, Any]:
        """The result as the vectors show it, with camelCase keys."""
        out: dict[str, Any] = {
            "value": self.value,
            "variation": self.variation,
            "reason": self.reason,
            "gate": self.gate,
        }
        if self.rule_id is not None:
            out["ruleId"] = self.rule_id
        if self.error_code is not None:
            out["errorCode"] = self.error_code
        return out


@dataclass(frozen=True)
class _Decision:
    variation: str
    reason: str
    gate: str
    rule_id: str | None = None


_Match = tuple[str, str, str, str | None]
"""A variation, a reason, a gate and a rule id."""


class InvalidFlag(Exception):
    """A flag serves a variation that it does not have."""


def _apply_changes(result: dict[str, Any], changes: dict[str, Any]) -> None:
    for key in ("enabled", "fallthrough"):
        if key in changes:
            result[key] = changes[key]
    result["gates"] = {**result["gates"], **changes.get("gates", {})}


def _timed_steps(flag: dict[str, Any]) -> list[tuple[float, int, dict[str, Any]]]:
    """The schedule steps with a valid time, as ``(seconds, index, step)``."""
    timed = []
    for index, step in enumerate(flag.get("schedule", [])):
        at = parse_time(step["at"])
        if at is not None:
            timed.append((at, index, step))
    return timed


def due_steps(flag: dict[str, Any], now: float) -> list[tuple[float, int, dict[str, Any]]]:
    """The steps at or before ``now``, by time, then in their order in the flag."""
    return sorted(step for step in _timed_steps(flag) if step[0] <= now)


def apply_schedule(flag: dict[str, Any], now: float) -> dict[str, Any]:
    """The flag with each schedule step at or before ``now`` (seconds) applied (SPEC section 4).

    The applied steps leave the ``schedule`` list, and an empty list goes away.
    """
    due = due_steps(flag, now)
    if not due:
        return flag
    result = {**flag, "gates": dict(flag.get("gates", {}))}
    for _at, _index, step in due:
        _apply_changes(result, step["set"])
    later = [step for at, _index, step in _timed_steps(flag) if at > now]
    del result["schedule"]
    return {**result, "schedule": later} if later else result


class _Run:
    def __init__(
        self,
        flag_set: dict[str, Any],
        context: dict[str, Any],
        groups: Groups,
        now: float,
        rand: float,
    ):
        self.flags: dict[str, Any] = flag_set.get("flags", {})
        self.segments: dict[str, Any] = flag_set.get("segments", {})
        self.actor: dict[str, Any] | None = context.get("actor")
        member_of: list[str] | None = context.get("memberOf")
        # With memberOf in the context, only that list counts (SPEC section 5.5).
        self.groups: Groups = (
            groups if member_of is None else {name: lambda _: True for name in member_of}
        )
        self.now = now
        self.random = rand

    def inner(self, flag: dict[str, Any], visiting: list[str]) -> _Decision:
        return self._decide(apply_schedule(flag, self.now), visiting)

    def _prerequisites_met(self, flag: dict[str, Any], visiting: list[str]) -> bool:
        for pre in flag.get("prerequisites", []):
            other = self.flags.get(pre["flag"])
            met = (
                other is not None
                and pre["flag"] not in visiting
                and self.inner(other, [*visiting, pre["flag"]]).variation == pre["variation"]
            )
            if not met:
                return False
        return True

    def _in_group(self, actor: dict[str, Any], names: list[str]) -> bool:
        return any(name in self.groups and self.groups[name](actor) is True for name in names)

    def _targeting_gate(self, flag: dict[str, Any], scope: Scope) -> str | None:
        """The name of the first gate before the rules that matches, or ``None``."""
        gates: dict[str, Any] = flag.get("gates", {})
        actor = self.actor
        if gates.get("boolean") is True:
            return "boolean"
        if actor is not None:
            if actor["id"] in gates.get("actors", []):
                return "actor"
            if self._in_group(actor, gates.get("groups", [])):
                return "group"
        if gates.get("expression") is not None and truthy(
            evaluate_expression(gates["expression"], scope)
        ):
            return "expression"
        return None

    def _split_gate(self, flag: dict[str, Any]) -> str | None:
        """The name of the first percentage gate that matches, or ``None``."""
        gates: dict[str, Any] = flag.get("gates", {})
        actor = self.actor
        if (
            actor is not None
            and bucket(flag["key"] + actor["id"]) < gates.get("percentageOfActors", 0) * 1000
        ):
            return "percentageOfActors"
        if self.random < gates.get("percentageOfTime", 0) / 100:
            return "percentageOfTime"
        return None

    def _decide(self, flag: dict[str, Any], visiting: list[str]) -> _Decision:
        keys = {v["key"] for v in flag.get("variations", BOOLEAN_VARIATIONS)}
        off = flag.get("offVariation", "off")

        def result(variation: str, reason: str, gate: str, rule_id: str | None = None) -> _Decision:
            if variation not in keys:
                raise InvalidFlag(variation)
            return _Decision(variation, reason, gate, rule_id)

        if flag.get("enabled") is False:
            return result(off, "DISABLED", "disabled")
        if not self._prerequisites_met(flag, visiting):
            return result(off, "PREREQUISITE_FAILED", "prerequisite")

        return result(*self._match(flag))

    def _match(self, flag: dict[str, Any]) -> _Match:
        """The arguments of ``result`` for the first gate or rule that matches."""
        on = flag.get("onVariation", "on")
        scope = Scope(flag["key"], self.actor, self.now, self.segments)
        gate = self._targeting_gate(flag, scope)
        if gate is not None:
            return on, "STATIC" if gate == "boolean" else "TARGETING_MATCH", gate, None
        for rule in flag.get("rules", []):
            if truthy(evaluate_expression(rule["expression"], scope)):
                return self._serve(flag, rule["serve"], "rule", rule["id"])
        gate = self._split_gate(flag)
        if gate is not None:
            return on, "SPLIT", gate, None
        off = flag.get("offVariation", "off")
        return self._serve(flag, flag.get("fallthrough", {"variation": off}), "fallthrough", None)

    def _serve(
        self,
        flag: dict[str, Any],
        target: dict[str, Any],
        gate: str,
        rule_id: str | None,
    ) -> _Match:
        """The arguments of ``result`` for a rule or fallthrough target."""
        if "variation" in target:
            reason = "TARGETING_MATCH" if gate == "rule" else "DEFAULT"
            return target["variation"], reason, gate, rule_id
        if self.actor is None:
            return flag.get("offVariation", "off"), "DEFAULT", gate, rule_id
        b = bucket(f"{flag['key']}:{rule_id or 'variant'}{self.actor['id']}")
        total = 0.0
        for item in target["rollout"]:
            total += item["weight"] * 1000
            if b < total:
                return item["variation"], "SPLIT", gate, rule_id
        return target["rollout"][-1]["variation"], "SPLIT", gate, rule_id


def _error(default: Any, code: str) -> Result:
    return Result(default, None, "ERROR", None, error_code=code)


def _variation_value(flag: dict[str, Any], variation: str) -> Any:
    return next(
        v["value"] for v in flag.get("variations", BOOLEAN_VARIATIONS) if v["key"] == variation
    )


def _flag_error(flag: dict[str, Any] | None, expected_type: str | None) -> str | None:
    if flag is None:
        return "FLAG_NOT_FOUND"
    if expected_type is not None and expected_type != flag.get("type", "boolean"):
        return "TYPE_MISMATCH"
    return None


# skillsaw-exempt CQ-PARAM: Public API. A change of the parameters breaks the callers.
def evaluate(
    flag_set: dict[str, Any],
    key: str,
    context: dict[str, Any],
    default: Any,
    *,
    expected_type: str | None = None,
    groups: Groups | None = None,
    clock: Callable[[], float] = time.time,
    random: Callable[[], float] = _random.random,
) -> Result:
    """Evaluates one flag (SPEC section 5). It never raises: a problem gives ``default``."""
    flag: Any = flag_set.get("flags", {}).get(key)
    code = _flag_error(flag, expected_type)
    if code is not None:
        return _error(default, code)
    now = parse_time(context["now"]) if "now" in context else None
    run = _Run(
        flag_set,
        context,
        groups or {},
        clock() if now is None else now,
        context["random"] if "random" in context else random(),
    )
    try:
        decision = run.inner(flag, [key])
    except InvalidFlag:
        return _error(default, "INVALID_FLAG")
    value = _variation_value(flag, decision.variation)
    return Result(value, decision.variation, decision.reason, decision.gate, decision.rule_id)
