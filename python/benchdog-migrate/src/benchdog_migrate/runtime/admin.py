"""The admin API of Benchdog Migrate, without a web framework. The dashboard uses it.

`AdminApi.handle` gets one request as a mapping and gives the answer as a mapping.
`wsgi_app` makes a WSGI app from it. The settings of the runtime give the sign-in and the
roles: `authenticate`, `role_for`, `environment` and `enqueue` (see `Config`).

A viewer reads. An editor operates. An approver approves the request of a different person,
for the cut over and the cleanup.
"""

import json
import re
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Final

from .. import APPROVAL, GATES, RETREATS, ROLLBACK_FROM, behaviour, gate_open, next_phase
from .control import TERMINAL, Control
from .errors import MigrateError, Refused
from .ledger import utc_time
from .manifest import Row
from .verify import Verifier

if TYPE_CHECKING:
    from .core import Runtime

RANK: Final[Mapping[str, int]] = {"viewer": 1, "editor": 2, "approver": 3, "admin": 4}
ACTIONS: Final = (
    "advance",
    "retreat",
    "rollback",
    "pause",
    "resume",
    "retry",
    "ramp",
    "request",
    "withdraw",
    "approve",
    "verify",
    "backfill",
)
ATTEST: Final = ("referenceCount", "flagArchived", "scaffoldingRemoved")
SAFE_METHODS: Final = ("GET", "HEAD", "OPTIONS")
# A write must have one of these headers (CSRF).
SOURCE_HEADERS: Final = ("authorization", "x-benchdog-source")
JSON: Final = "application/json"
PROBLEM: Final = "application/problem+json"

Answer = dict[str, Any]

_DETAIL: Final = re.compile(r"/migrations/([^/]+)")
_ACTIONS: Final = re.compile(r"/migrations/([^/]+)/actions")


class Problem(Exception):
    """An error with an HTTP status and a code (application/problem+json)."""

    def __init__(
        self, status: int, code: str, message: str, extra: Mapping[str, Any] | None = None
    ) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.extra = dict(extra or {})


@dataclass(frozen=True)
class _Step:
    """One action of the admin API: the control, the actor and what the request gave."""

    control: Control
    actor: Mapping[str, Any]
    reason: str | None
    attest: Mapping[str, Any]
    data: Mapping[str, Any]


def _attest_of(data: Mapping[str, Any]) -> dict[str, Any]:
    """The attestations of a request body. Only the names of `ATTEST` count."""
    given = data.get("attest")
    if not isinstance(given, dict):
        return {}
    return {name: given[name] for name in ATTEST if name in given}


def _advance(step: _Step) -> None:
    step.control.advance(step.actor, attest=step.attest, reason=step.reason)


def _retreat(step: _Step) -> None:
    to = step.data.get("to")
    step.control.retreat("" if to is None else str(to), step.actor, reason=step.reason)


def _rollback(step: _Step) -> None:
    step.control.rollback(step.actor, reason=step.reason)


def _ramp(step: _Step) -> None:
    step.control.ramp(step.data.get("percent"), step.actor, reason=step.reason)  # type: ignore[arg-type]


def _request(step: _Step) -> None:
    step.control.request(step.actor, reason=step.reason)


def _withdraw(step: _Step) -> None:
    step.control.withdraw(step.actor, reason=step.reason)


def _approve(step: _Step) -> None:
    step.control.approve(step.actor, attest=step.attest, reason=step.reason)


def _change(step: _Step) -> None:
    """The actions that change only the status: pause, resume and retry."""
    step.control.change(str(step.data.get("action")), step.actor, reason=step.reason)


_STEPS: Final[Mapping[str, Callable[[_Step], None]]] = {
    "advance": _advance,
    "retreat": _retreat,
    "rollback": _rollback,
    "ramp": _ramp,
    "request": _request,
    "withdraw": _withdraw,
    "approve": _approve,
}


class AdminApi:
    """The admin API of one runtime. `handle` gives the answer to one request."""

    def __init__(self, runtime: "Runtime | Callable[[], Runtime]") -> None:
        self._runtime = runtime

    @property
    def runtime(self) -> "Runtime":
        return self._runtime() if callable(self._runtime) else self._runtime

    def handle(self, request: Mapping[str, Any], native: Any = None) -> Answer:
        """The answer to one request.

        The request has "method", "path", "headers" and "body". The path starts at the root
        of the API, for example `/migrations`. The body is text, bytes or None. The
        `authenticate` setting gets `native`, or the request when there is no `native`.

        The answer has "status", "headers" and "body". The body is JSON text.
        """
        method = str(request.get("method") or "GET").upper()
        path = "/" + str(request.get("path") or "").strip("/")
        headers = {str(name).lower() for name in (request.get("headers") or {})}
        try:
            user = self._signed_in(method, headers, request if native is None else native)
            return self._route(method, path, user, request.get("body"))
        except Problem as error:
            return _problem(error)
        except Refused as error:
            extra = {"refusal": error.code, "missing": error.missing}
            return _problem(Problem(409, "REFUSED", str(error), extra))
        except MigrateError as error:
            return _problem(Problem(422, "INVALID", str(error)))

    def _route(self, method: str, path: str, user: Mapping[str, Any], body: Any) -> Answer:
        if method == "GET" and path == "/migrations":
            self._need(user, "viewer")
            return _json({"migrations": self._summaries()})
        found = _DETAIL.fullmatch(path)
        if method == "GET" and found:
            self._need(user, "viewer")
            return _json(self._detail(self._control(found[1]), user))
        found = _ACTIONS.fullmatch(path)
        if method == "POST" and found:
            return self._act(self._control(found[1]), user, _body(body))
        raise Problem(404, "NOT_FOUND", f"No route for {method} {path}")

    # --- The sign-in and the roles ---

    def _signed_in(self, method: str, headers: set[str], request: Any) -> dict[str, Any]:
        authenticate = self.runtime.config.authenticate
        user = None
        # A form on another site can send the session cookie, but not a custom header. So a
        # write with no `Authorization` or `X-Benchdog-Source` header is not signed in (CSRF).
        safe = method in SAFE_METHODS or any(name in headers for name in SOURCE_HEADERS)
        if authenticate is not None and safe:
            user = authenticate(request)
        if not user:
            raise Problem(401, "UNAUTHENTICATED", "Sign in first")
        return {str(key): value for key, value in user.items()}

    def _can(self, user: Mapping[str, Any], wanted: str) -> bool:
        config = self.runtime.config
        actual = config.role_for(user, config.environment) if config.role_for else None
        return actual is not None and RANK.get(str(actual), 0) >= RANK[wanted]

    def _need(self, user: Mapping[str, Any], wanted: str) -> None:
        if not self._can(user, wanted):
            environment = self.runtime.config.environment
            raise Problem(403, "FORBIDDEN", f"This needs the {wanted} role in {environment}")

    # --- The answers ---

    def _control(self, id: str) -> Control:
        runtime = self.runtime
        manifest = runtime.manifests.get(id)
        if manifest is None:
            raise Problem(404, "NOT_FOUND", f'No migration "{id}"')
        if runtime.ledger.find(id) is None:
            raise Problem(404, "NOT_FOUND", f'The migration "{id}" is not in the ledger')
        return Control(runtime, manifest)

    def _summaries(self) -> list[dict[str, Any]]:
        runtime = self.runtime
        summaries = []
        for row in runtime.ledger.all():
            manifest = runtime.manifests.get(row["id"])
            if manifest is not None:
                summaries.append(self._summary(Control(runtime, manifest), row))
        return summaries

    def _summary(
        self, control: Control, row: Row, facts: dict[str, Any] | None = None
    ) -> dict[str, Any]:
        manifest = control.manifest
        if facts is None:
            facts = control.facts(row)
        to = None if row["phase"] in TERMINAL else next_phase(row["phase"])
        gates = []
        if to is not None:
            gates = [
                {"name": gate, "open": gate_open(gate, facts, manifest.policy)}  # type: ignore[arg-type]
                for gate in GATES[to]
            ]
        job = self.runtime.ledger.job(manifest.id, "backfill")
        request = control.pending_request(row)
        return {
            "id": manifest.id,
            "phase": row["phase"],
            "status": row["status"],
            "readPercent": int(row["read_percent"]),
            "owner": manifest.owner,
            "deadline": manifest.deadline,
            "flag": manifest.flag,
            "shape": manifest.shape,
            "table": manifest.table,
            "phaseEnteredAt": _time(row["phase_entered_at"]),
            "next": to,
            "gates": gates,
            "needsApproval": to in APPROVAL,
            "pendingRequest": request
            and {
                "by": request["actor_id"],
                "to": request["to_phase"],
                "at": _time(request["at"]),
                "reason": request["reason"],
            },
            "backfill": job
            and {
                "status": job["status"],
                "rowsDone": int(job["rows_done"]),
                "rowsTotal": _int(job["rows_total"]),
                "throttleReason": job["throttle_reason"],
            },
        }

    def _detail(self, control: Control, user: Mapping[str, Any]) -> dict[str, Any]:
        row = control.row()
        manifest = control.manifest
        facts = control.facts(row)
        runtime = self.runtime
        ledger = runtime.ledger
        variant = runtime.variant(manifest, runtime.fresh_state(manifest.id), None)
        return {
            **self._summary(control, row, facts),
            "planHash": manifest.plan_hash,
            "source": {"table": manifest.table, "columns": manifest.source_columns},
            "target": {
                "table": manifest.data["target"]["table"],
                "columns": manifest.target_columns,
            },
            "policy": manifest.policy,
            "ramp": manifest.data["ramp"],
            "facts": facts,
            "behaviour": behaviour(row["phase"], row["status"], variant),
            "retreats": list(RETREATS.get(row["phase"], ())),
            "canRollback": row["phase"] in ROLLBACK_FROM,
            "jobs": [_job(job) for job in ledger.jobs(manifest.id, "backfill")[-10:]],
            "checks": [_check(check) for check in ledger.checks(manifest.id, 20)],
            "events": [_event(event) for event in ledger.events(manifest.id)],
            "auditValid": ledger.events_valid(manifest.id),
            "permissions": {
                "operate": self._can(user, "editor"),
                "approve": self._can(user, "approver"),
            },
        }

    # --- The actions ---

    def _act(self, control: Control, user: Mapping[str, Any], data: dict[str, Any]) -> Answer:
        action = data.get("action")
        if action not in ACTIONS:
            raise Problem(422, "INVALID", f'"action" is one of: {", ".join(ACTIONS)}')
        self._need(user, "approver" if action == "approve" else "editor")
        step = _Step(
            control,
            {"kind": "person", "id": str(user["id"])},
            _reason(data),
            _attest_of(data),
            data,
        )
        if action == "verify":
            direction = "reverse" if data.get("direction") == "reverse" else "forward"
            Verifier(self.runtime, control.manifest).run(direction)
        elif action == "backfill":
            self._enqueue(control)
        else:
            _STEPS.get(action, _change)(step)
        return _json(self._detail(control, user))

    def _enqueue(self, control: Control) -> None:
        enqueue = self.runtime.config.enqueue
        if enqueue is None:
            raise MigrateError(
                "This app has no job system for the backfill. "
                f"Run `{self.runtime.backfill_command}`."
            )
        enqueue(control.id)


def _json(body: Mapping[str, Any], status: int = 200, kind: str = JSON) -> Answer:
    return {"status": status, "headers": {"Content-Type": kind}, "body": json.dumps(body)}


def _problem(error: Problem) -> Answer:
    body = {
        "type": "about:blank",
        "title": str(error),
        "status": error.status,
        "code": error.code,
        **error.extra,
    }
    return _json(body, error.status, PROBLEM)


def _body(text: Any) -> dict[str, Any]:
    try:
        data = json.loads(text) if text else {}
    except ValueError:
        raise Problem(422, "INVALID", "The body is not JSON") from None
    if not isinstance(data, dict):
        raise Problem(422, "INVALID", "The body is a JSON object")
    return data


def _reason(data: Mapping[str, Any]) -> str:
    value = data.get("reason")
    if isinstance(value, str) and value.strip() and len(value) <= 1000:
        return value
    raise Problem(422, "INVALID", "A reason (1 to 1000 characters) is required")


def _time(value: Any) -> str | None:
    """A time of the ledger, as UTC text with milliseconds."""
    time = utc_time(value)
    if time is None:
        return None
    return f"{time.strftime('%Y-%m-%dT%H:%M:%S')}.{time.microsecond // 1000:03d}Z"


def _int(value: Any) -> int | None:
    return None if value is None else int(value)


def _job(job: Row) -> dict[str, Any]:
    return {
        "id": int(job["id"]),
        "status": job["status"],
        "rowsDone": int(job["rows_done"]),
        "rowsTotal": _int(job["rows_total"]),
        "batchSize": int(job["batch_size"]),
        "attempts": int(job["attempts"]),
        "throttleReason": job["throttle_reason"],
        "lastError": job["last_error"],
        "startedAt": _time(job["started_at"]),
        "finishedAt": _time(job["finished_at"]),
    }


def _check(check: Row) -> dict[str, Any]:
    return {
        "kind": check["kind"],
        "direction": check["direction"],
        "name": check["name"],
        "rowsCompared": int(check["rows_compared"]),
        "mismatches": int(check["mismatches"]),
        "sampleKeys": json.loads(check["sample_keys"] or "[]"),
        "ranAt": _time(check["ran_at"]),
    }


def _event(event: Row) -> dict[str, Any]:
    return {
        "action": event["action"],
        "fromPhase": event["from_phase"],
        "toPhase": event["to_phase"],
        "fromStatus": event["from_status"],
        "toStatus": event["to_status"],
        "actorKind": event["actor_kind"],
        "actorId": event["actor_id"],
        "approvedBy": event["approved_by"],
        "reason": event["reason"],
        "at": _time(event["at"]),
    }


REASONS: Final[Mapping[int, str]] = {
    200: "OK",
    401: "Unauthorized",
    403: "Forbidden",
    404: "Not Found",
    409: "Conflict",
    422: "Unprocessable Content",
}


def wsgi_app(
    api: AdminApi, prefix: str = ""
) -> Callable[[Mapping[str, Any], Callable[..., Any]], Iterable[bytes]]:
    """A WSGI app for the admin API.

    Mount it at `benchdog/api/migrate`. When the host does not remove the mount path from
    `PATH_INFO`, give the mount path as `prefix`. The `authenticate` setting gets the WSGI
    environ.
    """
    mount = "/" + prefix.strip("/") if prefix.strip("/") else ""

    def app(environ: Mapping[str, Any], start_response: Callable[..., Any]) -> Iterable[bytes]:
        path = str(environ.get("PATH_INFO") or "/")
        if mount and (path == mount or path.startswith(mount + "/")):
            path = path[len(mount) :]
        headers = {
            name[5:].replace("_", "-"): value
            for name, value in environ.items()
            if name.startswith("HTTP_")
        }
        try:
            length = int(environ.get("CONTENT_LENGTH") or 0)
        except ValueError:
            length = 0
        body = environ["wsgi.input"].read(length) if length > 0 else b""
        request = {
            "method": environ.get("REQUEST_METHOD", "GET"),
            "path": path,
            "headers": headers,
            "body": body,
        }
        answer = api.handle(request, native=environ)
        content = str(answer["body"]).encode()
        status = int(answer["status"])
        start_response(
            f"{status} {REASONS.get(status, 'Error')}",
            [*answer["headers"].items(), ("Content-Length", str(len(content)))],
        )
        return [content]

    return app
