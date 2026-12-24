"""The Django package: the files of the compiler and the parts that need no database."""

import subprocess
import sys
from io import StringIO
from pathlib import Path

import pytest
from conftest import GOLDEN, PROJECT
from django.apps import apps
from django.core.management import call_command
from django.test import override_settings

from benchdog_migrate.django import hooks, reset_runtime, runtime
from benchdog_migrate.django.deploy import post_deploy_source

PACKAGE = Path(__file__).resolve().parents[1] / "src" / "benchdog_migrate" / "django"
INIT = GOLDEN / "init" / "django" / "benchdog_migrate" / "django"


@pytest.mark.parametrize("name", ["models.py", "migrations/0001_initial.py"])
def test_the_ledger_files_are_the_files_of_the_compiler(name: str) -> None:
    assert (PACKAGE / name).read_bytes() == (INIT / name).read_bytes()


def test_the_ledger_models_need_no_new_migration() -> None:
    out = StringIO()
    call_command("makemigrations", "benchdog_migrate", "--check", "--dry-run", stdout=out)


def run(code: str) -> None:
    subprocess.run([sys.executable, "-c", code], check=True)


def test_the_core_does_not_import_django() -> None:
    run(
        "import sys, benchdog_migrate\n"
        "assert not any(name.split('.')[0] in ('django', 'celery') for name in sys.modules)"
    )


def test_the_django_package_loads_before_the_apps() -> None:
    # A contract migration imports `contracted` and `guard` when Django reads the migrations.
    run("from benchdog_migrate.django import contracted, guard")


def test_a_post_deploy_migration_has_a_mark_in_its_file() -> None:
    contract = "# Benchdog Migrate: a_plan, contract (post-deploy). Benchdog wrote this file.\n"
    expand = "# Benchdog Migrate: a_plan, expand (pre-deploy). Benchdog wrote this file.\n"
    code = "from django.db import migrations\n\n\nclass Migration(migrations.Migration):\n"
    assert post_deploy_source(contract + code)
    assert not post_deploy_source(expand + code)
    assert not post_deploy_source(code)
    assert post_deploy_source(code + "    # benchdog:phase post\n    operations = []\n")
    # The words count only in the header comment.
    assert not post_deploy_source(code + '    note = "(post-deploy)"\n')


def test_the_app_reads_its_settings_and_adds_the_hooks_of_each_manifest() -> None:
    plans = GOLDEN / "django_split_customer_name" / "expected" / "benchdog" / "migrate"
    options = {
        "MANIFEST_DIR": plans,
        "SERVICE": "shop-web",
        "BUILD": "b7",
        "CACHE_TTL": 1,
        "WRITER_TTL": 30,
        "HEARTBEAT": False,
    }
    config = apps.get_app_config("benchdog_migrate")
    try:
        reset_runtime()
        with override_settings(BENCHDOG_MIGRATE=options):
            config.ready()
        current = runtime()
        settings = current.config
        assert (settings.service, settings.build) == ("shop-web", "b7")
        assert (settings.cache_ttl, settings.writer_ttl) == (1, 30)
        manifest = current.manifest("django_split_customer_name")
        assert hooks.model_of(manifest) is apps.get_model("shop", "Customer")
        assert hooks.installed(manifest)
        assert current._heartbeat is None

        # With no settings, the manifests are in BASE_DIR/benchdog/migrate.
        reset_runtime()
        with override_settings(BENCHDOG_MIGRATE={"HEARTBEAT": False}):
            config.ready()
        assert runtime().config.manifest_dir == PROJECT / "benchdog" / "migrate"
        assert runtime().manifests == {}
        assert not hooks.installed(manifest)
    finally:
        reset_runtime()


def test_the_app_reads_the_environment_and_the_callables_of_its_settings(tmp_path: Path) -> None:
    def signals(manifest: object) -> None:
        return None

    options = {
        "MANIFEST_DIR": tmp_path,
        "ENVIRONMENT": "staging",
        "ROLE_FOR": "shop.transforms.split_name",
        "SIGNALS": signals,
        "HEARTBEAT": False,
    }
    config = apps.get_app_config("benchdog_migrate")
    try:
        reset_runtime()
        with override_settings(BENCHDOG_MIGRATE=options, SETTINGS_MODULE="shop_site.settings"):
            config.ready()
        settings = runtime().config
        assert settings.environment == "staging"
        assert settings.manifest_dir == tmp_path
        assert settings.signals is signals
        assert getattr(settings.role_for, "__name__", None) == "split_name"
        # With no SERVICE, the service is the first part of the settings module.
        assert settings.service == "shop_site"
        assert settings.enqueue is None
    finally:
        reset_runtime()


@pytest.mark.parametrize(
    ("source", "post"),
    [
        ('"""A post-deploy note (post-deploy)."""\nx = 1\n', True),
        ('"""\nThe migration.\nbenchdog:phase post\n"""\nx = 1\n', True),
        ('"""\nThe migration.\n(post-deploy)\n"""\nx = 1\n', True),
        ('"""\nThe migration.\n"""\n# (post-deploy)\n', False),
        ('"""The migration."""\n# (post-deploy)\n', False),
        ("\n# A note.\n\n# (post-deploy)\nx = 1\n", True),
        ("# A note.\nx = 1\n# (post-deploy)\n", False),
        ('"""\nThe migration.\n', False),
        ("", False),
    ],
)
def test_the_header_of_a_migration_is_the_comments_or_the_docstring_at_the_start(
    source: str, post: bool
) -> None:
    assert post_deploy_source(source) is post
