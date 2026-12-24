"""Flag stores (``packages/core/src/store.ts``).

A change is a dict with a ``kind``: ``putFlag`` (with ``flag``), ``deleteFlag`` (with ``key``),
``putSegment`` (with ``name`` and ``expression``) or ``deleteSegment`` (with ``name``). The audit
input is a dict with ``actor``, ``source``, and optional ``reason`` and ``action``.
"""

import copy
import threading
import time
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any, Protocol

from .audit import GENESIS_HASH, hash_entry

ALL_CAPABILITIES = (
    "boolean",
    "actors",
    "groups",
    "percentageOfActors",
    "percentageOfTime",
    "expressions",
    "variants",
    "jsonValues",
    "segments",
    "environments",
    "schedules",
    "approvals",
    "prerequisites",
    "write",
)
"""What a store can do. The Benchdog stores have each capability."""


class NotFoundError(Exception):
    """A change names a flag or a segment that does not exist."""


class FlagStore(Protocol):
    """A place that keeps flag sets. ``write`` applies the change and appends its audit entry in
    one step (one transaction in a database store)."""

    def load(self, environment: str) -> dict[str, Any]:
        """The flag set of an environment. An unknown environment is an empty flag set."""
        ...

    def version(self, environment: str) -> str:
        """A tag that changes on each write to the environment."""
        ...

    def write(
        self, environment: str, change: dict[str, Any], audit: dict[str, Any]
    ) -> dict[str, Any]:
        """Applies the change and gives its audit entry."""
        ...

    def audit_log(self, environment: str) -> list[dict[str, Any]]:
        """The audit entries of an environment, oldest first."""
        ...


def iso_time(seconds: float, *, keep_millis: bool = False) -> str:
    """RFC 3339 in UTC, as JavaScript's ``toISOString`` gives. Zero milliseconds go away unless
    ``keep_millis`` is true."""
    text = datetime.fromtimestamp(seconds, UTC).isoformat(timespec="milliseconds")
    text = text.replace("+00:00", "Z")
    return text if keep_millis or not text.endswith(".000Z") else text[:-5] + "Z"


def _describe_put_flag(flag_set: dict[str, Any], flag: dict[str, Any]) -> dict[str, Any]:
    before = flag_set["flags"].get(flag["key"])
    action = "flag.update" if before else "flag.create"
    return {"action": action, "flag": flag["key"], "before": before, "after": flag}


def _describe_delete_flag(flag_set: dict[str, Any], key: str) -> dict[str, Any]:
    if key not in flag_set["flags"]:
        raise NotFoundError(f'No flag "{key}"')
    return {"action": "flag.delete", "flag": key, "before": flag_set["flags"][key], "after": None}


def _describe_segment(flag_set: dict[str, Any], change: dict[str, Any]) -> dict[str, Any]:
    segments = flag_set.get("segments", {})
    name = change["name"]
    before = {"expression": segments[name]} if name in segments else None
    if change["kind"] == "putSegment":
        return {
            "action": "segment.create" if before is None else "segment.update",
            "segment": name,
            "before": before,
            "after": {"expression": change["expression"]},
        }
    if before is None:
        raise NotFoundError(f'No segment "{name}"')
    return {"action": "segment.delete", "segment": name, "before": before, "after": None}


def describe_change(flag_set: dict[str, Any], change: dict[str, Any]) -> dict[str, Any]:
    """The action, the subject, and the before and after values of a change."""
    if change["kind"] == "putFlag":
        return _describe_put_flag(flag_set, change["flag"])
    if change["kind"] == "deleteFlag":
        return _describe_delete_flag(flag_set, change["key"])
    return _describe_segment(flag_set, change)


def apply_change(flag_set: dict[str, Any], change: dict[str, Any]) -> dict[str, Any]:
    """Applies a change to a copy of a flag set."""
    flags = dict(flag_set["flags"])
    segments = dict(flag_set.get("segments", {}))
    kind = change["kind"]
    if kind == "putFlag":
        flags[change["flag"]["key"]] = change["flag"]
    elif kind == "deleteFlag":
        del flags[change["key"]]
    elif kind == "putSegment":
        segments[change["name"]] = change["expression"]
    else:
        del segments[change["name"]]
    return {**flag_set, "flags": flags, "segments": segments}


# skillsaw-exempt CQ-PARAM: Public API. A change of the parameters breaks the callers.
def next_audit_entry(
    environment: str,
    last: dict[str, Any] | None,
    flag_set: dict[str, Any],
    change: dict[str, Any],
    audit: dict[str, Any],
    now: float,
) -> dict[str, Any]:
    """Builds and seals the next audit entry of a chain."""
    described = describe_change(flag_set, change)
    entry: dict[str, Any] = {
        "seq": (last["seq"] if last else 0) + 1,
        "at": iso_time(now),
        "environment": environment,
        **{k: described[k] for k in ("flag", "segment") if k in described},
        "action": audit.get("action", described["action"]),
        "actor": audit["actor"],
        "source": audit["source"],
        **({"reason": audit["reason"]} if "reason" in audit else {}),
        "before": copy.deepcopy(described["before"]),
        "after": copy.deepcopy(described["after"]),
        "prevHash": last["hash"] if last else GENESIS_HASH,
    }
    entry["hash"] = hash_entry(entry)
    return entry


class MemoryStore:
    """A store in memory, for tests and single-process apps."""

    def __init__(self, clock: Callable[[], float] = time.time) -> None:
        self._sets: dict[str, dict[str, Any]] = {}
        self._logs: dict[str, list[dict[str, Any]]] = {}
        self._clock = clock
        # One write at a time, so that two writes cannot take the same seq.
        self._lock = threading.Lock()

    def load(self, environment: str) -> dict[str, Any]:
        empty = {"environment": environment, "flags": {}, "segments": {}}
        return copy.deepcopy(self._sets.get(environment, empty))

    def version(self, environment: str) -> str:
        return str(len(self._logs.get(environment, [])))

    def write(
        self, environment: str, change: dict[str, Any], audit: dict[str, Any]
    ) -> dict[str, Any]:
        with self._lock:
            flag_set = self.load(environment)
            log = self._logs.get(environment, [])
            last = log[-1] if log else None
            entry = next_audit_entry(environment, last, flag_set, change, audit, self._clock())
            self._sets[environment] = copy.deepcopy(apply_change(flag_set, change))
            self._logs[environment] = [*log, entry]
            return copy.deepcopy(entry)

    def audit_log(self, environment: str) -> list[dict[str, Any]]:
        return copy.deepcopy(self._logs.get(environment, []))
