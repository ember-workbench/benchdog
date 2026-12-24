"""The Django project of the runtime tests.

The runtime tests need a PostgreSQL database: BENCHDOG_TEST_POSTGRES_URL. They run the files
that the compiler wrote (spec/vectors/migrate/compile), so they test the compiler output too.

The engine tests also use SQLite, which needs no server, and MySQL: BENCHDOG_TEST_MYSQL_URL.
MySQL needs the `mysqlclient` package or PyMySQL. PyMySQL is in the dev group.
"""

import atexit
import importlib.util
import os
import shutil
import sys
import tempfile
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlsplit

import django
from django.conf import settings

TESTS = Path(__file__).resolve().parent
PROJECT = TESTS / "project"
GOLDEN = TESTS.parents[2] / "spec" / "vectors" / "migrate" / "compile"
# The files that `benchdog migrate compile` wrote for the engines that have no Django golden.
FIXTURES = TESTS / "fixtures" / "compile"
URL = os.environ.get("BENCHDOG_TEST_POSTGRES_URL", "")
MYSQL_URL = os.environ.get("BENCHDOG_TEST_MYSQL_URL", "")
# The tables are in a schema of their own. The tests do not change the other tables.
SCHEMA = "benchdog_migrate_pyspec"
MIGRATIONS = "benchdog_golden_migrations"

# The migrations of each app: the ones of the test project, then the ones of the compiler.
SOURCES = {
    "shop": [
        PROJECT / "shop" / "migrations",
        GOLDEN / "django_split_customer_name" / "expected" / "shop" / "migrations",
    ],
    "accounts": [
        PROJECT / "apps" / "accounts" / "migrations",
        GOLDEN / "django_normalize_email" / "expected" / "apps" / "accounts" / "migrations",
    ],
}

# The plans with sync triggers, one for each engine. Each one has a migration package of its
# own for the app `accounts`: a test selects it with `migration_modules`.
TRIGGER_PLANS = {
    "postgres": GOLDEN / "django_trigger_normalize_email",
    "sqlite": FIXTURES / "django_sqlite_normalize_email",
    "mysql": FIXTURES / "django_mysql_normalize_email",
}
for _plan in TRIGGER_PLANS.values():
    SOURCES[f"accounts_{_plan.name}"] = [
        PROJECT / "apps" / "accounts" / "migrations",
        _plan / "expected" / "apps" / "accounts" / "migrations",
    ]
APPS = ("shop", "accounts")


def migration_modules(plan: str | None = None) -> dict[str, str]:
    """The MIGRATION_MODULES setting. With a plan, `accounts` has the migrations of the plan."""
    modules = {app: f"{MIGRATIONS}.{app}" for app in APPS}
    if plan:
        modules["accounts"] = f"{MIGRATIONS}.accounts_{plan}"
    return modules


def golden_migrations() -> Path:
    """Makes a package with the migration files, out of the repository. It gives its parent."""
    root = Path(tempfile.mkdtemp(prefix="benchdog-migrate-"))
    atexit.register(shutil.rmtree, root, ignore_errors=True)
    package = root / MIGRATIONS
    package.mkdir()
    (package / "__init__.py").write_text("")
    for app, directories in SOURCES.items():
        (package / app).mkdir()
        for directory in directories:
            for path in sorted(directory.glob("*.py")):
                shutil.copyfile(path, package / app / path.name)
    return root


def server(engine: str, address: str) -> dict[str, Any]:
    url = urlsplit(address)
    return {
        "ENGINE": engine,
        "NAME": unquote(url.path.lstrip("/")),
        "USER": unquote(url.username or ""),
        "PASSWORD": unquote(url.password or ""),
        "HOST": url.hostname or "",
        "PORT": str(url.port or ""),
    }


def databases(root: Path) -> dict[str, Any]:
    """The default database is PostgreSQL. The engine tests select `sqlite` and `mysql`."""
    found: dict[str, Any] = {
        "default": {"ENGINE": "django.db.backends.dummy"},
        "sqlite": {"ENGINE": "django.db.backends.sqlite3", "NAME": str(root / "engines.sqlite3")},
    }
    if URL:
        options = {"OPTIONS": {"options": f"-c search_path={SCHEMA}"}}
        found["default"] = {**server("django.db.backends.postgresql", URL), **options}
    if MYSQL_URL:
        if importlib.util.find_spec("MySQLdb") is None:
            import pymysql

            pymysql.install_as_MySQLdb()
        found["mysql"] = server("django.db.backends.mysql", MYSQL_URL)
    return found


ROOT = golden_migrations()
sys.path[:0] = [str(PROJECT), str(ROOT)]

settings.configure(
    BASE_DIR=PROJECT,
    INSTALLED_APPS=["shop", "apps.accounts", "benchdog_migrate.django"],
    DATABASES=databases(ROOT),
    DEFAULT_AUTO_FIELD="django.db.models.BigAutoField",
    MIGRATION_MODULES=migration_modules(),
    ROOT_URLCONF="urls",
    ALLOWED_HOSTS=["testserver"],
    USE_TZ=True,
    TIME_ZONE="UTC",
    BENCHDOG_MIGRATE={"HEARTBEAT": False},
)
django.setup()
