"""Benchdog Authz for Celery: the principal in the task headers (decision 5).

A web request sends a task. The task header carries the principal of the request. The worker
puts that principal back before the task runs. Then the task checks with the same principal:

```python
connect_signals()  # In the web app and in the worker.

with acting_as(principal):  # For example in a middleware, for each request.
    approve_invoice.delay("i1")


@app.task
def approve_invoice(id):
    require_can(authz, "approve", invoice_resource(id))  # Raises AuthzDenied.
```

See https://ember-workbench.dev/benchdog/.
"""

import json
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar, Token
from typing import Any, Final, ParamSpec, TypeVar

from benchdog_authz import Authz, Context, Decision, Outcome, Principal, Resource, authorize
from celery import Task
from celery.result import AsyncResult
from celery.signals import before_task_publish, task_postrun, task_prerun

__all__ = [
    "HEADER",
    "AuthzDenied",
    "PrincipalTask",
    "acting_as",
    "add_principal_header",
    "clear_principal",
    "connect_signals",
    "current_principal",
    "principal_from_request",
    "require_can",
    "restore_principal",
]

HEADER: Final = "benchdog_principal"
"""The task header with the principal, as JSON text."""

P = ParamSpec("P")
R = TypeVar("R")

_CURRENT: ContextVar[Principal | None] = ContextVar("benchdog_principal", default=None)
_TOKENS: dict[str, Token[Principal | None]] = {}


def current_principal() -> Principal | None:
    """The principal of the current request or task, or ``None``."""
    return _CURRENT.get()


@contextmanager
def acting_as(principal: Principal | None) -> Iterator[None]:
    """Sets the current principal for a block. The tasks that the block sends carry it."""
    token = _CURRENT.set(principal)
    try:
        yield
    finally:
        _CURRENT.reset(token)


def _load_object(value: Any) -> dict[str, Any] | None:
    """The object of a header value (JSON text or an object), or ``None``."""
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError:
            return None
    return value if isinstance(value, dict) else None


def _has_principal_shape(value: dict[str, Any]) -> bool:
    """True when the object has an id, a kind, a list of roles and a map of attributes."""
    return (
        isinstance(value.get("id"), str)
        and value.get("kind") in ("user", "service")
        and isinstance(value.get("roles"), list)
        and isinstance(value.get("attributes"), dict)
    )


def _strings(items: list[Any]) -> list[str]:
    return [item for item in items if isinstance(item, str)]


def _as_principal(value: Any) -> Principal | None:
    """The principal of a header value, or ``None`` when the value is not a principal."""
    found = _load_object(value)
    if found is None or not _has_principal_shape(found):
        return None
    principal: Principal = {
        "id": found["id"],
        "kind": found["kind"],
        "roles": _strings(found["roles"]),
        "attributes": found["attributes"],
    }
    if isinstance(found.get("tenant"), str):
        principal["tenant"] = found["tenant"]
    if isinstance(found.get("permissions"), list):
        principal["permissions"] = _strings(found["permissions"])
    return principal


def _header(principal: Principal) -> str:
    return json.dumps(principal, separators=(",", ":"), sort_keys=True)


def add_principal_header(headers: dict[str, Any] | None = None, **_: Any) -> None:
    """The ``before_task_publish`` handler: adds the current principal to the task headers.

    It does not replace a principal that the headers have. With no current principal, it does
    nothing.
    """
    principal = current_principal()
    if headers is not None and principal is not None and HEADER not in headers:
        headers[HEADER] = _header(principal)


def principal_from_request(request: Any) -> Principal | None:
    """The principal in the headers of a task request (``task.request``), or ``None``.

    A worker gives each custom header as an attribute of the request. The eager mode
    (``task_always_eager``) gives them in ``request.headers``.
    """
    found = getattr(request, HEADER, None)
    if found is None:
        headers = getattr(request, "headers", None)
        found = headers.get(HEADER) if isinstance(headers, dict) else None
    return _as_principal(found) if found is not None else None


def restore_principal(task_id: str | None = None, task: Any = None, **_: Any) -> None:
    """The ``task_prerun`` handler: makes the principal of the task headers current."""
    if task_id is None or task is None:
        return
    _TOKENS[task_id] = _CURRENT.set(principal_from_request(task.request))


def clear_principal(task_id: str | None = None, **_: Any) -> None:
    """The ``task_postrun`` handler: puts back the principal of before the task."""
    token = _TOKENS.pop(task_id, None) if task_id is not None else None
    if token is not None:
        _CURRENT.reset(token)


def connect_signals() -> None:
    """Connects the three handlers. Call it in the app that sends tasks and in the worker.

    A second call does nothing.
    """
    before_task_publish.connect(add_principal_header, weak=False, dispatch_uid=HEADER)
    task_prerun.connect(restore_principal, weak=False, dispatch_uid=HEADER)
    task_postrun.connect(clear_principal, weak=False, dispatch_uid=HEADER)


class PrincipalTask(Task[P, R]):
    """A base task that carries the principal with no signal handlers.

    ``apply_async`` adds the current principal to the headers (also in the eager mode, which
    sends no ``before_task_publish``). The task runs with the principal of its headers.

    ```python
    @app.task(base=PrincipalTask)
    def approve_invoice(id): ...
    ```
    """

    def apply_async(self, *args: Any, **options: Any) -> AsyncResult[R]:
        principal = current_principal()
        headers = dict(options.get("headers") or {})
        if principal is not None and HEADER not in headers:
            headers[HEADER] = _header(principal)
            options["headers"] = headers
        return super().apply_async(*args, **options)

    def __call__(self, *args: P.args, **kwargs: P.kwargs) -> R:
        token = _CURRENT.set(principal_from_request(self.request))
        try:
            return super().__call__(*args, **kwargs)
        finally:
            _CURRENT.reset(token)


class AuthzDenied(PermissionError):
    """The current principal cannot do the action. ``outcome.status`` is 401 (no principal)
    or 403 (with the decision)."""

    def __init__(self, outcome: Outcome) -> None:
        reason = outcome.decision["reason"] if outcome.decision else "no principal"
        super().__init__(f"Benchdog Authz: {outcome.status} ({reason})")
        self.outcome = outcome


def require_can(
    authz: Authz, action: str, resource: Resource, context: Context | None = None
) -> Decision:
    """Checks ``action`` on a resource for the current principal, and gives the decision.

    Raises ``AuthzDenied`` with no principal, and when the decision does not allow (also when
    the check fails).
    """
    outcome = authorize(authz, current_principal(), action, resource, context)
    if outcome.status != 200 or outcome.decision is None:
        raise AuthzDenied(outcome)
    return outcome.decision
