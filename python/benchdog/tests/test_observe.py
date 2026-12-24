import json
import sys
from datetime import datetime
from pathlib import Path
from typing import Any

import pytest

from benchdog import MemoryStore, client_payload, observe
from benchdog.admin_api import Request, create_admin_api

SPEC = Path(__file__).resolve().parents[3] / "spec"


def vectors(name: str) -> Any:
    return json.loads((SPEC / "vectors" / "observe" / name).read_text())


def cases(name: str) -> list[Any]:
    return [pytest.param(c, id=c["name"]) for c in vectors(name)["cases"]]


def test_observe_version() -> None:
    assert (SPEC / "OBSERVE_VERSION").read_text().strip() == observe.OBSERVE_VERSION


@pytest.mark.parametrize("case", cases("events.json"))
def test_validate_event(case: dict[str, Any]) -> None:
    schema = vectors("events.json")["schema"]
    result = observe.validate_event(schema, case["event"], case["properties"])
    assert result == case["expect"]


@pytest.mark.parametrize("case", cases("exposure.json"))
def test_should_expose(case: dict[str, Any]) -> None:
    seen: set[str] = set()
    assert [observe.should_expose(seen, e) for e in case["evaluations"]] == case["expose"]


@pytest.mark.parametrize("case", cases("consent.json"))
def test_consent_decision(case: dict[str, Any]) -> None:
    assert observe.consent_decision(case["state"], case["kind"]) == case["expect"]


@pytest.mark.parametrize("case", cases("redact.json"))
def test_redact(case: dict[str, Any]) -> None:
    if "output" in case:
        assert observe.redact(case["input"], case["rules"]) == case["output"]
    else:
        with pytest.raises(ValueError):
            observe.redact(case["input"], case["rules"])


@pytest.mark.parametrize("case", cases("replay.json"))
def test_replay_masked(case: dict[str, Any]) -> None:
    unmask = vectors("replay.json")["unmask"]
    assert observe.replay_masked(unmask, case["path"]) is case["masked"]


@pytest.mark.parametrize("case", cases("fingerprint.json"))
def test_fingerprint(case: dict[str, Any]) -> None:
    assert observe.fingerprint_text(case["error"]) == case["text"]
    assert observe.fingerprint(case["error"]) == case["fingerprint"]


@pytest.mark.parametrize("case", cases("payload.json"))
def test_client_payload(case: dict[str, Any]) -> None:
    doc = vectors("payload.json")
    now = datetime.fromisoformat(doc["now"].replace("Z", "+00:00")).timestamp()
    payload = client_payload(
        doc["flagSet"], case["context"], clock=lambda: now, rules=case.get("rules")
    )
    assert payload == case["expect"]


@pytest.mark.parametrize("rules", [{"salt": "s3cret", "unmask": ["[data-test-price]"]}, None])
def test_admin_api_serves_the_rules(rules: dict[str, Any] | None) -> None:
    handler = create_admin_api(
        store=MemoryStore(),
        environments=[{"name": "production"}],
        authenticate=lambda request: {"id": "alice"},
        role_for=lambda user, environment: "admin",
        observe_rules=rules,
    )
    response = handler(Request("GET", "/client", {}, {}, b""))
    assert isinstance(response.body, bytes)
    assert json.loads(response.body).get("rules") == rules


@pytest.mark.parametrize("case", cases("track.json"))
def test_event_record(case: dict[str, Any]) -> None:
    assert observe.event_record(case["event"]) == case["expect"]


@pytest.mark.parametrize(
    "case", [pytest.param(c, id=c["name"]) for c in vectors("consent-mode.json")["initial"]]
)
def test_initial_consent(case: dict[str, Any]) -> None:
    assert observe.initial_consent(case["mode"], case["gpc"]) == case["expect"]


@pytest.mark.parametrize("case", cases("consent-mode.json"))
def test_consent_mode(case: dict[str, Any]) -> None:
    assert observe.consent_mode(case["state"]) == case["expect"]


CODE_FUNCTIONS: dict[str, Any] = {
    "codeOrigin": observe.code_origin,
    "inApp": observe.in_app,
    "frameList": observe.frame_list,
    "contextWindow": observe.context_window,
    "sourcePath": observe.source_path,
    "mapPath": observe.map_path,
    "hostLink": observe.host_link,
    "httpsRemote": observe.https_remote,
    "releaseCode": observe.release_code,
}


@pytest.mark.parametrize("case", cases("code.json"))
def test_code_links(case: dict[str, Any]) -> None:
    assert CODE_FUNCTIONS[case["fn"]](*case["args"]) == case["expect"]


def test_release_code_falls_back_when_the_repository_url_is_not_https() -> None:
    env = {
        "BENCHDOG_REPOSITORY_URL": "ftp://example.com/a/b",
        "GITHUB_REPOSITORY": "o/r",
        "GITHUB_SHA": "ABCDEF1",
    }
    assert observe.release_code(env) == {
        "repositoryUrl": "https://github.com/o/r",
        "commit": "abcdef1",
    }
    assert observe.release_code({"CI_PROJECT_URL": "https://gitlab.com/o/r"}) == {
        "repositoryUrl": "https://gitlab.com/o/r"
    }
    assert observe.release_code({"GITHUB_SHA": "zz"}) == {}


@pytest.mark.parametrize("key", [2.5, None, True, 1])
@pytest.mark.parametrize("rules", [{"redact": [{"action": "mask", "pattern": "x"}]}, {}])
def test_redact_raises_for_a_key_that_is_not_a_string_when_no_key_rule_is_there(
    key: Any, rules: dict[str, Any]
) -> None:
    with pytest.raises(TypeError, match="expected string or bytes-like object"):
        observe.redact({key: "x"}, rules)


def _stack_depth() -> int:
    frame: Any = sys._getframe()
    depth = 0
    while frame is not None:
        depth += 1
        frame = frame.f_back
    return depth


def test_validate_event_costs_one_stack_frame_for_each_level_of_objects() -> None:
    levels = 300
    schema: dict[str, Any] = {"type": "string"}
    properties: Any = "x"
    for _ in range(levels):
        schema = {"type": "object", "properties": {"a": schema}}
        properties = {"a": properties}
    file = {"events": {"deep": schema}}
    limit = sys.getrecursionlimit()
    sys.setrecursionlimit(_stack_depth() + levels + 30)
    try:
        assert observe.validate_event(file, "deep", properties) == {"valid": True}
        assert observe.validate_event(file, "deep", {"a": 1}) == {
            "valid": False,
            "errors": [{"path": "/a", "code": "TYPE"}],
        }
    finally:
        sys.setrecursionlimit(limit)
