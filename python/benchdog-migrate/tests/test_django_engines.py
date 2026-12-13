"""The same plan on each engine, with the sync triggers of the compiler.

PostgreSQL and MySQL have the trigger mode: the triggers do the dual write. SQLite has the app
mode with the trigger net: the app does the dual write, and the triggers get each other write.
"""

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from apps.accounts.models import User
from conftest import MYSQL_URL, TRIGGER_PLANS, URL, migration_modules
from django.db import connections
from django.test import override_settings
from test_django_runtime import ANA, migrate, no_sleep, reset_schema, without_field

from benchdog_migrate.django import (
    Control,
    Manifest,
    Runtime,
    backfill_runner,
    configure,
    control,
    reset_runtime,
    verifier,
)

# The database of each engine: the alias of the Django database, or None when there is none.
ALIASES = {
    "postgres": "default" if URL else None,
    "sqlite": "sqlite",
    "mysql": "mysql" if MYSQL_URL else None,
}
ENGINES = [
    pytest.param(
        engine,
        marks=pytest.mark.skipif(ALIASES[engine] is None, reason=f"No database for {engine}"),
    )
    for engine in TRIGGER_PLANS
]


def reset_database(engine: str) -> None:
    """Removes each table of the database of an engine."""
    alias = ALIASES[engine]
    connection = connections[alias]
    if engine == "postgres":
        reset_schema()
    elif engine == "sqlite":
        connection.close()
        Path(connection.settings_dict["NAME"]).unlink(missing_ok=True)
    else:
        with connection.cursor() as cursor:
            cursor.execute("SET FOREIGN_KEY_CHECKS = 0")
            for table in connection.introspection.table_names(cursor):
                cursor.execute(f"DROP TABLE {connection.ops.quote_name(table)}")
            cursor.execute("SET FOREIGN_KEY_CHECKS = 1")


class Engine:
    """One engine with its plan: the database, the runtime and the control."""

    def __init__(self, name: str, offset: dict[str, int]) -> None:
        self.name = name
        self.offset = offset
        self.alias = str(ALIASES[name])
        self.id = TRIGGER_PLANS[name].name
        path = TRIGGER_PLANS[name] / "expected" / "benchdog" / "migrate" / f"{self.id}.lock.json"
        self.manifest = Manifest.load(path)
        self.manifest.data["policy"]["shadowReads"] = False
        reset_runtime()
        self.runtime: Runtime = configure(
            cache_ttl=0,
            clock=lambda: datetime.now(UTC) + timedelta(seconds=offset["seconds"]),
            build="b1",
            database=self.alias,
        )
        self.runtime.register(self.manifest)
        self.runtime.install_models()

    @property
    def steps(self) -> Control:
        return control(self.id)

    def migrate(self, *target: str) -> None:
        migrate(*target, database=self.alias)

    def sql(self, statement: str) -> None:
        """A write that does not go through the app."""
        self.runtime.db.script(statement)

    def row(self, key: int) -> tuple[Any, Any]:
        rows = self.runtime.db.select(
            "SELECT email, email_normalized FROM accounts_user WHERE id = %s", [key]
        )
        return rows[0]["email"], rows[0]["email_normalized"]

    def first(self) -> int:
        return int(self.runtime.db.value("SELECT min(id) FROM accounts_user"))

    def advance(self, count: int = 1) -> dict[str, Any]:
        result: dict[str, Any] = {}
        for _ in range(count):
            result = self.steps.advance(ANA)
        return result

    def run_backfill(self) -> str:
        return backfill_runner(self.id, sleeper=no_sleep).run()


@pytest.fixture(params=ENGINES)
def engine(request: pytest.FixtureRequest) -> Iterator[Engine]:
    name: str = request.param
    offset = {"seconds": 0}
    plan = TRIGGER_PLANS[name].name
    with override_settings(MIGRATION_MODULES=migration_modules(plan)):
        reset_database(name)
        engine = Engine(name, offset)
        engine.migrate("accounts", "0003_user_locale")
        engine.migrate("benchdog_migrate")
        engine.sql("INSERT INTO accounts_user (email, locale) VALUES (' Old@Example.com ', 'en')")
        engine.steps.register(ANA)
        engine.migrate("accounts", f"0004_benchdog_{plan}_expand")
        engine.runtime.heartbeat()
        try:
            yield engine
        finally:
            reset_runtime()
            if name != "postgres":
                connections[engine.alias].close()


def test_the_manifest_has_the_triggers_and_the_sync_mode(engine: Engine) -> None:
    triggers = engine.manifest.triggers
    assert triggers is not None and triggers["create"] and triggers["drop"]
    assert engine.manifest.trigger_sync is (engine.name != "sqlite")
    assert engine.runtime.db.vendor == {"postgres": "postgresql"}.get(engine.name, engine.name)


def test_it_keeps_the_two_sides_equal_for_a_write_that_does_not_go_through_the_app(
    engine: Engine,
) -> None:
    engine.sql(
        "INSERT INTO accounts_user (id, email, locale) VALUES (102, ' New@Example.com', 'en')"
    )
    assert engine.row(102) == (" New@Example.com", "new@example.com")
    engine.sql("UPDATE accounts_user SET email = 'Next@Example.com' WHERE id = 102")
    assert engine.row(102) == ("Next@Example.com", "next@example.com")
    # A write to the new side only: the old side follows it.
    engine.sql("UPDATE accounts_user SET email_normalized = 'only@new.side' WHERE id = 102")
    assert engine.row(102) == ("only@new.side", "only@new.side")
    if engine.name != "sqlite":
        # The old column of the model is NOT NULL. A trigger of SQLite runs after that check.
        engine.sql(
            "INSERT INTO accounts_user (id, email_normalized, locale) "
            "VALUES (103, 'new@code.io', 'en')"
        )
        assert engine.row(103) == ("new@code.io", "new@code.io")
    # A write to both sides stays as it is.
    engine.sql(
        "UPDATE accounts_user SET email = 'A@b.c', email_normalized = 'x@y.z' WHERE id = 102"
    )
    assert engine.row(102) == ("A@b.c", "x@y.z")


def test_it_does_not_change_the_old_side_when_the_backfill_sets_the_new_side(
    engine: Engine,
) -> None:
    engine.advance(3)
    assert engine.run_backfill() == "done"
    assert engine.row(engine.first()) == (" Old@Example.com ", "old@example.com")
    engine.advance()
    checks = verifier(engine.id).run()
    assert [check["mismatches"] for check in checks] == [0, 0, 0]
    assert engine.advance()["phase"] == "reads_ramping"


def test_it_writes_through_the_model_in_each_phase(engine: Engine) -> None:
    users = User.objects.using(engine.alias)
    before = users.create(email=" Ada@example.com")
    before.refresh_from_db()
    # The triggers do not read the phase: they sync a write before the dual-write phase too.
    assert before.email_normalized == "ada@example.com"
    engine.advance(2)
    eve = users.create(email=" EVE@example.com")
    eve.refresh_from_db()
    assert eve.email_normalized == "eve@example.com"
    eve.email = "Eva@example.com"
    eve.save()
    eve.refresh_from_db()
    assert eve.email_normalized == "eva@example.com"
    users.filter(id=eve.id).update(email="Evi@example.com")
    eve.refresh_from_db()
    assert eve.email_normalized == "evi@example.com"


def test_the_app_does_no_dual_write_when_the_triggers_do_it(engine: Engine) -> None:
    from benchdog_migrate.django import hooks, mode_of

    engine.advance(2)
    assert mode_of(engine.id)["write"] == "both"
    directions = [sync.direction() for sync in hooks.syncs(User)]
    assert directions == ([None] if engine.manifest.trigger_sync else ["forward"])
    # The process is a ready writer in the two modes.
    assert engine.steps.facts()["writers"] == {"registered": 1, "ready": 1}


def test_it_removes_the_triggers_on_a_rollback(engine: Engine) -> None:
    engine.steps.rollback(ANA)
    engine.sql("INSERT INTO accounts_user (id, email, locale) VALUES (109, 'No@Sync.io', 'en')")
    assert engine.row(109) == ("No@Sync.io", None)


def test_it_removes_the_triggers_and_the_old_column_in_the_contract_migration(
    engine: Engine,
) -> None:
    key = engine.first()
    engine.advance(3)
    engine.run_backfill()
    engine.advance()
    verifier(engine.id).run()
    engine.advance()
    engine.steps.ramp(100, ANA)
    engine.steps.advance(ANA, approval="ben")
    # A row that no write changed after the cut over is not a mismatch of the reverse diff.
    assert verifier(engine.id).run("reverse")[-1]["mismatches"] == 0
    # After the cut over, a write to the new side with a wrong old side is a mismatch.
    engine.sql(
        "UPDATE accounts_user SET email = 'wrong@old.side', email_normalized = 'right@new.side' "
        f"WHERE id = {key}"
    )
    check = verifier(engine.id).run("reverse")[-1]
    assert (check["mismatches"], check["sampleKeys"]) == (1, [key])
    engine.sql(
        "UPDATE accounts_user SET email = ' Old@Example.com ', "
        f"email_normalized = 'old@example.com' WHERE id = {key}"
    )
    verifier(engine.id).run("reverse")
    moved = engine.steps.auto_advance()
    assert moved is not None and moved["phase"] == "soaking"
    engine.offset["seconds"] = 25 * 3600
    verifier(engine.id).run("reverse")
    with without_field(User, "email"):
        engine.steps.advance(ANA, approval="ben", attest={"referenceCount": 0})
        engine.migrate("accounts", f"0005_benchdog_{engine.id}_contract")
    row = engine.runtime.ledger.find(engine.id)
    assert row is not None and row["phase"] == "contracted"
    assert "email" not in engine.runtime.db.columns("accounts_user")
    engine.sql(
        "INSERT INTO accounts_user (id, email_normalized, locale) "
        "VALUES (107, 'after@contract.io', 'en')"
    )
    value = engine.runtime.db.value("SELECT email_normalized FROM accounts_user WHERE id = 107")
    assert value == "after@contract.io"
