"""The routes of the authz host contract (``authzHostContract`` in ``packages/authz-tests``).

The plain Django views use the decorators of ``benchdog_django.authz``. The Django REST
framework views use ``AuthzPermission``. Both use the fixture of
``benchdog_authz.host_contract``.
"""

from benchdog_authz import Context, Principal, Resource
from benchdog_authz.host_contract import authz_host_fixture
from django.http import HttpRequest, JsonResponse
from django.http.response import HttpResponseBase
from django.urls import path
from django.views.decorators.http import require_GET, require_POST
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from benchdog_django.authz import authz_required, principal_of, principal_required, scope
from benchdog_django.authz import drf

FIXTURE = authz_host_fixture()
AUTHZ = FIXTURE.authz


def principal(request: HttpRequest) -> Principal | None:
    return FIXTURE.principal(request.headers.get("Authorization"))


def context(request: HttpRequest) -> Context:
    return FIXTURE.context(request.headers.get("x-freeze"))


def _id(principal: Principal | None) -> str:
    if principal is None:
        raise ValueError("The view has no principal.")
    return principal["id"]


def invoice(request: HttpRequest, id: str) -> Resource:
    return FIXTURE.invoice(id)


@principal_required
def me(request: HttpRequest) -> HttpResponseBase:
    return JsonResponse({"id": _id(principal_of(request))})


@principal_required
def invoices(request: HttpRequest) -> HttpResponseBase:
    return JsonResponse({"ids": FIXTURE.list(scope(request, "read", "invoice"))})


def show(request: HttpRequest, id: str) -> HttpResponseBase:
    return JsonResponse({"id": id, "by": _id(principal_of(request))})


class Me(APIView):
    permission_classes = (drf.AuthzPermission,)

    def get(self, request: Request) -> Response:
        return Response({"id": _id(drf.principal_of(request))})


class Invoices(APIView):
    permission_classes = (drf.AuthzPermission,)

    def get(self, request: Request) -> Response:
        return Response({"ids": FIXTURE.list(drf.scope(request, "read", "invoice"))})


class Invoice(APIView):
    permission_classes = (drf.AuthzPermission,)
    authz_action = "read"

    def get_authz_resource(self, request: Request) -> Resource:
        return FIXTURE.invoice(self.kwargs["id"])

    def get(self, request: Request, id: str) -> Response:
        return Response({"id": id, "by": _id(drf.principal_of(request))})


class Approve(Invoice):
    authz_action = "approve"

    def post(self, request: Request, id: str) -> Response:
        return Response({"id": id, "by": _id(drf.principal_of(request))})


urlpatterns = [
    path("me", require_GET(me)),
    path("invoices", require_GET(invoices)),
    path("invoices/<str:id>", require_GET(authz_required("read", invoice)(show))),
    path("invoices/<str:id>/approve", require_POST(authz_required("approve", invoice)(show))),
    path("drf/me", Me.as_view()),
    path("drf/invoices", Invoices.as_view()),
    path("drf/invoices/<str:id>", Invoice.as_view()),
    path("drf/invoices/<str:id>/approve", Approve.as_view()),
]
