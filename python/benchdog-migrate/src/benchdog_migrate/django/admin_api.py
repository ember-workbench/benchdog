"""The admin API of Benchdog Migrate, as a Django view. The dashboard uses it.

Include `benchdog_migrate.django.urls` at `benchdog/api/migrate/`. The settings of the runtime
give the sign-in and the roles: `authenticate`, `role_for`, `environment` and `enqueue`
(see `Config`).

A viewer reads. An editor operates. An approver approves the request of a different person,
for the cut over and the cleanup.
"""

from typing import TYPE_CHECKING, Any

from django.http import HttpResponse
from django.views.decorators.csrf import csrf_exempt

from ..runtime import admin
from ..runtime.admin import ACTIONS, ATTEST, RANK, SAFE_METHODS, Problem

if TYPE_CHECKING:
    from .runtime import Runtime

__all__ = ["ACTIONS", "ATTEST", "RANK", "SAFE_METHODS", "AdminApi", "Problem", "api"]


def _current() -> "Runtime":
    from . import runtime

    return runtime()


class AdminApi(admin.AdminApi):
    """The admin API of one runtime. `call` gives the answer to one request."""

    def __init__(self, runtime: "Runtime | None" = None) -> None:
        super().__init__(runtime or _current)

    def call(self, request: Any, path: str) -> HttpResponse:
        given = {
            "method": request.method,
            "path": path,
            "headers": request.headers,
            "body": request.body,
        }
        answer = self.handle(given, native=request)
        return HttpResponse(
            answer["body"], status=answer["status"], content_type=answer["headers"]["Content-Type"]
        )


def _view(request: Any, path: str = "") -> HttpResponse:
    return AdminApi().call(request, path)


# The view of `benchdog_migrate.django.urls`. The sign-in has the CSRF rule of its own.
api = csrf_exempt(_view)
