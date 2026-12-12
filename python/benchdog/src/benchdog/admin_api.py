"""The admin and client API (``spec/openapi.yaml``) as one handler with no web framework.

A host (Django, FastAPI, Flask) makes a :class:`Request` from its own request, calls the handler,
and sends the :class:`Response`. The port is from ``packages/admin-api/src/index.ts``::

    handler = create_admin_api(store=store, environments=[{"name": "production"}],
                               authenticate=authenticate, role_for=role_for)
    response = handler(Request("GET", "/environments", {}, {"authorization": "..."}))
"""

import json
import math
import re
import time
import uuid
from collections.abc import Callable, Iterator, Mapping
from dataclasses import dataclass, field
from importlib.resources import files
from typing import Any, NotRequired, TypedDict

from jsonschema import Draft202012Validator, FormatChecker, ValidationError, validators
from jsonschema.protocols import Validator
from referencing import Registry, Resource

from .approvals import ApprovalStore, MemoryApprovalStore
from .audit import verify_chain
from .client import client_payload
from .evaluate import Groups, evaluate
from .schedule import apply_due_schedules
from .store import ALL_CAPABILITIES, FlagStore, NotFoundError, iso_time
from .values import parse_time


@dataclass(frozen=True)
class Request:
    """A request, as the host gives it to the handler."""

    method: str
    path: str
    """The decoded path below the mount point of the API, for example ``/environments``."""
    query: Mapping[str, str]
    """The first value of each query parameter."""
    headers: Mapping[str, str]
    """The headers, with lower-case names."""
    body: bytes = b""
    native: Any = None
    """The request object of the host framework, for ``authenticate`` and ``actor_for``."""


@dataclass
class Response:
    """A response. A stream (``GET /stream``) has an iterator as its body."""

    status: int
    headers: dict[str, str] = field(default_factory=dict)
    body: bytes | Iterator[bytes] = b""


class Environment(TypedDict):
    """An environment of the host. The list order is the promotion order."""

    name: str
    protected: NotRequired[bool]
    promotes_to: NotRequired[str | None]


class Audience(TypedDict, total=False):
    """What the dashboard shows about groups and actors. It does not change evaluation."""

    groups: list[dict[str, Any]]
    """Each group has a ``key`` and an optional ``description``."""
    actor_types: list[dict[str, Any]]
    """Each actor type has a ``type`` and an optional ``label``."""
    lookup_actors: Callable[[dict[str, Any], dict[str, Any]], list[dict[str, Any]]]
    """Finds actors for a query (``q`` or ``ids``, ``type``, ``limit``) and the user."""


User = dict[str, Any]
"""The signed-in user: ``{"id": ..., "name": ...}``. The name is optional."""

Handler = Callable[[Request], Response]

RANK = {"viewer": 1, "editor": 2, "approver": 3, "admin": 4}
SOURCES = {"dashboard", "cli"}
STALE_DAYS = 30
# The stored states for each value of "state" of the approvals route (console API data, FR-7).
_APPROVAL_STATES = {
    "pending": ("pending",),
    "applied": ("applied",),
    "rejected": ("rejected",),
    "decided": ("applied", "rejected"),
}
STREAM_POLL_SECONDS = 1.0
KEEP_ALIVE_SECONDS = 25.0

_SCHEMA = json.loads((files(__package__) / "flag.schema.json").read_text())
_REGISTRY: Registry[Any] = Registry().with_resource(_SCHEMA["$id"], Resource.from_contents(_SCHEMA))
_FORMATS = FormatChecker([])
_DATE_TIME = re.compile(
    r"\d{4}-\d\d-\d\d[t ]\d\d:\d\d:\d\d(\.\d+)?(z|[+-]\d\d:\d\d)", re.IGNORECASE
)


@_FORMATS.checks("date-time")
def _date_time(value: object) -> bool:
    if not isinstance(value, str):
        return True
    text = value.upper().replace(" ", "T")
    return _DATE_TIME.fullmatch(value) is not None and parse_time(text) is not None


def _pattern(
    _validator: Validator, pattern: str, instance: object, _schema: Any
) -> Iterator[ValidationError]:
    # A JSON Schema pattern is ECMA-262: its `$` does not match before a final newline, as
    # Python's `$` does. `\Z` matches only at the end.
    text = pattern[:-1] + r"\Z" if pattern.endswith("$") else pattern
    if isinstance(instance, str) and not re.search(text, instance):
        yield ValidationError(f"{instance!r} does not match {pattern!r}")


_Validator = validators.create(
    meta_schema=Draft202012Validator.META_SCHEMA,
    validators={**Draft202012Validator.VALIDATORS, "pattern": _pattern},
    type_checker=Draft202012Validator.TYPE_CHECKER,
)
_FLAG = _Validator(_SCHEMA, registry=_REGISTRY, format_checker=_FORMATS)
_EXPRESSION = _Validator({"$ref": f"{_SCHEMA['$id']}#/$defs/expression"}, registry=_REGISTRY)


class Problem(Exception):
    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.code = code


def _invalid(message: str) -> Problem:
    return Problem(422, "INVALID", message)


def _json(body: Any, status: int = 200, headers: dict[str, str] | None = None) -> Response:
    text = json.dumps(body, separators=(",", ":"), ensure_ascii=False)
    return Response(status, {"content-type": "application/json", **(headers or {})}, text.encode())


def _problem(p: Problem) -> Response:
    body = {"type": "about:blank", "title": str(p), "status": p.status, "code": p.code}
    response = _json(body, p.status)
    response.headers["content-type"] = "application/problem+json"
    return response


def _read_reason(value: object) -> str:
    if not isinstance(value, str) or value.strip() == "" or len(value) > 1000:
        raise _invalid("A reason (1 to 1000 characters) is required")
    return value


def _no_constant(name: str) -> Any:
    raise ValueError(f"{name} is not JSON")


def _read_body(request: Request) -> dict[str, Any]:
    try:
        body = json.loads(request.body, parse_constant=_no_constant)
    except ValueError:
        body = None
    if not isinstance(body, dict):
        raise _invalid("The body must be a JSON object")
    return body


def _number(text: str | None) -> float:
    """``Number(text)`` of JavaScript: a blank text is 0, and a bad text is NaN."""
    if text is None:
        return math.nan
    if text.strip() == "":
        return 0.0
    try:
        return float(text)
    except ValueError:
        return math.nan


def _serve_keys(serve: dict[str, Any] | None) -> list[str]:
    if serve is None:
        return []
    if "variation" in serve:
        return [serve["variation"]]
    return [r["variation"] for r in serve["rollout"]]


def _variation_keys(flag: dict[str, Any]) -> list[str]:
    return [v["key"] for v in flag.get("variations", [{"key": "off"}, {"key": "on"}])]


def _check_variations(flag: dict[str, Any]) -> None:
    """Each variation key that a flag names must exist (SPEC section 5.3)."""
    keys = _variation_keys(flag)
    named = [
        flag.get("offVariation", "off"),
        flag.get("onVariation", "on"),
        *_serve_keys(flag.get("fallthrough")),
        *(key for rule in flag.get("rules", []) for key in _serve_keys(rule["serve"])),
        *(
            key
            for s in flag.get("schedule", [])
            for key in _serve_keys(s["set"].get("fallthrough"))
        ),
    ]
    for key in named:
        if key not in keys:
            raise _invalid(f'The flag names the variation "{key}", which it does not have')


def _check_prerequisites(flag: dict[str, Any], flag_set: dict[str, Any]) -> None:
    """Each prerequisite must name a flag of the set, and a variation of that flag."""
    for pre in flag.get("prerequisites", []):
        other = flag_set["flags"].get(pre["flag"])
        if other is None:
            raise _invalid(f'The prerequisite flag "{pre["flag"]}" does not exist')
        if pre["variation"] not in _variation_keys(other):
            raise _invalid(f'The flag "{pre["flag"]}" has no variation "{pre["variation"]}"')


def _uses_segment(expression: Any, name: str) -> bool:
    """Does the expression call ``Segment`` with this name?"""
    if not isinstance(expression, dict):
        return False
    for fn, args in expression.items():
        items = args if isinstance(args, list) else [args]
        if fn == "Segment" and items and items[0] == name:
            return True
        if any(_uses_segment(arg, name) for arg in items):
            return True
    return False


def _segment_users(flag_set: dict[str, Any], name: str) -> list[str]:
    flags = [
        f'flag "{flag["key"]}"'
        for flag in flag_set["flags"].values()
        if any(
            _uses_segment(e, name)
            for e in [
                flag.get("gates", {}).get("expression"),
                *(r["expression"] for r in flag.get("rules", [])),
                *(s["set"].get("gates", {}).get("expression") for s in flag.get("schedule", [])),
            ]
        )
    ]
    segments = [
        f'segment "{other}"'
        for other, e in flag_set.get("segments", {}).items()
        if other != name and _uses_segment(e, name)
    ]
    return flags + segments


def _uniform(flag: dict[str, Any]) -> bool:
    """Does the flag give each actor the same value?"""
    if flag.get("enabled") is False:
        return True
    g = flag.get("gates", {})
    if g.get("boolean") is True or g.get("percentageOfActors", 0) >= 100:
        return True
    targeted = (
        len(g.get("actors", [])) > 0
        or len(g.get("groups", [])) > 0
        or g.get("expression") is not None
        or g.get("percentageOfActors", 0) > 0
        or g.get("percentageOfTime", 0) > 0
        or len(flag.get("rules", [])) > 0
        or "rollout" in flag.get("fallthrough", {})
        or len(flag.get("schedule", [])) > 0
    )
    return not targeted


def _stale_flags(flag_set: dict[str, Any], last_changed: dict[str, str]) -> dict[str, Any]:
    """``staleFlags`` of ``packages/core/src/usage.ts``.

    shortcut: Python has no usage store yet, so each flag has no evaluations. Add a usage store
    when a Python app needs the "not evaluated" report.
    """
    now = time.time()
    limit = now - STALE_DAYS * 86_400
    result: dict[str, Any] = {}
    for key, flag in flag_set["flags"].items():
        base = {"lastEvaluatedAt": None, "lastVariation": None, "count": 0}
        changed = parse_time(last_changed[key]) if key in last_changed else None
        changed = now if changed is None else changed
        if _uniform(flag) and changed < limit:
            reason = f"The same for everyone for {STALE_DAYS} days"
            result[key] = {**base, "stale": True, "staleReason": reason}
        elif changed < limit:
            reason = f"Not evaluated for {STALE_DAYS} days"
            result[key] = {**base, "stale": True, "staleReason": reason}
        else:
            result[key] = {**base, "stale": False}
    return result


CSV_COLUMNS = ["seq", "at", "environment", "flag", "segment", "action", "actor", "source"]
CSV_COLUMNS += ["reason", "hash"]


def _cell(value: Any) -> str:
    text = "" if value is None else str(value)
    return '"' + text.replace('"', '""') + '"' if re.search(r'[",\r\n]', text) else text


def audit_csv(entries: list[dict[str, Any]]) -> str:
    """The entries as CSV (RFC 4180). The actor column has the name, or the id."""
    rows = [
        ",".join(
            _cell(e["actor"].get("name", e["actor"]["id"]) if c == "actor" else e.get(c))
            for c in CSV_COLUMNS
        )
        for e in entries
    ]
    return "\r\n".join([",".join(CSV_COLUMNS), *rows])


CHECK_REASONS = {
    "disabled": "The flag is off",
    "prerequisite": "A prerequisite flag does not have the necessary variation",
    "boolean": "The flag is on for each actor",
    "actor": "The actor is in the actor list",
    "group": "The actor is in a group of the flag",
    "expression": "The actor matches the expression, with no attributes",
    "rule": "A rule matches",
    "percentageOfActors": "The actor is in the percentage of actors",
    "percentageOfTime": "The percentage of time gate is on for this request",
    "fallthrough": "No gate matches",
}
"""The text of ``GET /flags/:key/check`` for each step that can decide an evaluation."""


def create_admin_api(
    *,
    store: FlagStore,
    environments: list[Environment],
    authenticate: Callable[[Request], User | None],
    role_for: Callable[[User, str], str | None],
    actor_for: Callable[[Request, User | None], dict[str, Any] | None] | None = None,
    groups: Groups | None = None,
    audience: Audience | None = None,
    approvals: ApprovalStore | None = None,
    cron_secret: str | None = None,
    references: dict[str, Any] | Callable[[], dict[str, Any]] | None = None,
    observe_rules: dict[str, Any] | None = None,
) -> Handler:
    """Creates the admin and client API as one handler.

    ``authenticate`` finds the signed-in user, and ``role_for`` gives the user's role in an
    environment (``viewer``, ``editor``, ``approver``, ``admin``) or ``None``. ``actor_for``
    gives the actor of ``GET /client`` (default: ``{"id": user["id"]}``). ``references`` is the
    output of ``benchdog refs --json``, or a function that gives it. ``cron_secret`` turns on
    ``POST /cron/schedules``. ``approvals`` keeps the requests of protected environments
    (default: in memory). ``observe_rules`` are the Observe rules of ``GET /client``
    (OBSERVE.md section 7). shortcut: they come from config, and no route writes them. Phase 20
    or 21 stores them, with audit.
    """
    approval_store: ApprovalStore = approvals or MemoryApprovalStore()
    known = {e["name"]: e for e in environments}
    registry = groups or {}
    first = environments[0]["name"]

    def environment(name: str) -> str:
        if name not in known:
            raise Problem(404, "NOT_FOUND", f'No environment "{name}"')
        return name

    def signed_in(request: Request) -> User:
        user = authenticate(request)
        if not user:
            raise Problem(401, "UNAUTHENTICATED", "Sign in first")
        return user

    def need(user: User, env: str, role: str) -> None:
        actual = role_for(user, env)
        if not actual or RANK[actual] < RANK[role]:
            raise Problem(403, "FORBIDDEN", f"This needs the {role} role in {env}")

    def any_role(user: User) -> None:
        """A user with a role in one environment or more: for a read with no environment."""
        if not any(role_for(user, e["name"]) for e in environments):
            raise Problem(403, "FORBIDDEN", "This needs a role")

    def query_environment(request: Request) -> str:
        name = request.query.get("environment")
        if not name:
            raise _invalid('"environment" is required')
        return environment(name)

    def etag(env: str) -> str:
        return f'"{store.version(env)}"'

    def check_if_match(request: Request, env: str) -> None:
        expected = request.headers.get("if-match")
        if expected and expected != "*" and expected != etag(env):
            raise Problem(412, "PRECONDITION_FAILED", "The flag set changed after you read it")

    def audit_input(
        request: Request, user: User, reason: str, action: str | None = None
    ) -> dict[str, Any]:
        source = request.headers.get("x-benchdog-source")
        return {
            "actor": {"id": user["id"], **({"name": user["name"]} if user.get("name") else {})},
            "source": source if source in SOURCES else "api",
            "reason": reason,
            **({"action": action} if action else {}),
        }

    def write(env: str, change: dict[str, Any], audit: dict[str, Any]) -> None:
        try:
            store.write(env, change, audit)
        except NotFoundError as e:
            raise Problem(404, "NOT_FOUND", str(e)) from e

    def change(
        request: Request,
        user: User,
        env: str,
        next_change: dict[str, Any],
        reason: str,
        done: Callable[[], Response],
        action: str | None = None,
    ) -> Response:
        """Applies a change, or, in a protected environment, keeps it as an approval request and
        answers 202. The kill switch does not use this: it never waits."""
        if known[env].get("protected"):
            approval = {
                "id": str(uuid.uuid4()),
                "environment": env,
                "state": "pending",
                "requestedBy": user["id"],
                "requestedAt": iso_time(time.time(), keep_millis=True),
                "reason": reason,
                "decidedBy": None,
                "change": next_change,
            }
            approval_store.create(approval)
            return _json(approval, 202)
        write(env, next_change, audit_input(request, user, reason, action))
        return done()

    def flag_in(env: str, key: str) -> dict[str, Any]:
        flag: dict[str, Any] | None = store.load(env)["flags"].get(key)
        if flag is None:
            raise Problem(404, "NOT_FOUND", f'No flag "{key}" in {env}')
        return flag

    def stream(env: str) -> Response:
        # The stream polls the store version, so it sees writes from each process of the host.
        # shortcut: each open stream holds one worker thread and reads the version each second.
        # On a host with few sync workers, add a change feed (Phase 15) and an async server.
        def events() -> Iterator[bytes]:
            version = store.version(env)
            yield b": connected\n\n"
            waited = 0.0
            while True:
                time.sleep(STREAM_POLL_SECONDS)
                waited += STREAM_POLL_SECONDS
                current = store.version(env)
                if current != version:
                    version = current
                    data = json.dumps({"environment": env}, separators=(",", ":"))
                    yield f"event: change\ndata: {data}\n\n".encode()
                    waited = 0.0
                elif waited >= KEEP_ALIVE_SECONDS:
                    yield b": keep-alive\n\n"
                    waited = 0.0

        # No `connection` header: WSGI servers refuse hop-by-hop headers from the app.
        headers = {"content-type": "text/event-stream", "cache-control": "no-cache"}
        return Response(200, headers, events())

    def capabilities(request: Request, _params: list[str]) -> Response:
        signed_in(request)
        return _json({"backend": "benchdog", "capabilities": ALL_CAPABILITIES, "audience": True})

    def me(request: Request, _params: list[str]) -> Response:
        user = signed_in(request)
        roles = {e["name"]: role for e in environments if (role := role_for(user, e["name"]))}
        return _json({"user": user, "roles": roles})

    def get_references(request: Request, _params: list[str]) -> Response:
        any_role(signed_in(request))
        if references is None:
            raise Problem(404, "NOT_FOUND", "Code references are not configured")
        return _json(references() if callable(references) else references)

    def list_environments(request: Request, _params: list[str]) -> Response:
        signed_in(request)
        return _json(
            {
                "environments": [
                    {
                        "name": e["name"],
                        "protected": e.get("protected", False),
                        "promotesTo": e.get("promotes_to"),
                    }
                    for e in environments
                ]
            }
        )

    def get_flags(request: Request, params: list[str]) -> Response:
        user = signed_in(request)
        env = environment(params[0])
        need(user, env, "viewer")
        return _json(store.load(env), 200, {"etag": etag(env)})

    def get_flag(request: Request, params: list[str]) -> Response:
        user = signed_in(request)
        env = environment(params[0])
        need(user, env, "viewer")
        return _json(flag_in(env, params[1]), 200, {"etag": etag(env)})

    def put_flag(request: Request, params: list[str]) -> Response:
        user = signed_in(request)
        env = environment(params[0])
        key = params[1]
        need(user, env, "editor")
        body = _read_body(request)
        reason = _read_reason(body.get("reason"))
        error = next(iter(_FLAG.iter_errors(body.get("flag"))), None)
        if error is not None:
            path = "/" + "/".join(str(p) for p in error.absolute_path)
            raise _invalid(f"The flag is not valid: {path} {error.message}")
        flag: dict[str, Any] = body["flag"]
        if flag["key"] != key:
            raise _invalid(f'The body key "{flag["key"]}" is not the path key "{key}"')
        _check_variations(flag)
        _check_prerequisites(flag, store.load(env))
        check_if_match(request, env)
        return change(
            request,
            user,
            env,
            {"kind": "putFlag", "flag": flag},
            reason,
            lambda: _json(flag, 200, {"etag": etag(env)}),
        )

    def delete_flag(request: Request, params: list[str]) -> Response:
        user = signed_in(request)
        env = environment(params[0])
        need(user, env, "editor")
        reason = _read_reason(request.query.get("reason"))
        check_if_match(request, env)
        flag_in(env, params[1])
        return change(
            request,
            user,
            env,
            {"kind": "deleteFlag", "key": params[1]},
            reason,
            lambda: Response(204),
        )

    def kill(request: Request, params: list[str]) -> Response:
        user = signed_in(request)
        env = environment(params[0])
        key = params[1]
        body = _read_body(request)
        reason = _read_reason(body.get("reason"))
        targets = (
            [e["name"] for e in environments] if body.get("allEnvironments") is True else [env]
        )
        flag_in(env, key)
        found: list[tuple[str, dict[str, Any]]] = []
        for target in targets:
            flag = store.load(target)["flags"].get(key)
            if flag is None:
                continue
            need(user, target, "editor")
            found.append((target, flag))
        for target, flag in found:
            write(
                target,
                {"kind": "putFlag", "flag": {**flag, "enabled": False}},
                audit_input(request, user, reason, "flag.kill"),
            )
        return _json(flag_in(env, key))

    def promote(request: Request, params: list[str]) -> Response:
        user = signed_in(request)
        env = environment(params[0])
        need(user, env, "viewer")
        body = _read_body(request)
        reason = _read_reason(body.get("reason"))
        to = body.get("to")
        if not isinstance(to, str) or to not in known:
            raise _invalid('"to" must be an environment')
        need(user, to, "editor")
        flag = flag_in(env, params[1])
        return change(
            request,
            user,
            to,
            {"kind": "putFlag", "flag": flag},
            reason,
            lambda: _json(flag),
            "flag.promote",
        )

    def put_segment(request: Request, params: list[str]) -> Response:
        user = signed_in(request)
        env = environment(params[0])
        name = params[1]
        need(user, env, "editor")
        body = _read_body(request)
        reason = _read_reason(body.get("reason"))
        if "expression" not in body or not _EXPRESSION.is_valid(body["expression"]):
            raise _invalid("The expression is not valid")
        expression = body["expression"]
        return change(
            request,
            user,
            env,
            {"kind": "putSegment", "name": name, "expression": expression},
            reason,
            lambda: _json({"name": name, "expression": expression}),
        )

    def delete_segment(request: Request, params: list[str]) -> Response:
        user = signed_in(request)
        env = environment(params[0])
        name = params[1]
        need(user, env, "editor")
        reason = _read_reason(request.query.get("reason"))
        users = _segment_users(store.load(env), name)
        if users:
            raise Problem(409, "CONFLICT", f"The segment is in use: {', '.join(users)}")
        return change(
            request,
            user,
            env,
            {"kind": "deleteSegment", "name": name},
            reason,
            lambda: Response(204),
        )

    def audit(request: Request, params: list[str]) -> Response:
        user = signed_in(request)
        env = environment(params[0])
        need(user, env, "viewer")
        q = request.query
        asked = _number(q.get("limit", "50"))
        limit = int(min(max(asked if asked and not math.isnan(asked) else 50, 1), 500))
        before = _number(q["before"]) if "before" in q else math.inf
        matching = [
            e
            for e in reversed(store.audit_log(env))
            if e["seq"] < before
            and ("flag" not in q or e.get("flag") == q["flag"])
            and ("actor" not in q or e["actor"]["id"] == q["actor"])
        ]
        entries = matching[:limit]
        return _json(
            {"entries": entries, "next": entries[-1]["seq"] if len(matching) > limit else None}
        )

    def audit_export(request: Request, params: list[str]) -> Response:
        user = signed_in(request)
        env = environment(params[0])
        need(user, env, "viewer")
        entries = store.audit_log(env)
        file_format = request.query.get("format", "json")
        if file_format == "csv":
            headers = {
                "content-type": "text/csv; charset=utf-8",
                "content-disposition": f'attachment; filename="benchdog-audit-{env}.csv"',
            }
            return Response(200, headers, audit_csv(entries).encode())
        if file_format != "json":
            raise _invalid('"format" must be csv or json')
        disposition = f'attachment; filename="benchdog-audit-{env}.json"'
        return _json(entries, 200, {"content-disposition": disposition})

    def audit_verify(request: Request, params: list[str]) -> Response:
        user = signed_in(request)
        env = environment(params[0])
        need(user, env, "viewer")
        return _json(verify_chain(store.audit_log(env)))

    def list_approvals(request: Request, params: list[str]) -> Response:
        user = signed_in(request)
        env = environment(params[0])
        need(user, env, "viewer")
        state = request.query.get("state", "pending")
        states = _APPROVAL_STATES.get(state)
        if states is None:
            raise _invalid('"state" must be pending, applied, rejected or decided')
        found = [a for a in approval_store.list(env) if a["state"] in states]
        if state != "pending":
            # The decided requests: newest decision first, at most 200.
            found.sort(key=lambda a: str(a.get("decidedAt") or a["requestedAt"]), reverse=True)
            found = found[:200]
        return _json({"approvals": [{"decidedAt": None, **a} for a in found]})

    def decide(request: Request, params: list[str]) -> Response:
        user = signed_in(request)
        env = environment(params[0])
        id, decision = params[1], params[2]
        need(user, env, "approver")
        reason = _read_reason(_read_body(request).get("reason"))
        approval = approval_store.get(env, id)
        if approval is None:
            raise Problem(404, "NOT_FOUND", f'No approval "{id}"')
        if approval["requestedBy"] == user["id"]:
            raise Problem(403, "FORBIDDEN", "A second person must decide a request")
        decided = approval_store.decide(
            env,
            id,
            {
                "state": "approved" if decision == "approve" else "rejected",
                "decidedBy": user["id"],
                "decisionReason": reason,
                "decidedAt": iso_time(time.time(), keep_millis=True),
            },
        )
        if decided is None:
            raise Problem(409, "CONFLICT", f"The request is already {approval['state']}")
        if decision == "reject":
            return _json(decided)
        asked = f"{approval['reason']} (asked by {approval['requestedBy']}; approved: {reason})"
        write(env, decided["change"], audit_input(request, user, asked, "approval.approve"))
        approval_store.set_state(env, id, "applied")
        return _json({**decided, "state": "applied"})

    def usage(request: Request, params: list[str]) -> Response:
        user = signed_in(request)
        env = environment(params[0])
        need(user, env, "viewer")
        last_changed = {e["flag"]: e["at"] for e in store.audit_log(env) if "flag" in e}
        return _json({"flags": _stale_flags(store.load(env), last_changed)})

    def cron(request: Request, _params: list[str]) -> Response:
        if not cron_secret or request.headers.get("authorization") != f"Bearer {cron_secret}":
            raise Problem(401, "UNAUTHENTICATED", "The cron secret is wrong or not set")
        return _json(
            {"applied": {e["name"]: apply_due_schedules(store, e["name"]) for e in environments}}
        )

    def client(request: Request, _params: list[str]) -> Response:
        user = authenticate(request)
        env = environment(request.query.get("env", first))
        if actor_for is not None:
            actor = actor_for(request, user)
        else:
            actor = {"id": user["id"]} if user else None
        context = {"actor": actor} if actor else {}
        return _json(client_payload(store.load(env), context, groups=registry, rules=observe_rules))

    def get_audience(request: Request, _params: list[str]) -> Response:
        user = signed_in(request)
        env = query_environment(request)
        need(user, env, "viewer")
        options: Audience = audience or {}
        descriptions = {g["key"]: g.get("description") for g in options.get("groups", [])}
        flags: dict[str, list[str]] = {}
        for flag in store.load(env)["flags"].values():
            for key in dict.fromkeys(flag.get("gates", {}).get("groups", [])):
                flags.setdefault(key, []).append(flag["key"])
        keys = sorted({*descriptions, *registry, *flags})
        lookup = "lookup_actors" in options
        return _json(
            {
                "groups": [
                    {
                        "key": key,
                        **(
                            {"description": descriptions[key]}
                            if descriptions.get(key) is not None
                            else {}
                        ),
                        "registered": key in registry,
                        "flags": sorted(flags.get(key, [])),
                    }
                    for key in keys
                ],
                "actorTypes": [{**t, "lookup": lookup} for t in options.get("actor_types", [])],
                "actorLookup": lookup,
            }
        )

    def actors(request: Request, _params: list[str]) -> Response:
        user = signed_in(request)
        any_role(user)
        q = request.query
        if "q" not in q and "ids" not in q:
            raise _invalid('"q" or "ids" is required')
        ids = [i for i in q["ids"].split(",") if i][:50] if "ids" in q else None
        asked = _number(q.get("limit"))
        # With `ids`, the default is one actor for each id.
        wanted = int(asked) if math.isfinite(asked) else len(ids) if ids is not None else 10
        limit = min(max(wanted, 1), 50)
        query: dict[str, Any] = {
            **({"ids": ids} if ids is not None else {"q": q["q"]}),
            **({"type": q["type"]} if q.get("type") else {}),
            "limit": limit,
        }
        lookup = (audience or {}).get("lookup_actors")
        found = lookup(query, user) if lookup else []
        return _json({"actors": found[:limit]})

    def check(request: Request, params: list[str]) -> Response:
        user = signed_in(request)
        env = query_environment(request)
        need(user, env, "viewer")
        key = params[0]
        actor_id = request.query.get("actor")
        if not actor_id:
            raise _invalid('"actor" is required')
        flag_set = store.load(env)
        flag = flag_set["flags"].get(key)
        if flag is None:
            raise Problem(404, "NOT_FOUND", f'No flag "{key}" in {env}')
        # The actor has an id only, so an expression or a group that reads an attribute sees none.
        actor = {"id": actor_id}
        result = evaluate(flag_set, key, {"actor": actor}, None, groups=registry)
        group = next(
            (
                name
                for name in flag.get("gates", {}).get("groups", [])
                if name in registry and registry[name](actor) is True
            ),
            None,
        )
        if result.gate is None:
            reason = "The flag is not valid"
        elif result.gate == "group" and group:
            reason = f'The actor is in the group "{group}"'
        elif result.gate == "rule" and result.rule_id:
            reason = f'The rule "{result.rule_id}" matches'
        else:
            reason = CHECK_REASONS[result.gate]
        off = flag.get("offVariation", "off")
        enabled = result.variation is not None and result.variation != off
        return _json({"enabled": enabled, "reason": reason})

    def get_stream(request: Request, _params: list[str]) -> Response:
        return stream(environment(request.query.get("env", first)))

    env_path = "/environments/([^/]+)"
    routes: list[tuple[str, re.Pattern[str], Callable[[Request, list[str]], Response]]] = [
        (method, re.compile(pattern), handler)
        for method, pattern, handler in [
            ("GET", "/capabilities", capabilities),
            ("GET", "/me", me),
            ("GET", "/references", get_references),
            ("GET", "/environments", list_environments),
            ("GET", f"{env_path}/flags", get_flags),
            ("GET", f"{env_path}/flags/([^/]+)", get_flag),
            ("PUT", f"{env_path}/flags/([^/]+)", put_flag),
            ("DELETE", f"{env_path}/flags/([^/]+)", delete_flag),
            ("POST", f"{env_path}/flags/([^/]+)/kill", kill),
            ("POST", f"{env_path}/flags/([^/]+)/promote", promote),
            ("PUT", f"{env_path}/segments/([^/]+)", put_segment),
            ("DELETE", f"{env_path}/segments/([^/]+)", delete_segment),
            ("GET", f"{env_path}/audit", audit),
            ("GET", f"{env_path}/audit/export", audit_export),
            ("GET", f"{env_path}/audit/verify", audit_verify),
            ("GET", f"{env_path}/approvals", list_approvals),
            ("POST", f"{env_path}/approvals/([^/]+)/(approve|reject)", decide),
            ("GET", f"{env_path}/usage", usage),
            ("POST", "/cron/schedules", cron),
            ("GET", "/client", client),
            ("GET", "/audience", get_audience),
            ("GET", "/actors", actors),
            ("GET", "/flags/([^/]+)/check", check),
            ("GET", "/stream", get_stream),
        ]
    ]

    def handle(request: Request) -> Response:
        path = request.path or "/"
        try:
            for method, pattern, route in routes:
                match = pattern.fullmatch(path)
                if match and method == request.method:
                    return route(request, list(match.groups()))
            raise Problem(404, "NOT_FOUND", f"No route for {request.method} {path}")
        except Problem as p:
            return _problem(p)

    return handle
