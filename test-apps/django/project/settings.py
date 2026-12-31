"""A small Django project with the Benchdog app and the contract fixture."""

import os
from pathlib import Path

from project.fixture import FIXTURE

ROOT = Path(__file__).resolve().parents[3]

SECRET_KEY = "benchdog-test-app"
DEBUG = False
ALLOWED_HOSTS = ["127.0.0.1", "localhost"]
ROOT_URLCONF = "project.urls"
USE_TZ = True

INSTALLED_APPS = ["benchdog_django"]
MIDDLEWARE = ["benchdog_django.middleware.BenchdogMiddleware"]

DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.sqlite3",
        "NAME": os.environ.get("BENCHDOG_TEST_DB", Path(__file__).parent.parent / "db.sqlite3"),
    }
}

BENCHDOG = {
    "environments": [
        {"name": e["name"], "protected": e["protected"], "promotes_to": e["promotesTo"]}
        for e in FIXTURE["environments"]
    ],
    "authenticate": "project.fixture.authenticate",
    "role_for": "project.fixture.role_for",
    "actor_for": "project.fixture.actor_for",
    "cron_secret": FIXTURE["cronSecret"],
    "references": FIXTURE["references"],
    "groups": "project.fixture.GROUPS",
    "audience": "project.fixture.AUDIENCE",
    "dashboard_dir": ROOT / "packages" / "dashboard" / "dist",
}

# The server logs each 4xx response as a warning. The contract makes many of them.
LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "loggers": {"django.server": {"level": "ERROR"}},
}

# Authz (A11): the fixture of the authz host contract, in project/authz.py.
BENCHDOG_AUTHZ = {
    "authz": "project.authz.AUTHZ",
    "principal": "project.authz.principal",
    "context": "project.authz.context",
}
REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": [],
    "DEFAULT_RENDERER_CLASSES": ["rest_framework.renderers.JSONRenderer"],
    "UNAUTHENTICATED_USER": None,
}
