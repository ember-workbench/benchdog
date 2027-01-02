import json
from typing import Any

import pytest

from benchdog import MemoryStore
from benchdog.admin_api import Request, audit_csv, create_admin_api

handler = create_admin_api(
    store=MemoryStore(),
    environments=[{"name": "development"}],
    authenticate=lambda request: {"id": "alice"},
    role_for=lambda user, environment: "admin",
)


def put(key: str, flag: dict[str, Any]) -> int:
    body = json.dumps({"flag": flag, "reason": "test"}).encode()
    request = Request("PUT", f"/environments/development/flags/{key}", {}, {}, body)
    return handler(request).status


def test_a_flag_key_pattern_does_not_match_a_final_newline() -> None:
    # In Python, `$` also matches before a final newline. In JSON Schema (ECMA-262), it does not.
    assert put("a\n", {"key": "a\n"}) == 422
    assert put("a", {"key": "a", "prerequisites": [{"flag": "b\n", "variation": "on"}]}) == 422
    assert put("a", {"key": "a"}) == 200


# ---- Characterization of the audit, actors, check and change routes ----

AUDIT = {"actor": {"id": "seed"}, "source": "api"}


def make(**options: Any) -> tuple[Any, MemoryStore, dict[str, Any]]:
    store = MemoryStore()
    user: dict[str, Any] = {"id": "alice", "name": "Alice"}
    role = options.pop("role", "admin")
    api = create_admin_api(
        store=store,
        environments=options.pop("environments", [{"name": "development"}]),
        authenticate=lambda request: user,
        role_for=lambda u, environment: role,
        **options,
    )
    return api, store, user


def seed(store: MemoryStore, flag: dict[str, Any], environment: str = "development") -> None:
    store.write(environment, {"kind": "putFlag", "flag": flag}, AUDIT)


def get(api: Any, path: str, query: dict[str, str] | None = None) -> Any:
    return api(Request("GET", path, query or {}, {}))


def body_of(response: Any) -> Any:
    return json.loads(response.body)


def test_audit_defaults_and_limits() -> None:
    api, store, _ = make()
    for i in range(3):
        seed(store, {"key": f"f{i}"})
    path = "/environments/development/audit"
    everything = body_of(get(api, path))
    assert [e["seq"] for e in everything["entries"]] == [3, 2, 1]
    assert everything["next"] is None
    paged = body_of(get(api, path, {"limit": "2"}))
    assert [e["seq"] for e in paged["entries"]] == [3, 2]
    assert paged["next"] == 2
    assert len(body_of(get(api, path, {"limit": "-5"}))["entries"]) == 1
    assert len(body_of(get(api, path, {"limit": "0"}))["entries"]) == 3
    assert len(body_of(get(api, path, {"limit": "abc"}))["entries"]) == 3
    assert len(body_of(get(api, path, {"limit": "100000"}))["entries"]) == 3
    assert [e["seq"] for e in body_of(get(api, path, {"before": "3"}))["entries"]] == [2, 1]
    assert body_of(get(api, path, {"before": "x"}))["entries"] == []


def test_audit_gives_50_entries_by_default_and_500_at_most() -> None:
    api, store, _ = make()
    for i in range(52):
        seed(store, {"key": f"f{i}"})
    path = "/environments/development/audit"
    assert len(body_of(get(api, path))["entries"]) == 50
    assert len(body_of(get(api, path, {"limit": "abc"}))["entries"]) == 50
    assert len(body_of(get(api, path, {"limit": "0"}))["entries"]) == 50
    assert len(body_of(get(api, path, {"limit": "500"}))["entries"]) == 52


def test_audit_filters_by_flag_and_actor() -> None:
    api, store, _ = make()
    seed(store, {"key": "a"})
    seed(store, {"key": "b"})
    store.write(
        "development", {"kind": "putFlag", "flag": {"key": "a"}}, {**AUDIT, "actor": {"id": "bob"}}
    )
    path = "/environments/development/audit"
    assert [e["seq"] for e in body_of(get(api, path, {"flag": "a"}))["entries"]] == [3, 1]
    assert [e["seq"] for e in body_of(get(api, path, {"actor": "bob"}))["entries"]] == [3]
    both = body_of(get(api, path, {"flag": "b", "actor": "bob"}))
    assert both["entries"] == []


def test_actors_arguments_and_limits() -> None:
    calls: list[dict[str, Any]] = []

    def lookup(query: dict[str, Any], user: dict[str, Any]) -> list[dict[str, Any]]:
        calls.append(query)
        return [{"id": str(i)} for i in range(100)]

    api, _, _ = make(audience={"lookup_actors": lookup})
    assert get(api, "/actors").status == 422
    assert len(body_of(get(api, "/actors", {"q": "x"}))["actors"]) == 10
    assert calls[-1] == {"q": "x", "limit": 10}
    assert len(body_of(get(api, "/actors", {"q": "x", "limit": "500"}))["actors"]) == 50
    assert len(body_of(get(api, "/actors", {"q": "x", "limit": "-1"}))["actors"]) == 1
    body_of(get(api, "/actors", {"ids": "a,,b", "type": "user"}))
    assert calls[-1] == {"ids": ["a", "b"], "type": "user", "limit": 2}
    body_of(get(api, "/actors", {"ids": "a,b,c", "limit": "1"}))
    assert calls[-1] == {"ids": ["a", "b", "c"], "limit": 1}
    body_of(get(api, "/actors", {"ids": ",", "q": "x"}))
    assert calls[-1] == {"ids": [], "limit": 1}


def test_actors_without_a_lookup_is_empty() -> None:
    api, _, _ = make()
    assert body_of(get(api, "/actors", {"q": "x"})) == {"actors": []}


CHECK_CASES: list[tuple[dict[str, Any], bool, str]] = [
    ({"enabled": False}, False, "The flag is off"),
    (
        {"prerequisites": [{"flag": "missing", "variation": "on"}]},
        False,
        "A prerequisite flag does not have the necessary variation",
    ),
    ({"gates": {"boolean": True}}, True, "The flag is on for each actor"),
    ({"gates": {"actors": ["u1"]}}, True, "The actor is in the actor list"),
    ({"gates": {"groups": ["staff"]}}, True, 'The actor is in the group "staff"'),
    (
        {"gates": {"expression": {"Equal": [1, 1]}}},
        True,
        "The actor matches the expression, with no attributes",
    ),
    (
        {"rules": [{"id": "r1", "expression": {"Equal": [1, 1]}, "serve": {"variation": "on"}}]},
        True,
        'The rule "r1" matches',
    ),
    ({"gates": {"percentageOfActors": 100}}, True, "The actor is in the percentage of actors"),
    (
        {"gates": {"percentageOfTime": 100}},
        True,
        "The percentage of time gate is on for this request",
    ),
    ({}, False, "No gate matches"),
    ({"fallthrough": {"variation": "nope"}}, False, "The flag is not valid"),
]


def test_check_gives_the_reason_of_each_gate() -> None:
    api, store, _ = make(groups={"staff": lambda actor: True})
    for index, (extra, enabled, reason) in enumerate(CHECK_CASES):
        seed(store, {"key": f"c{index}", **extra})
        response = get(api, f"/flags/c{index}/check", {"environment": "development", "actor": "u1"})
        assert body_of(response) == {"enabled": enabled, "reason": reason}, extra


def test_check_refuses_a_bad_request() -> None:
    api, store, _ = make()
    seed(store, {"key": "a"})
    assert get(api, "/flags/a/check", {"actor": "u1"}).status == 422
    assert get(api, "/flags/a/check", {"environment": "development"}).status == 422
    assert get(api, "/flags/zz/check", {"environment": "development", "actor": "u"}).status == 404
    assert get(api, "/flags/a/check", {"environment": "nowhere", "actor": "u"}).status == 404


def test_a_group_that_does_not_match_falls_through() -> None:
    api, store, _ = make(groups={"staff": lambda actor: False})
    seed(store, {"key": "g", "gates": {"groups": ["staff"]}})
    response = get(api, "/flags/g/check", {"environment": "development", "actor": "u1"})
    assert body_of(response) == {"enabled": False, "reason": "No gate matches"}


def test_a_change_in_a_protected_environment_waits_for_approval() -> None:
    api, store, _ = make(environments=[{"name": "production", "protected": True}])
    body = json.dumps({"flag": {"key": "a"}, "reason": "ship"}).encode()
    response = api(Request("PUT", "/environments/production/flags/a", {}, {}, body))
    assert response.status == 202
    approval = body_of(response)
    assert (approval["state"], approval["requestedBy"], approval["reason"]) == (
        "pending",
        "alice",
        "ship",
    )
    assert approval["change"] == {"kind": "putFlag", "flag": {"key": "a"}}
    assert store.load("production")["flags"] == {}
    listed = get(api, "/environments/production/approvals")
    assert [a["id"] for a in body_of(listed)["approvals"]] == [approval["id"]]


def test_a_change_writes_the_audit_entry_with_its_source_and_action() -> None:
    api, store, _ = make(environments=[{"name": "development"}, {"name": "production"}])
    seed(store, {"key": "a"})
    body = json.dumps({"to": "production", "reason": "go"}).encode()
    headers = {"x-benchdog-source": "cli"}
    response = api(Request("POST", "/environments/development/flags/a/promote", {}, headers, body))
    assert response.status == 200
    (entry,) = store.audit_log("production")
    assert (entry["action"], entry["source"], entry["reason"]) == ("flag.promote", "cli", "go")
    assert entry["actor"] == {"id": "alice", "name": "Alice"}


def test_stale_flags_report_uniform_and_unused_flags() -> None:
    from benchdog.admin_api import _uniform

    cases: list[tuple[dict[str, Any], bool]] = [
        ({}, True),
        ({"enabled": False, "gates": {"actors": ["a"]}}, True),
        ({"gates": {"boolean": True}}, True),
        ({"gates": {"percentageOfActors": 100}}, True),
        ({"gates": {"actors": ["a"]}}, False),
        ({"gates": {"groups": ["g"]}}, False),
        ({"gates": {"expression": {"Equal": [1, 1]}}}, False),
        ({"gates": {"percentageOfActors": 5}}, False),
        ({"gates": {"percentageOfTime": 5}}, False),
        ({"rules": [{"id": "r"}]}, False),
        ({"fallthrough": {"rollout": []}}, False),
        ({"fallthrough": {"variation": "on"}}, True),
        ({"schedule": [{"at": "2030-01-01T00:00:00Z", "set": {}}]}, False),
    ]
    for flag, expected in cases:
        assert _uniform(flag) is expected, flag


# ---- Characterization of the other routes ----


def send(
    api: Any,
    method: str,
    path: str,
    body: dict[str, Any] | None = None,
    query: dict[str, str] | None = None,
    headers: dict[str, str] | None = None,
) -> Any:
    raw = json.dumps(body).encode() if body is not None else b""
    return api(Request(method, path, query or {}, headers or {}, raw))


def test_the_routes_of_flags_and_segments() -> None:
    api, store, _ = make(references={"refs": 1}, environments=[{"name": "development"}])
    base = "/environments/development"
    assert body_of(get(api, "/capabilities"))["backend"] == "benchdog"
    assert body_of(get(api, "/me")) == {
        "user": {"id": "alice", "name": "Alice"},
        "roles": {"development": "admin"},
    }
    assert body_of(get(api, "/references")) == {"refs": 1}
    assert body_of(get(api, "/environments")) == {
        "environments": [{"name": "development", "protected": False, "promotesTo": None}]
    }
    put = send(api, "PUT", f"{base}/flags/a", {"flag": {"key": "a"}, "reason": "r"})
    assert (put.status, put.headers["etag"]) == (200, '"1"')
    assert body_of(get(api, f"{base}/flags"))["flags"] == {"a": {"key": "a"}}
    assert body_of(get(api, f"{base}/flags/a")) == {"key": "a"}
    assert get(api, f"{base}/flags/zz").status == 404
    stale = send(
        api,
        "PUT",
        f"{base}/flags/a",
        {"flag": {"key": "a"}, "reason": "r"},
        None,
        {"if-match": '"0"'},
    )
    assert stale.status == 412
    mismatch = send(api, "PUT", f"{base}/flags/b", {"flag": {"key": "a"}, "reason": "r"})
    assert mismatch.status == 422
    bad_variation = send(
        api, "PUT", f"{base}/flags/c", {"flag": {"key": "c", "onVariation": "x"}, "reason": "r"}
    )
    assert bad_variation.status == 422
    missing_prerequisite = send(
        api,
        "PUT",
        f"{base}/flags/d",
        {
            "flag": {"key": "d", "prerequisites": [{"flag": "nope", "variation": "on"}]},
            "reason": "r",
        },
    )
    assert missing_prerequisite.status == 422
    assert (
        send(
            api, "PUT", f"{base}/segments/s", {"expression": {"Equal": [1, 1]}, "reason": "r"}
        ).status
        == 200
    )
    assert send(api, "PUT", f"{base}/segments/s", {"reason": "r"}).status == 422
    in_use = {
        "key": "u",
        "rules": [{"id": "r", "expression": {"Segment": "s"}, "serve": {"variation": "on"}}],
    }
    seed(store, in_use)
    conflict = send(api, "DELETE", f"{base}/segments/s", None, {"reason": "r"})
    assert (conflict.status, body_of(conflict)["code"]) == (409, "CONFLICT")
    assert send(api, "DELETE", f"{base}/flags/u", None, {"reason": "r"}).status == 204
    assert send(api, "DELETE", f"{base}/segments/s", None, {"reason": "r"}).status == 204
    assert send(api, "DELETE", f"{base}/flags/a").status == 422


def test_kill_and_promote() -> None:
    api, store, _ = make(environments=[{"name": "development"}, {"name": "production"}])
    seed(store, {"key": "a"}, "development")
    seed(store, {"key": "a"}, "production")
    killed = send(api, "POST", "/environments/development/flags/a/kill", {"reason": "r"})
    assert body_of(killed)["enabled"] is False
    assert store.load("production")["flags"]["a"].get("enabled") is None
    send(
        api,
        "POST",
        "/environments/development/flags/a/kill",
        {"reason": "r", "allEnvironments": True},
    )
    assert store.load("production")["flags"]["a"]["enabled"] is False
    assert (
        send(api, "POST", "/environments/development/flags/zz/kill", {"reason": "r"}).status == 404
    )
    bad = send(api, "POST", "/environments/development/flags/a/promote", {"to": "x", "reason": "r"})
    assert bad.status == 422


def test_audit_export_and_verify() -> None:
    api, store, _ = make()
    seed(store, {"key": "a"})
    base = "/environments/development/audit"
    csv = get(api, f"{base}/export", {"format": "csv"})
    assert csv.headers["content-type"] == "text/csv; charset=utf-8"
    assert (
        csv.body.decode().splitlines()[0]
        == "seq,at,environment,flag,segment,action,actor,source,reason,hash"
    )
    exported = get(api, f"{base}/export")
    assert (
        exported.headers["content-disposition"]
        == 'attachment; filename="benchdog-audit-development.json"'
    )
    assert get(api, f"{base}/export", {"format": "xml"}).status == 422
    assert body_of(get(api, f"{base}/verify")) == {"valid": True}


@pytest.mark.parametrize(
    ("reason", "cell"),
    [
        (
            '=HYPERLINK("https://evil.example","Open")',
            '"\'=HYPERLINK(""https://evil.example"",""Open"")"',
        ),
        ("+1", "'+1"),
        ("-1", "'-1"),
        ("@A1", "'@A1"),
        ("\t=1", "'\t=1"),
        ("\r=1", '"\'\r=1"'),
        ("50% - a=b", "50% - a=b"),
    ],
)
def test_audit_csv_escapes_a_text_that_a_spreadsheet_reads_as_a_formula(
    reason: str, cell: str
) -> None:
    entry = {"seq": 1, "actor": {"id": "u"}, "reason": reason, "hash": "h"}
    assert audit_csv([entry]).split("\r\n")[1] == f"1,,,,,,u,,{cell},h"


def test_verify_finds_an_entry_that_changed_after_the_write(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    api, store, _ = make()
    seed(store, {"key": "a"})
    seed(store, {"key": "b"})
    first, second = store.audit_log("development")
    changed = [first, {**second, "actor": {"id": "mallory"}}]
    monkeypatch.setattr(store, "audit_log", lambda environment: changed)
    assert body_of(get(api, "/environments/development/audit/verify")) == {
        "valid": False,
        "seq": 2,
        "error": "HASH_MISMATCH",
    }


def test_approvals_are_decided_by_a_second_person() -> None:
    api, store, user = make(environments=[{"name": "production", "protected": True}])
    base = "/environments/production"
    pending = body_of(send(api, "PUT", f"{base}/flags/a", {"flag": {"key": "a"}, "reason": "ship"}))
    assert get(api, f"{base}/approvals", {"state": "bad"}).status == 422
    same = send(api, "POST", f"{base}/approvals/{pending['id']}/approve", {"reason": "ok"})
    assert same.status == 403
    assert send(api, "POST", f"{base}/approvals/nope/approve", {"reason": "ok"}).status == 404
    user["id"] = "bob"
    done = body_of(send(api, "POST", f"{base}/approvals/{pending['id']}/approve", {"reason": "ok"}))
    assert done["state"] == "applied"
    assert store.load("production")["flags"] == {"a": {"key": "a"}}
    again = send(api, "POST", f"{base}/approvals/{pending['id']}/approve", {"reason": "ok"})
    assert again.status == 409
    decided = body_of(get(api, f"{base}/approvals", {"state": "decided"}))["approvals"]
    assert [a["state"] for a in decided] == ["applied"]
    user["id"] = "alice"
    second = body_of(send(api, "PUT", f"{base}/flags/b", {"flag": {"key": "b"}, "reason": "ship"}))
    user["id"] = "bob"
    rejected = body_of(
        send(api, "POST", f"{base}/approvals/{second['id']}/reject", {"reason": "no"})
    )
    assert rejected["state"] == "rejected"
    assert "b" not in store.load("production")["flags"]


def test_usage_cron_client_and_audience() -> None:
    api, store, _ = make(
        cron_secret="s3",
        groups={"staff": lambda actor: True},
        audience={
            "groups": [{"key": "staff", "description": "Staff"}],
            "actor_types": [{"type": "user"}],
        },
    )
    seed(store, {"key": "a", "gates": {"groups": ["staff", "other"]}})
    usage = body_of(get(api, "/environments/development/usage"))["flags"]["a"]
    assert usage["stale"] is False
    wrong = send(api, "POST", "/cron/schedules")
    assert wrong.status == 401
    right = send(api, "POST", "/cron/schedules", None, None, {"authorization": "Bearer s3"})
    assert body_of(right) == {"applied": {"development": []}}
    assert "flags" in body_of(get(api, "/client"))
    assert get(api, "/client", {"env": "nope"}).status == 404
    audience = body_of(get(api, "/audience", {"environment": "development"}))
    assert audience["groups"] == [
        {"key": "other", "registered": False, "flags": ["a"]},
        {"key": "staff", "description": "Staff", "registered": True, "flags": ["a"]},
    ]
    assert audience["actorTypes"] == [{"type": "user", "lookup": False}]
    assert audience["actorLookup"] is False
    assert get(api, "/audience").status == 422


def test_the_stream_and_the_errors_of_the_router() -> None:
    api, _, _ = make()
    stream = get(api, "/stream")
    assert (stream.status, stream.headers["content-type"]) == (200, "text/event-stream")
    assert next(stream.body) == b": connected\n\n"
    missing = get(api, "/nowhere")
    assert (missing.status, body_of(missing)["title"]) == (404, "No route for GET /nowhere")
    assert send(api, "POST", "/me").status == 404
    assert get(api, "").status == 404


def test_the_handler_checks_the_sign_in_and_the_role() -> None:
    signed_out = create_admin_api(
        store=MemoryStore(),
        environments=[{"name": "development"}],
        authenticate=lambda request: None,
        role_for=lambda user, environment: None,
    )
    assert get(signed_out, "/me").status == 401
    api, _, _ = make(role="viewer")
    assert get(api, "/environments/development/flags").status == 200
    forbidden = send(
        api, "PUT", "/environments/development/flags/a", {"flag": {"key": "a"}, "reason": "r"}
    )
    assert (forbidden.status, body_of(forbidden)["code"]) == (403, "FORBIDDEN")
    no_role, _, _ = make(role=None)
    assert get(no_role, "/references").status == 403


# ---- A value of role_for that is not a role of the API ----

REFERENCES = {"root": "/srv/app", "generatedAt": "2026-12-01T00:00:00.000Z", "references": {}}
PRODUCTION = [{"name": "production"}]


def api_of(role: Any) -> tuple[Any, MemoryStore]:
    api, store, _ = make(role=role, environments=PRODUCTION, references=REFERENCES)
    return api, store


def put_flag(api: Any) -> Any:
    body = json.dumps({"flag": {"key": "a"}, "reason": "r"}).encode()
    return api(Request("PUT", "/environments/production/flags/a", {}, {}, body))


not_a_role = pytest.mark.parametrize("role", ["owner", "__class__", ["admin"], "", None])


@not_a_role
def test_an_unknown_role_is_refused_as_a_role_that_is_too_low(role: Any) -> None:
    api, store = api_of(role)
    refused = put_flag(api)
    assert (refused.status, body_of(refused)["code"]) == (403, "FORBIDDEN")
    assert body_of(refused) == body_of(put_flag(api_of("viewer")[0]))
    assert store.audit_log("production") == []


@not_a_role
def test_an_unknown_role_gives_no_read(role: Any) -> None:
    api, _ = api_of(role)
    for path in ("/environments/production/flags", "/environments/production/audit"):
        assert get(api, path).status == 403
    assert get(api, "/references").status == 403
    assert get(api, "/actors", {"q": "u"}).status == 403
    assert body_of(get(api, "/me"))["roles"] == {}


def test_a_role_of_the_api_gives_its_rights() -> None:
    api, _ = api_of("editor")
    assert body_of(get(api, "/me"))["roles"] == {"production": "editor"}
    assert get(api, "/references").status == 200
    assert put_flag(api).status == 200
