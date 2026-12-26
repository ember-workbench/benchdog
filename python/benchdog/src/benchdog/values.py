"""The value conversions of the expression functions (SPEC sections 6.1 and 6.5)."""

import json
import math
import re
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import TypeGuard

# An int with more digits can be too large for a float. The largest float is about 1.8e308.
MAX_DIGITS = 308
DECIMAL = re.compile(r"-?[0-9]+(\.[0-9]+)?")


@dataclass(frozen=True)
class TimeValue:
    """A point in time, as seconds since the Unix epoch. It is never equal to a number."""

    seconds: float


def to_utf8(text: str) -> bytes:
    """The text as UTF-8. A lone surrogate becomes U+FFFD, as ``TextEncoder`` does it."""
    return text.encode("utf-16-le", "surrogatepass").decode("utf-16-le", "replace").encode()


def is_number(value: object) -> TypeGuard[int | float]:
    """A JSON number. ``True`` and ``False`` are not numbers here, as in JSON."""
    return isinstance(value, int | float) and not isinstance(value, bool)


def parse_time(text: str) -> float | None:
    """Seconds since the epoch of an RFC 3339 time, or ``None``."""
    try:
        moment = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=UTC)
    return moment.timestamp()


def to_float(value: float) -> float:
    """The number as a float. An int that is too large for a float is infinity."""
    try:
        return float(value)
    except OverflowError:
        return math.inf if value > 0 else -math.inf


def to_number(value: object) -> float | int | None:
    if is_number(value):
        return value
    if isinstance(value, str) and DECIMAL.fullmatch(value):
        # float() gives infinity for a number that is too large. It does not raise.
        return float(value) if "." in value or len(value) > MAX_DIGITS else int(value)
    return None


def to_time(value: object) -> TimeValue | None:
    if is_number(value):
        return TimeValue(to_float(value))
    if isinstance(value, str):
        seconds = parse_time(value)
        return None if seconds is None else TimeValue(seconds)
    return None


def _float_text(value: float) -> str:
    """A float with no fraction part is a whole number in the text."""
    whole = math.isfinite(value) and value == math.floor(value)
    return str(int(value)) if whole else repr(value)


def string_of(value: object) -> str:
    """``String(x)`` of SPEC section 6.5."""
    if value is None:
        return ""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, float):
        return _float_text(value)
    if isinstance(value, TimeValue):
        return datetime.fromtimestamp(value.seconds, UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
    if isinstance(value, dict | list):
        return json.dumps(value, separators=(",", ":"), ensure_ascii=False)
    return str(value)
