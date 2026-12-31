"""Django settings for the tests. Users sign in with ``Authorization: Bearer <id>``."""

from pathlib import Path
from typing import Any

from benchdog_authz import Context, Principal
from benchdog_authz.host_contract import authz_host_fixture
from django.http import HttpRequest

SECRET_KEY = "benchdog-django-tests"
USE_TZ = True
ROOT_URLCONF = "tests.urls"
INSTALLED_APPS = [
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "benchdog_django",
    "tests.authzapp",
]
MIDDLEWARE = ["benchdog_django.middleware.BenchdogMiddleware"]
DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.sqlite3",
        "NAME": ":memory:",
        # A file, so that the threads of the concurrent store case share one database.
        "TEST": {"NAME": str(Path(__file__).parent / ".test.sqlite3")},
    }
}
TEMPLATES = [{"BACKEND": "django.template.backends.django.DjangoTemplates"}]


def authenticate(request: HttpRequest) -> dict[str, Any] | None:
    user = request.headers.get("Authorization", "").removeprefix("Bearer ")
    return {"id": user} if user else None


def role_for(user: dict[str, Any], environment: str) -> str | None:
    return "admin" if user["id"] == "alice" else "viewer"


BENCHDOG = {
    "environments": [{"name": "development", "promotes_to": "production"}, {"name": "production"}],
    "environment": "production",
    "authenticate": authenticate,
    "role_for": "tests.settings.role_for",
    "groups": {"staff": lambda actor: actor["id"] == "user:alice"},
    "dashboard_dir": Path(__file__).parent / "dashboard",
}

# Authz: the fixture of the authz host contract. The username of a Django user is the id of a
# fixture user.
AUTHZ_FIXTURE = authz_host_fixture()


def authz_principal(request: HttpRequest) -> Principal | None:
    return AUTHZ_FIXTURE.principal(request.headers.get("Authorization"))


def authz_context(request: HttpRequest) -> Context:
    return AUTHZ_FIXTURE.context(request.headers.get("x-freeze"))


def authz_user_principal(user: Any) -> Principal | None:
    if not user.is_authenticated:
        return None
    return AUTHZ_FIXTURE.principal(f"Bearer {user.get_username()}")


AUTHENTICATION_BACKENDS = ["benchdog_django.authz.backend.AuthzBackend"]
BENCHDOG_AUTHZ = {
    "authz": AUTHZ_FIXTURE.authz,
    "principal": "tests.settings.authz_principal",
    "context": "tests.settings.authz_context",
    "user_principal": authz_user_principal,
}
REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": [],
    "DEFAULT_RENDERER_CLASSES": ["rest_framework.renderers.JSONRenderer"],
    "UNAUTHENTICATED_USER": None,
}
