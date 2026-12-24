"""The flag client (``packages/core/src/client.ts``) and the client payload (SPEC section 9)."""

import random as _random
import time
from collections.abc import Callable
from typing import Any

from .evaluate import Groups, Result, evaluate
from .store import FlagStore, iso_time

CLIENT_TAG = "client"
"""The tag that makes a flag visible to browsers."""


class Client:
    """Keeps a snapshot of one environment, and evaluates from it with no I/O::

        client = Client(store, "production")
        client.refresh()
        if client.enabled("new-checkout", {"id": f"user:{user.id}"}): ...

    The snapshot is empty until the first ``refresh()``. Call ``refresh()`` again to see writes.
    """

    # skillsaw-exempt CQ-PARAM: Public API. A change of the parameters breaks the callers.
    def __init__(
        self,
        store: FlagStore,
        environment: str,
        *,
        groups: Groups | None = None,
        clock: Callable[[], float] = time.time,
        random: Callable[[], float] = _random.random,
        on_evaluation: Callable[[str, str | None], object] | None = None,
    ) -> None:
        self.on_evaluation = on_evaluation
        """Called with the key and the variation after each evaluation, for example
        ``benchdog_otel.flag_checked``."""
        self.store = store
        self.environment = environment
        self.groups = groups or {}
        self.clock = clock
        self.random = random
        self.snapshot: dict[str, Any] = {"environment": environment, "flags": {}, "segments": {}}

    def refresh(self) -> None:
        """Loads the flag set from the store."""
        self.snapshot = self.store.load(self.environment)

    def details(
        self,
        key: str,
        actor: dict[str, Any] | None = None,
        default: Any = None,
        context: dict[str, Any] | None = None,
    ) -> Result:
        """The full result (SPEC section 5.2)."""
        result = evaluate(
            self.snapshot,
            key,
            {**(context or {}), **({"actor": actor} if actor else {})},
            default,
            groups=self.groups,
            clock=self.clock,
            random=self.random,
        )
        if self.on_evaluation is not None:
            self.on_evaluation(key, result.variation)
        return result

    def enabled(
        self, key: str, actor: dict[str, Any] | None = None, context: dict[str, Any] | None = None
    ) -> bool:
        """Is a boolean flag on for the actor? ``False`` on an error."""
        return self.details(key, actor, False, context).value is True

    def value(
        self,
        key: str,
        actor: dict[str, Any] | None,
        default: Any,
        context: dict[str, Any] | None = None,
    ) -> Any:
        """The value of a flag, or ``default`` on an error."""
        return self.details(key, actor, default, context).value


def client_payload(
    flag_set: dict[str, Any],
    context: dict[str, Any],
    *,
    groups: Groups | None = None,
    clock: Callable[[], float] = time.time,
    rules: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Evaluates the flags with the ``client`` tag for one context. The rules and the other
    actors stay on the server. ``rules`` adds the Observe rules (OBSERVE.md section 7)."""
    now = clock()
    flags: dict[str, Any] = {}
    for key, flag in flag_set["flags"].items():
        if CLIENT_TAG not in flag.get("tags", []):
            continue
        result = evaluate(flag_set, key, context, None, groups=groups, clock=lambda: now)
        flags[key] = {"value": result.value, "variation": result.variation}
    return {
        **({"environment": flag_set["environment"]} if "environment" in flag_set else {}),
        "generatedAt": iso_time(now),
        "flags": flags,
        **({"rules": rules} if rules is not None else {}),
    }
