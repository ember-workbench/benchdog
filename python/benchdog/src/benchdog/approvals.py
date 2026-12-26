"""Approval requests (``packages/core/src/approvals.ts``).

An approval is a dict with ``id``, ``environment``, ``state`` (``pending``, ``approved``,
``rejected`` or ``applied``), ``requestedBy``, ``requestedAt``, ``reason``, ``decidedBy``, an
optional ``decisionReason``, an optional ``decidedAt`` (the time of the decision), and the
``change`` that waits for a second person.
"""

import copy
import threading
from typing import Any, Protocol


class ApprovalStore(Protocol):
    """Where approval requests are kept."""

    def create(self, approval: dict[str, Any]) -> None: ...

    def get(self, environment: str, id: str) -> dict[str, Any] | None: ...

    def list(self, environment: str, state: str | None = None) -> list[dict[str, Any]]:
        """The requests of an environment, oldest first."""
        ...

    def decide(self, environment: str, id: str, decision: dict[str, Any]) -> dict[str, Any] | None:
        """Moves a pending request to the state of ``decision``, in one step. Gives ``None``
        when the request is not pending, so two people cannot decide the same request."""
        ...

    def set_state(self, environment: str, id: str, state: str) -> None:
        """Sets the state after a decision (for example ``approved`` to ``applied``)."""
        ...


class MemoryApprovalStore:
    """Approval requests in memory, for tests and single-process apps."""

    def __init__(self) -> None:
        self._items: dict[tuple[str, str], dict[str, Any]] = {}
        self._lock = threading.Lock()

    def create(self, approval: dict[str, Any]) -> None:
        with self._lock:
            self._items[(approval["environment"], approval["id"])] = copy.deepcopy(approval)

    def get(self, environment: str, id: str) -> dict[str, Any] | None:
        with self._lock:
            return copy.deepcopy(self._items.get((environment, id)))

    def list(self, environment: str, state: str | None = None) -> list[dict[str, Any]]:
        with self._lock:
            found = [
                a
                for (env, _id), a in self._items.items()
                if env == environment and (state is None or a["state"] == state)
            ]
            return copy.deepcopy(sorted(found, key=lambda a: str(a["requestedAt"])))

    def decide(self, environment: str, id: str, decision: dict[str, Any]) -> dict[str, Any] | None:
        with self._lock:
            item = self._items.get((environment, id))
            if item is None or item["state"] != "pending":
                return None
            item.update(decision)
            return copy.deepcopy(item)

    def set_state(self, environment: str, id: str, state: str) -> None:
        with self._lock:
            if (environment, id) in self._items:
                self._items[(environment, id)]["state"] = state
