"""Inputs at the edges: text that is not Unicode, a wrong secret, an unknown role, threads."""

import hashlib
import json
import threading
from typing import Any

import pytest

from benchdog.admin_api import Handler, Request, create_admin_api
from benchdog.approvals import MemoryApprovalStore
from benchdog.evaluate import evaluate
from benchdog.observe import code_host, code_origin, fingerprint, redact
from benchdog.store import MemoryStore
from benchdog.values import to_number

# A byte of a file name or of `errors="surrogateescape"` that is not UTF-8.
BAD = "\udcff"


def api(store: MemoryStore, role: str = "admin", **options: Any) -> Handler:
    return create_admin_api(
        store=store,
        environments=[{"name": "production"}],
        authenticate=lambda _: {"id": "alice"},
        role_for=lambda _user, _env: role,
        **options,
    )


def put(handler: Handler, body: bytes) -> tuple[int, Any]:
    response = handler(Request("PUT", "/environments/production/flags/a", {}, {}, body))
    assert isinstance(response.body, bytes)
    return response.status, json.loads(response.body)


def test_fingerprint_and_hash_of_a_text_that_is_not_unicode() -> None:
    # TextEncoder of the TypeScript core also writes U+FFFD.
    text = "E\nbad \N{REPLACEMENT CHARACTER}"
    error = {"type": "E", "message": f"bad {BAD}"}
    assert fingerprint(error) == hashlib.sha256(text.encode()).hexdigest()
    rules = {"salt": "s", "redact": [{"id": "k", "keys": ["a"], "action": "hash"}]}
    assert redact({"a": BAD}, rules) == redact({"a": "\N{REPLACEMENT CHARACTER}"}, rules)


@pytest.mark.parametrize(
    "body", [b'{"reason":"\\ud800","flag":{"key":"a"}}', b"[" * 200_000, b"\xff", b"[]"]
)
def test_a_body_that_the_store_cannot_keep_is_422(body: bytes) -> None:
    store = MemoryStore()
    status, problem = put(api(store), body)
    assert (status, problem["title"]) == (422, "The body must be a JSON object")
    assert store.audit_log("production") == []


def test_a_body_with_unicode_is_kept() -> None:
    store = MemoryStore()
    body = '{"reason":"Zoë \\ud83d\\udea9","flag":{"key":"a"}}'.encode()
    assert put(api(store), body)[0] == 200
    assert store.audit_log("production")[0]["reason"] == "Zoë 🚩"


def test_a_path_that_is_not_unicode_is_404() -> None:
    response = api(MemoryStore())(Request("GET", f"/environments/{BAD}/flags", {}, {}))
    assert response.status == 404


def test_a_role_that_the_api_does_not_know_is_403() -> None:
    handler = api(MemoryStore(), role="owner")
    assert handler(Request("GET", "/environments/production/flags", {}, {})).status == 403


@pytest.mark.parametrize(
    ("header", "status"),
    [("Bearer sécret", 200), ("Bearer secret", 401), ("sécret", 401), (f"Bearer {BAD}", 401)],
)
def test_the_cron_secret(header: str, status: int) -> None:
    handler = api(MemoryStore(), cron_secret="sécret")
    request = Request("POST", "/cron/schedules", {}, {"authorization": header})
    assert handler(request).status == status


def test_only_ascii_digits_are_a_number() -> None:
    assert [to_number(t) for t in ("42", "-1.5", "٣", "1.٣")] == [42, -1.5, None, None]
    line = {"code.file.path": "a.py", "code.line.number": "٣"}
    assert code_origin(line) == {"file": "a.py"}


def test_a_number_with_many_digits_does_not_raise() -> None:
    assert to_number("9" * 5000) == float("inf")
    assert to_number("-" + "9" * 5000) == float("-inf")


def matches(expression: Any, x: Any) -> Any:
    """The value of a flag with this expression, for an actor with the attribute ``x``."""
    flag = {"key": "a", "type": "boolean", "enabled": True, "gates": {"expression": expression}}
    context = {"actor": {"id": "alice", "attributes": {"x": x}}, "random": 0.5}
    return evaluate({"flags": {"a": flag}}, "a", context, None).value


# The largest float has 309 digits, so a number with more digits is infinity.
@pytest.mark.parametrize("digits", [308, 309, 310, 399, 400, 401, 5000])
def test_evaluate_with_a_text_of_many_digits(digits: int) -> None:
    number = {"Number": {"Property": "x"}}
    text = "9" * digits
    for limit in (5, 5.5, {"Number": "-" + "9" * 308}):
        assert matches({"GreaterThan": [number, limit]}, text) is True
        assert matches({"LessThan": [number, limit]}, text) is False
    assert matches({"LessThan": [number, 5]}, "-" + text) is True
    assert matches({"GreaterThan": [{"Time": number}, {"Now": []}]}, text) is True


@pytest.mark.parametrize("digits", [308, 309, 400])
def test_evaluate_with_an_integer_of_many_digits(digits: int) -> None:
    x = {"Property": "x"}
    integer = json.loads("9" * digits)
    for limit in (5, 5.5, {"Number": "-" + "9" * 308}):
        assert matches({"GreaterThan": [x, limit]}, integer) is True
        assert matches({"LessThan": [x, limit]}, integer) is False
    assert matches({"LessThan": [x, 5]}, -integer) is True
    assert matches({"GreaterThan": [{"Time": x}, {"Now": []}]}, integer) is True


def test_code_host_with_the_default_port() -> None:
    expected = {"base": "https://github.com/a/b", "kind": "github"}
    assert code_host("https://github.com:443/a/b.git") == expected
    assert code_host("https://github.com:8443/a/b.git") is None


def test_the_approvals_in_memory_from_more_than_one_thread() -> None:
    store = MemoryApprovalStore()
    errors: list[Exception] = []

    def create(prefix: int) -> None:
        for i in range(2000):
            at = f"{prefix}-{i}"
            store.create({"environment": "e", "id": at, "state": "pending", "requestedAt": at})

    def read() -> None:
        try:
            while any(w.is_alive() for w in writers):
                store.list("other")
        except RuntimeError as e:
            errors.append(e)

    writers = [threading.Thread(target=create, args=(i,)) for i in range(4)]
    reader = threading.Thread(target=read)
    for thread in (*writers, reader):
        thread.start()
    for thread in (*writers, reader):
        thread.join()
    assert errors == []
    assert len(store.list("e")) == 8000
