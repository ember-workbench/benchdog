import json
from typing import Any

import pytest
from benchdog_authz import Resource
from django.http import HttpRequest, JsonResponse
from django.http.response import HttpResponseBase
from django.test import RequestFactory

from benchdog_django.authz import (
    authz_required,
    decision_of,
    principal_of,
    principal_required,
    scope,
)
from tests.settings import AUTHZ_FIXTURE as F


def invoice(request: HttpRequest, id: str) -> Resource:
    return F.invoice(id)


@principal_required
def me(request: HttpRequest) -> HttpResponseBase:
    principal = principal_of(request)
    assert principal is not None
    return JsonResponse({"id": principal["id"]})


@principal_required
def invoices(request: HttpRequest) -> HttpResponseBase:
    return JsonResponse({"ids": F.list(scope(request, "read", "invoice"))})


def show(request: HttpRequest, id: str) -> HttpResponseBase:
    principal = principal_of(request)
    assert principal is not None
    return JsonResponse({"id": id, "by": principal["id"]})


read = authz_required("read", invoice)(show)
approve = authz_required("approve", lambda request, id: F.invoice(id))(show)


def call(view: Any, user: str | None, *, freeze: bool = False, **kwargs: str) -> tuple[int, Any]:
    headers = {"Authorization": f"Bearer {user}"} if user else {}
    if freeze:
        headers["X-Freeze"] = "1"
    response = view(RequestFactory().get("/", headers=headers), **kwargs)
    return response.status_code, json.loads(response.content)


def test_401_with_no_principal() -> None:
    assert call(me, None) == (401, {"error": "unauthenticated"})
    assert call(read, None, id="i1") == (401, {"error": "unauthenticated"})
    assert call(read, "nobody", id="i1")[0] == 401
    assert call(invoices, None)[0] == 401


def test_the_principal_on_the_request() -> None:
    assert call(me, "val") == (200, {"id": "val"})


def test_a_role_and_a_rule_allow() -> None:
    assert call(read, "val", id="i3") == (200, {"id": "i3", "by": "val"})
    assert call(read, "olga", id="i2") == (200, {"id": "i2", "by": "olga"})


def test_403_with_the_reason_and_the_rule() -> None:
    assert call(read, "olga", id="i3") == (403, {"error": "forbidden", "reason": "NO_MATCH"})
    assert call(approve, "amy", id="i1") == (
        403,
        {"error": "forbidden", "reason": "DENY", "policy": "rule:mfa-for-approve"},
    )
    assert call(approve, "mia", id="i1") == (200, {"id": "i1", "by": "mia"})


def test_a_failed_check_denies() -> None:
    assert call(read, "broken", id="i1") == (403, {"error": "forbidden", "reason": "ERROR"})


def test_scope_lists_what_the_principal_can_see() -> None:
    assert call(invoices, "val") == (200, {"ids": ["i1", "i2", "i3"]})
    assert call(invoices, "olga") == (200, {"ids": ["i2"]})


def test_the_context_of_the_request_goes_to_the_check_and_to_the_scope() -> None:
    assert call(read, "val", freeze=True, id="i1") == (
        403,
        {"error": "forbidden", "reason": "DENY", "policy": "rule:freeze"},
    )
    assert call(invoices, "val", freeze=True) == (200, {"ids": []})


def test_the_decision_on_the_request() -> None:
    request = RequestFactory().get("/", HTTP_AUTHORIZATION="Bearer val")
    seen: list[Any] = []

    def view(request: HttpRequest, id: str) -> HttpResponseBase:
        seen.append(decision_of(request))
        return JsonResponse({})

    authz_required("read", invoice)(view)(request, id="i3")
    assert seen == [{"allow": True, "reason": "ALLOW", "policy": "role:viewer"}]


def test_scope_with_no_principal_is_never() -> None:
    assert scope(RequestFactory().get("/"), "read", "invoice") == "never"


def test_the_setting_must_have_an_authz(settings: Any) -> None:
    settings.BENCHDOG_AUTHZ = {"principal": "tests.settings.authz_principal"}
    with pytest.raises(ValueError, match="BENCHDOG_AUTHZ"):
        call(read, "val", id="i1")
