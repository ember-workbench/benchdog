"""Flipper expressions (SPEC section 6)."""

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from .bucket import bucket
from .values import TimeValue, is_number, string_of, to_float, to_number, to_time


@dataclass(frozen=True)
class Scope:
    """What an expression can read."""

    flag_key: str
    actor: dict[str, Any] | None
    now: float
    segments: dict[str, Any]


def truthy(value: object) -> bool:
    """Not ``None`` and not ``False`` (SPEC section 6.1). ``0`` and ``""`` are truthy."""
    return value is not None and value is not False


def _equal_times(left: object, right: object) -> bool:
    return (
        isinstance(left, TimeValue)
        and isinstance(right, TimeValue)
        and left.seconds == right.seconds
    )


def _equal_booleans(left: object, right: object) -> bool:
    return isinstance(left, bool) and isinstance(right, bool) and left == right


def _equal_scalars(left: object, right: object) -> bool:
    """Two strings or two ``None``. An array or an object is equal to nothing."""
    return (left is None or isinstance(left, str)) and type(left) is type(right) and left == right


def equal(left: object, right: object) -> bool:
    if isinstance(left, TimeValue) or isinstance(right, TimeValue):
        return _equal_times(left, right)
    if isinstance(left, bool) or isinstance(right, bool):
        return _equal_booleans(left, right)
    if is_number(left) and is_number(right):
        return left == right
    return _equal_scalars(left, right)


def _difference(left: float, right: float) -> float:
    try:
        return float(left - right)
    except OverflowError:
        # An int that is too large for a float is infinity, as in the TypeScript core.
        return to_float(left) - to_float(right)


def compare(left: object, right: object) -> float | None:
    """The order of two numbers, two strings (by code point) or two times, else ``None``."""
    if is_number(left) and is_number(right):
        return _difference(left, right)
    if isinstance(left, str) and isinstance(right, str):
        return float((left > right) - (left < right))
    if isinstance(left, TimeValue) and isinstance(right, TimeValue):
        return left.seconds - right.seconds
    return None


def _ordered(test: Callable[[float], bool]) -> Callable[[list[Any], Scope, list[str]], Any]:
    def run(args: list[Any], _scope: Scope, _visiting: list[str]) -> Any:
        diff = compare(args[0], args[1])
        return diff is not None and test(diff)

    return run


def _property(scope: Scope, name: str) -> Any:
    if scope.actor is None:
        return None
    if name == "flipper_id":
        return scope.actor["id"]
    return scope.actor.get("attributes", {}).get(name)


def _percentage(scope: Scope, text: Any, pct: Any) -> bool:
    if not is_number(pct):
        return False
    return bool(bucket(scope.flag_key + string_of(text)) < pct * 1000)


def _segment(scope: Scope, name: str, visiting: list[str]) -> Any:
    expression = scope.segments.get(name)
    if expression is None or name in visiting:
        return None
    return run(expression, scope, [*visiting, name])


def _boolean(value: object) -> bool:
    return value is True or (is_number(value) and value == 1) or value in ("true", "1")


Function = Callable[[list[Any], Scope, list[str]], Any]

# Each function: (arity, or None for any; the function).
FUNCTIONS: dict[str, tuple[int | None, Function]] = {
    "All": (None, lambda args, _s, _v: all(truthy(a) for a in args)),
    "Any": (None, lambda args, _s, _v: any(truthy(a) for a in args)),
    "Equal": (2, lambda args, _s, _v: equal(args[0], args[1])),
    "NotEqual": (2, lambda args, _s, _v: not equal(args[0], args[1])),
    "GreaterThan": (2, _ordered(lambda d: d > 0)),
    "GreaterThanOrEqualTo": (2, _ordered(lambda d: d >= 0)),
    "LessThan": (2, _ordered(lambda d: d < 0)),
    "LessThanOrEqualTo": (2, _ordered(lambda d: d <= 0)),
    "Boolean": (1, lambda args, _s, _v: _boolean(args[0])),
    "Number": (1, lambda args, _s, _v: to_number(args[0])),
    "String": (1, lambda args, _s, _v: string_of(args[0])),
    "Time": (1, lambda args, _s, _v: to_time(args[0])),
    "Now": (0, lambda _a, scope, _v: TimeValue(scope.now)),
    "Property": (1, lambda args, scope, _v: _property(scope, string_of(args[0]))),
    "PercentageOfActors": (2, lambda args, scope, _v: _percentage(scope, args[0], args[1])),
    "Segment": (1, lambda args, scope, visiting: _segment(scope, string_of(args[0]), visiting)),
}


def _function(name: str, count: int) -> Function | None:
    """The function with this name for ``count`` arguments, or ``None``."""
    arity, function = FUNCTIONS.get(name, (None, None))
    return function if arity is None or arity == count else None


def run(expression: Any, scope: Scope, visiting: list[str]) -> Any:
    if not isinstance(expression, dict):
        return expression
    if len(expression) != 1:
        return None
    ((name, raw),) = expression.items()
    args = [run(arg, scope, visiting) for arg in (raw if isinstance(raw, list) else [raw])]
    function = _function(name, len(args))
    return None if function is None else function(args, scope, visiting)


def evaluate_expression(expression: Any, scope: Scope) -> Any:
    """Evaluates an expression (SPEC section 6)."""
    return run(expression, scope, [])
