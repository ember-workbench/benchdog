"""A lookup that treats a key that cannot be a dict key as a key that is not there."""

from collections.abc import Mapping
from typing import Any, TypeVar

_V = TypeVar("_V")


def find(table: Mapping[Any, _V], key: object) -> _V | None:
    """The value of `key`, or None. An unhashable key is not in the table."""
    try:
        return table.get(key)
    except TypeError:
        return None
