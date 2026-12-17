"""The compare of the old side with the new side."""

import re
from typing import Final, TypeGuard

from .types import CompareRules

# ASCII only, so that each language gives the same result.
_SPACE: Final = " \t\n\r\f\v"
_LOWER: Final = str.maketrans("ABCDEFGHIJKLMNOPQRSTUVWXYZ", "abcdefghijklmnopqrstuvwxyz")
_TIMESTAMP: Final = re.compile(
    r"([0-9]{4}-[0-9]{2}-[0-9]{2})[T ]([0-9]{2}:[0-9]{2}:[0-9]{2})"
    r"(?:\.([0-9]{1,9}))?(?:Z|[+-]00:?00)?"
)
_NUMERIC: Final = re.compile(r"-?[0-9]+(?:\.[0-9]+)?")
_DIGITS: Final = {"s": 0, "ms": 3, "us": 6}


def _normal_string(value: str, rules: CompareRules) -> object:
    text = value
    if rules.get("trim"):
        text = text.strip(_SPACE)
    if rules.get("emptyIsNull") and text == "":
        return None
    if rules.get("numericStrings") and _NUMERIC.fullmatch(text):
        # A double, as `Number(text)` in the TypeScript core.
        return float(text)
    precision = rules.get("timestampPrecision")
    if precision:
        match = _TIMESTAMP.fullmatch(text)
        if match:
            digits = _DIGITS.get(precision, 0)
            fraction = (match.group(3) or "").ljust(digits, "0")[:digits]
            return f"{match.group(1)}T{match.group(2)}{'.' + fraction if digits > 0 else ''}Z"
    if rules.get("caseInsensitive"):
        text = text.translate(_LOWER)
    return text


def _number(value: object) -> TypeGuard[int | float]:
    """True for an int or a float. A bool is not a number."""
    return isinstance(value, int | float) and not isinstance(value, bool)


def _within(a: float, b: float, scale: float) -> bool:
    try:
        return bool(abs(a - b) < 0.5 / 10**scale)
    except OverflowError:
        # The TypeScript core computes with doubles. There, the difference is infinite or the
        # tolerance is zero, and the result is false.
        return False


def _same_scalar(a: object, b: object) -> bool:
    """True for two booleans or two strings that are equal."""
    both_bool = isinstance(a, bool) and isinstance(b, bool)
    both_str = isinstance(a, str) and isinstance(b, str)
    return (both_bool or both_str) and a == b


def _compare_numbers(a: float, b: float, rules: CompareRules) -> bool:
    scale = rules.get("numericScale")
    return a == b if scale is None else _within(a, b, scale)


_MISSING: Final = object()
"""The value of a key that the other map does not have."""


def _children(a: object, b: object) -> list[tuple[object, object]] | bool | None:
    """The pairs of the children to compare, a result, or None for values that have no children.

    It gives the pairs and does not compare them, so a deep value takes two frames for each level.
    """
    if isinstance(a, list | tuple) or isinstance(b, list | tuple):
        if not isinstance(a, list | tuple) or not isinstance(b, list | tuple) or len(a) != len(b):
            return False
        return list(zip(a, b, strict=True))
    if isinstance(a, dict) and isinstance(b, dict):
        if len(a) != len(b):
            return False
        return [(a[key], b.get(key, _MISSING)) for key in a]
    return None


def compare_values(expected: object, actual: object, rules: CompareRules | None = None) -> bool:
    """True when two values are the same under the rules.

    The verifier and the shadow reads use it to compare the old side with the new side.

    Objects compare by key, in any order. Arrays compare in order. A boolean is not a number.
    """
    if rules is None:
        rules = {}
    a = _normal_string(expected, rules) if isinstance(expected, str) else expected
    b = _normal_string(actual, rules) if isinstance(actual, str) else actual
    if a is None or b is None:
        return a is None and b is None
    if _number(a) and _number(b):
        return _compare_numbers(a, b, rules)
    children = _children(a, b)
    if children is None:
        # No coercion: a boolean is equal only to a boolean, and a string only to a string.
        return _same_scalar(a, b)
    if isinstance(children, bool):
        return children
    return all(compare_values(item, other, rules) for item, other in children)
