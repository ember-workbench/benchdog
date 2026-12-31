import json
from typing import Any

import pytest
from benchdog_authz import Resource
from rest_framework.generics import RetrieveDestroyAPIView
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.serializers import ModelSerializer
from rest_framework.test import APIRequestFactory
from rest_framework.views import APIView
from rest_framework.viewsets import GenericViewSet

from benchdog_django.authz.drf import AuthzPermission, authz_action, principal_of, scope
from tests.authzapp.models import Row
from tests.settings import AUTHZ_FIXTURE as F


class Me(APIView):
    permission_classes = (AuthzPermission,)

    def get(self, request: Request) -> Response:
        principal = principal_of(request)
        assert principal is not None
        return Response({"id": principal["id"]})


class Invoice(APIView):
    permission_classes = (AuthzPermission,)
    authz_action = "read"

    def get_authz_resource(self, request: Request) -> Resource:
        return F.invoice(self.kwargs["id"])

    def get(self, request: Request, id: str) -> Response:
        principal = principal_of(request)
        assert principal is not None
        return Response({"id": id, "by": principal["id"]})


class Approve(Invoice):
    authz_action = "approve"

    def post(self, request: Request, id: str) -> Response:
        return self.get(request, id)


class RowSerializer(ModelSerializer[Row]):
    class Meta:
        model = Row
        fields = ("id",)


class RowView(RetrieveDestroyAPIView[Row]):
    permission_classes = (AuthzPermission,)
    authz_kind = "invoice"
    queryset = Row.objects.all()
    serializer_class = RowSerializer


def call(view: Any, method: str, user: str | None, **kwargs: str) -> tuple[int, Any]:
    headers = {"HTTP_AUTHORIZATION": f"Bearer {user}"} if user else {}
    request = getattr(APIRequestFactory(), method)("/", **headers)
    response = view.as_view()(request, **kwargs)
    assert isinstance(response, Response)
    response.render()
    return response.status_code, json.loads(response.content)


def test_401_with_no_principal() -> None:
    assert call(Me, "get", None) == (401, {"error": "unauthenticated"})
    assert call(Invoice, "get", "nobody", id="i1") == (401, {"error": "unauthenticated"})


def test_the_principal_and_the_checks() -> None:
    assert call(Me, "get", "val") == (200, {"id": "val"})
    assert call(Invoice, "get", "val", id="i3") == (200, {"id": "i3", "by": "val"})
    assert call(Invoice, "get", "olga", id="i2") == (200, {"id": "i2", "by": "olga"})
    assert call(Invoice, "get", "olga", id="i3") == (
        403,
        {"error": "forbidden", "reason": "NO_MATCH"},
    )
    assert call(Approve, "post", "amy", id="i1") == (
        403,
        {"error": "forbidden", "reason": "DENY", "policy": "rule:mfa-for-approve"},
    )
    assert call(Approve, "post", "mia", id="i1") == (200, {"id": "i1", "by": "mia"})
    assert call(Invoice, "get", "broken", id="i1") == (
        403,
        {"error": "forbidden", "reason": "ERROR"},
    )


@pytest.mark.django_db
def test_the_object_permission_checks_the_model() -> None:
    Row.objects.create(id="i2", ownerId="olga")
    Row.objects.create(id="i3", ownerId="zed")
    assert call(RowView, "get", "olga", pk="i2") == (200, {"id": "i2"})
    assert call(RowView, "get", "olga", pk="i3") == (
        403,
        {"error": "forbidden", "reason": "NO_MATCH"},
    )
    # DELETE is the action delete. No role has invoice.delete.
    assert call(RowView, "delete", "val", pk="i3") == (
        403,
        {"error": "forbidden", "reason": "NO_MATCH"},
    )


def test_the_action_of_a_request() -> None:
    factory = APIRequestFactory()

    def action(method: str, view: APIView) -> str:
        return authz_action(Request(getattr(factory, method)("/")), view)

    assert action("get", APIView()) == "read"
    assert action("post", APIView()) == "create"
    assert action("patch", APIView()) == "update"
    assert action("delete", APIView()) == "delete"
    assert action("get", Approve()) == "approve"
    viewset = GenericViewSet[Row]()
    viewset.action = "partial_update"
    assert action("patch", viewset) == "update"
    viewset.action = "archive"
    assert action("post", viewset) == "archive"


def test_scope() -> None:
    factory = APIRequestFactory()
    assert scope(Request(factory.get("/")), "read", "invoice") == "never"
    olga = Request(factory.get("/", headers={"Authorization": "Bearer olga"}))
    assert F.list(scope(olga, "read", "invoice")) == ["i2"]


def test_the_context_of_the_request_goes_to_the_check_and_to_the_scope() -> None:
    frozen = APIRequestFactory().get("/", HTTP_AUTHORIZATION="Bearer val", HTTP_X_FREEZE="1")
    response = Invoice.as_view()(frozen, id="i1")
    response.render()
    assert (response.status_code, json.loads(response.content)) == (
        403,
        {"error": "forbidden", "reason": "DENY", "policy": "rule:freeze"},
    )
    assert scope(Request(frozen), "read", "invoice") == "never"
