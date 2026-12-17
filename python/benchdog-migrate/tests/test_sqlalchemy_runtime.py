"""The SQLAlchemy runtime, with real Alembic and the files of the compiler.

SQLite needs no server. PostgreSQL needs BENCHDOG_TEST_POSTGRES_URL, and MySQL needs
BENCHDOG_TEST_MYSQL_URL. SQLite has the app mode with the trigger net. PostgreSQL and MySQL
have the trigger mode.
"""

import itertools
import json
import shutil
import subprocess
import sys
import time
import types
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from io import StringIO
from pathlib import Path
from typing import Any

import pytest
import sqlalchemy as sa
from alembic import command
from alembic.config import Config as AlembicConfig
from conftest import FIXTURES, GOLDEN, MYSQL_URL, TESTS, URL
from sqlalchemy.engine import Engine
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column

from benchdog_migrate import PHASES, next_batch
from benchdog_migrate.runtime import backfill as backfill_module
from benchdog_migrate.runtime.deploy import post_deploy_source
from benchdog_migrate.sqlalchemy import (
    AUTOMATION,
    Control,
    Manifest,
    MigrateError,
    Refused,
    Runtime,
    backfill_runner,
    configure,
    control,
    dual_write,
    engine_url,
    install,
    mode_of,
    read,
    ready,
    reset_runtime,
    tick,
    verifier,
)
from benchdog_migrate.sqlalchemy import hooks as sqla_hooks
from benchdog_migrate.sqlalchemy.cli import main
from benchdog_migrate.sqlalchemy.deploy import pre_deploy

ANA = {"kind": "person", "id": "ana"}
PROJECT = TESTS / "alembic_project"
# The tables are in a schema of their own. The tests do not change the other tables.
SCHEMA = "benchdog_migrate_sqlaspec"
BASE = "a1b2c3d4e5f6"
SPLIT = "alembic_sqlite_split_customer_name"
URLS = {"postgres": URL, "mysql": MYSQL_URL, "sqlite": "sqlite"}
ENGINES = [
    pytest.param(name, marks=pytest.mark.skipif(not URLS[name], reason=f"No database for {name}"))
    for name in ("sqlite", "postgres", "mysql")
]


class Base(DeclarativeBase):
    pass


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(primary_key=True)
    email: Mapped[str | None] = mapped_column(sa.String(320))
    locale: Mapped[str] = mapped_column(sa.String(16), default="en")
    email_normalized: Mapped[str | None] = mapped_column(sa.String(320))


class Customer(Base):
    __tablename__ = "customers"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str | None] = mapped_column(sa.Text)
    first_name: Mapped[str | None] = mapped_column(sa.Text)
    last_name: Mapped[str | None] = mapped_column(sa.Text)


class Clean(DeclarativeBase):
    """The models as the cleanup deploy has them: with no attribute for an old column."""


class CleanUser(Clean):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(primary_key=True)
    locale: Mapped[str] = mapped_column(sa.String(16), default="en")
    email_normalized: Mapped[str | None] = mapped_column(sa.String(320))


class CleanCustomer(Clean):
    __tablename__ = "customers"

    id: Mapped[int] = mapped_column(primary_key=True)
    first_name: Mapped[str | None] = mapped_column(sa.Text)
    last_name: Mapped[str | None] = mapped_column(sa.Text)


@pytest.fixture(autouse=True)
def environment(monkeypatch: pytest.MonkeyPatch) -> None:
    """The command reads these variables. The tests set them when they need them."""
    for name in ("DATABASE_URL", "BENCHDOG_MIGRATE_DIR", "BENCHDOG_MIGRATE_APP", "BENCHDOG_ACTOR"):
        monkeypatch.delenv(name, raising=False)


def no_sleep(ms: float) -> None:
    pass


def revisions(directory: Path) -> dict[str, str]:
    """The revision of each migration of a fixture: "ledger", "expand" and "contract"."""
    found = {}
    for path in sorted((directory / "expected" / "alembic" / "versions").glob("*.py")):
        kind = path.stem.rsplit("_", 1)[-1]
        found[kind] = path.name.split("_", 1)[0]
    return found


@contextmanager
def refused(code: str, missing: tuple[str, ...] = ()) -> Iterator[None]:
    with pytest.raises(Refused) as caught:
        yield
    assert caught.value.code == code
    assert set(missing) <= set(caught.value.missing)


def cli(*args: str) -> tuple[int, str]:
    out = StringIO()
    return main(list(args), out=out), out.getvalue()


class App:
    """One app: an Alembic project, an engine, the runtime and one plan of the compiler."""

    def __init__(self, store: str, id: str, root: Path) -> None:
        self.store = store
        self.id = id
        self.root = root
        self.offset = {"seconds": 0}
        plan = FIXTURES / id
        init = FIXTURES / f"alembic_init_{store}"
        self.revisions = {"ledger": revisions(init)["ledger"], **revisions(plan)}
        self.connect_args: dict[str, Any] = {}
        self.url = self._url()
        self.engine: Engine = sa.create_engine(self.url, connect_args=self.connect_args)
        self._reset_database()
        self.alembic = self._project(init, plan)
        path = plan / "expected" / "benchdog" / "migrate" / f"{id}.lock.json"
        self.manifest = Manifest.load(path)
        reset_runtime()
        self.runtime: Runtime = configure(
            engine=self.engine,
            cache_ttl=0,
            clock=lambda: datetime.now(UTC) + timedelta(seconds=self.offset["seconds"]),
            build="b1",
        )
        self.runtime.register(self.manifest)

    @property
    def steps(self) -> Control:
        return control(self.id)

    @property
    def db(self) -> Any:
        return self.runtime.db

    def upgrade(self, revision: str) -> None:
        """Runs Alembic up to a revision: "ledger", "expand", "contract" or a revision id."""
        command.upgrade(self.alembic, self.revisions.get(revision, revision))

    def sql(self, statement: str) -> None:
        """A write that does not go through the app."""
        self.db.script(statement)

    def phase(self) -> tuple[str, str]:
        row = self.runtime.ledger.find(self.id)
        assert row is not None
        return row["phase"], row["status"]

    def advance(self, count: int = 1, **options: Any) -> dict[str, Any]:
        result: dict[str, Any] = {}
        for _ in range(count):
            result = self.steps.advance(ANA, **options)
        return result

    def start(self) -> None:
        """From no ledger row to the expanded phase, with a live writer."""
        self.upgrade("ledger")
        self.steps.register(ANA)
        self.upgrade("expand")
        tick()
        self.advance()

    def run_backfill(self) -> str:
        return backfill_runner(self.id, sleeper=no_sleep).run()

    def to_cut_over_from_dual_writing(self) -> None:
        """From dual_writing to cut_over, with each check that the gates need."""
        self.advance()
        assert self.run_backfill() == "done"
        self.advance()
        verifier(self.id).run()
        self.runtime.ledger.bump(
            self.id, kind="shadow", direction="forward", compared=4, mismatches=0
        )
        self.advance()
        self.steps.ramp(100, ANA)
        self.advance(approval="ben")

    def close(self) -> None:
        reset_runtime()
        self.engine.dispose()

    def _url(self) -> str:
        if self.store == "sqlite":
            return f"sqlite:///{self.root / 'app.sqlite3'}"
        if self.store == "postgres":
            self.connect_args = {"options": f"-csearch_path={SCHEMA}"}
            return engine_url(URL)
        return engine_url(MYSQL_URL)

    def _reset_database(self) -> None:
        if self.store == "sqlite":
            return
        with self.engine.begin() as connection:
            if self.store == "postgres":
                connection.exec_driver_sql(f"DROP SCHEMA IF EXISTS {SCHEMA} CASCADE")
                connection.exec_driver_sql(f"CREATE SCHEMA {SCHEMA}")
                return
            connection.exec_driver_sql("SET FOREIGN_KEY_CHECKS = 0")
            for table in sa.inspect(connection).get_table_names():
                connection.exec_driver_sql(f"DROP TABLE `{table}`")
            connection.exec_driver_sql("SET FOREIGN_KEY_CHECKS = 1")

    def _project(self, *sources: Path) -> AlembicConfig:
        """Makes an Alembic project with the migrations of the test app and of the compiler."""
        project = self.root / "alembic"
        shutil.copytree(PROJECT, project, ignore=shutil.ignore_patterns("__pycache__"))
        for source in sources:
            for path in sorted((source / "expected" / "alembic" / "versions").glob("*.py")):
                shutil.copyfile(path, project / "versions" / path.name)
        ini = self.root / "alembic.ini"
        ini.write_text(
            f"[alembic]\nscript_location = {project}\n"
            f"sqlalchemy.url = {self.url.replace('%', '%%')}\n"
        )
        config = AlembicConfig(str(ini))
        config.attributes["connect_args"] = self.connect_args
        return config


@pytest.fixture(params=ENGINES)
def app(request: pytest.FixtureRequest, tmp_path: Path) -> Iterator[App]:
    """The normalize_email plan on each engine, with rows that are older than the plan."""
    store: str = request.param
    app = App(store, f"alembic_{store}_normalize_email", tmp_path)
    app.upgrade(BASE)
    app.sql("INSERT INTO users (email, locale) VALUES (' Old@Example.com ', 'en')")
    app.sql("INSERT INTO users (email, locale) VALUES ('ben@example.com', 'en')")
    try:
        yield app
    finally:
        app.close()


@pytest.fixture
def lite(tmp_path: Path) -> Iterator[App]:
    """The normalize_email plan on SQLite, in the expanded phase, with no trigger net."""
    app = App("sqlite", "alembic_sqlite_normalize_email", tmp_path)
    app.upgrade(BASE)
    app.manifest.data["policy"]["shadowReads"] = True
    app.manifest.data["policy"]["minSamples"] = 4
    app.manifest.data["policy"]["shadowRate"] = 0.25
    install(User, app.id)
    app.start()
    for statement in (app.manifest.triggers or {})["drop"]:
        app.sql(statement)
    try:
        yield app
    finally:
        app.close()


@pytest.fixture
def shop(tmp_path: Path) -> Iterator[App]:
    """The split_customer_name plan on SQLite: a hook forward, an expression in reverse."""
    app = App("sqlite", SPLIT, tmp_path)
    app.upgrade(BASE)
    app.manifest.data["policy"]["minSamples"] = 3
    install(Customer, app.id)
    try:
        yield app
    finally:
        app.close()


def emails(app: App, key: int) -> tuple[Any, Any]:
    rows = app.db.select("SELECT email, email_normalized FROM users WHERE id = %s", [key])
    return rows[0]["email"], rows[0]["email_normalized"]


class TestTheLifecycle:
    """One plan from planned to closed, on each engine."""

    def test_it_goes_from_planned_to_closed(self, app: App) -> None:
        steps = app.steps
        runtime = app.runtime
        trigger = app.manifest.trigger_sync
        assert trigger is (app.store != "sqlite")
        install(User, app.id)
        app.upgrade("ledger")
        assert cli("plan") == (
            0,
            f"{app.id:<32} {'planned':<16} {'active':<8} read 0%\n",
        )
        assert app.phase() == ("planned", "active")

        # Expand.
        with refused("gate_failed", ("expand_applied",)):
            steps.advance(ANA)
        app.upgrade("expand")
        steps.advance(ANA)

        # Dual write: the gate needs a live writer.
        with refused("gate_failed", ("writers_ready",)):
            steps.advance(ANA)
        with refused("person_required"):
            steps.advance(AUTOMATION)
        assert tick() == []
        assert steps.facts()["writers"] == {"registered": 1, "ready": 1}
        steps.advance(ANA)
        with Session(app.engine) as session:
            eve = User(email=" EVE@example.com")
            session.add(eve)
            session.commit()
            assert eve.email_normalized == "eve@example.com"
            eve.email = "Eva@example.com"
            session.commit()
            assert eve.email_normalized == "eva@example.com"
            eve_id = eve.id

        # Backfill.
        steps.advance(ANA)
        first = int(app.db.value("SELECT min(id) FROM users"))
        assert emails(app, first)[1] is None
        assert app.run_backfill() == "done"
        assert app.phase() == ("backfilled", "active")
        assert emails(app, first) == (" Old@Example.com ", "old@example.com")
        job = runtime.ledger.job(app.id, "backfill")
        assert job is not None
        assert (job["status"], int(job["rows_done"]), int(job["rows_total"])) == ("succeeded", 3, 3)

        # Verify.
        steps.advance(ANA)
        row = runtime.ledger.find(app.id)
        assert row is not None and row["finalized_by"] == "ana"
        with refused("gate_failed", ("invariants_passed", "full_diff_passed")):
            steps.advance(ANA)
        assert cli("verify", app.id) == (
            0,
            "invariant invariant1: 0 mismatches in 3 rows\n"
            "invariant invariant2: 0 mismatches in 3 rows\n"
            "full_diff forward: 0 mismatches in 3 rows\n",
        )

        # Ramp and cut over. The cut over needs a second person.
        steps.advance(ANA)
        with refused("gate_failed", ("reads_at_100",)):
            steps.advance(ANA, approval="ben")
        steps.ramp(100, ANA)
        assert mode_of(app.id, key=1)["read"] == "new"
        with refused("approval_required"):
            steps.advance(ANA)
        with refused("self_approval"):
            steps.advance(ANA, approval="ana")
        steps.advance(ANA, approval="ben")
        assert mode_of(app.id) == {
            "write": "both",
            "authority": "new",
            "read": "new",
            "backfill": False,
        }

        # The new side has the authority: the reverse dual write keeps the old column.
        with Session(app.engine) as session:
            eve = session.get_one(User, eve_id)
            eve.email_normalized = "eve@new.side"
            session.commit()
            assert eve.email == "eve@new.side"
        assert tick() == []

        # The reverse diff. A row that no write changed after the cut over is not a mismatch.
        assert verifier(app.id).run("reverse")[-1]["mismatches"] == 0
        app.sql(
            "UPDATE users SET email = 'wrong@old.side', email_normalized = 'right@new.side' "
            f"WHERE id = {first}"
        )
        check = verifier(app.id).run("reverse")[-1]
        assert (check["mismatches"], check["sampleKeys"]) == (1, [first])
        app.sql(
            "UPDATE users SET email = ' Old@Example.com ', email_normalized = 'old@example.com' "
            f"WHERE id = {first}"
        )
        assert cli("verify", app.id, "--direction", "reverse")[0] == 0
        assert tick() == [{"id": app.id, "ok": True, "phase": "soaking", "status": "active"}]

        # Soak, then the cleanup. The contract migration has the ledger guard.
        attest = {"referenceCount": 0}
        with refused("gate_failed", ("soak_elapsed", "reverse_mismatches", "cleanup_deployed")):
            steps.advance(ANA, approval="ben", attest=attest)
        app.offset["seconds"] = 25 * 3600
        verifier(app.id).run("reverse")
        with refused("gate_failed", ("cleanup_deployed",)):
            steps.advance(ANA, approval="ben", attest=attest)
        with pytest.raises(DBAPIError):
            app.upgrade("contract")
        assert "email" in app.db.columns("users")
        install(CleanUser, app.id)
        steps.advance(ANA, approval="ben", attest=attest)
        mode = mode_of(app.id)
        assert (mode["write"], mode["read"]) == ("new", "new")

        # Contract: Alembic removes the old column. Then a tick moves the phase.
        assert tick() == []
        assert app.phase() == ("cleanup_merged", "active")
        app.upgrade("contract")
        assert "email" not in app.db.columns("users")
        assert app.phase() == ("cleanup_merged", "active")
        assert cli("tick") == (0, f"{app.id}: contracted (active)\n")
        assert app.phase() == ("contracted", "active")
        assert cli("tick") == (0, "tick: no phase changed\n")
        with Session(app.engine) as session:
            session.add(CleanUser(email_normalized="after@contract.io"))
            session.commit()
        assert cli("advance", app.id, "--automation") == (
            1,
            "Refused: gate_failed (closed gates: flag_archived, scaffolding_removed)\n",
        )
        done = cli("advance", app.id, "--automation", "--flag-archived", "--scaffolding-removed")
        assert done == (0, "closed (active)\n")

        # The audit trail.
        events = runtime.ledger.events(app.id)
        assert sum(1 for event in events if event["action"] == "ramp") == 1
        moves = [event for event in events if event["action"] != "ramp"]
        assert [event["to_phase"] for event in moves] == ["planned", *PHASES[1:]]
        contracted = next(event for event in moves if event["to_phase"] == "contracted")
        assert contracted["actor_kind"] == "automation"
        assert runtime.ledger.events_valid(app.id)
        code, out = cli("events", app.id)
        assert code == 0 and out.endswith("The audit trail is whole.\n")
        app.db.exec(
            "UPDATE benchdog_migration_events SET actor_id = 'eve' WHERE to_phase = 'cut_over'"
        )
        assert not runtime.ledger.events_valid(app.id)
        code, out = cli("status", app.id, "--json")
        assert code == 0
        assert json.loads(out)["migration"]["phase"] == "closed"

    def test_the_triggers_keep_the_two_sides_equal_for_a_write_with_no_app(self, app: App) -> None:
        install(User, app.id)
        app.start()
        app.sql("INSERT INTO users (id, email, locale) VALUES (102, ' New@Example.com', 'en')")
        assert emails(app, 102) == (" New@Example.com", "new@example.com")
        app.sql("UPDATE users SET email = 'Next@Example.com' WHERE id = 102")
        assert emails(app, 102) == ("Next@Example.com", "next@example.com")
        app.sql("UPDATE users SET email_normalized = 'only@new.side' WHERE id = 102")
        assert emails(app, 102) == ("only@new.side", "only@new.side")
        # In the trigger mode the app does no dual write, and it is a ready writer.
        app.advance()
        directions = [sync.direction() for sync in sqla_hooks.syncs(User)]
        assert directions == ([None] if app.manifest.trigger_sync else ["forward"])
        with app.engine.begin() as connection:
            written = dual_write(connection, app.id, 102)
        assert written == (0 if app.manifest.trigger_sync else 1)

    def test_it_removes_the_triggers_on_a_rollback(self, app: App) -> None:
        app.start()
        app.steps.rollback(ANA, reason="not now")
        assert app.phase() == ("rolled_back", "active")
        app.sql("INSERT INTO users (id, email, locale) VALUES (109, 'No@Sync.io', 'en')")
        assert emails(app, 109) == ("No@Sync.io", None)
        with refused("terminal"):
            app.steps.advance(ANA)

    def test_the_contract_migration_fails_before_the_cleanup_phase_and_changes_nothing(
        self, app: App
    ) -> None:
        app.start()
        for _ in range(2):
            with pytest.raises(DBAPIError):
                app.upgrade("contract")
        assert "email" in app.db.columns("users")
        app.sql("UPDATE users SET email_normalized = lower(trim(email))")
        # A plan hash that is not the hash of the ledger also stops the drop.
        app.db.exec("UPDATE benchdog_migrations SET phase = 'cleanup_merged', plan_hash = 'x'")
        with pytest.raises(DBAPIError):
            app.upgrade("contract")
        app.db.exec("UPDATE benchdog_migrations SET plan_hash = %s", [app.manifest.plan_hash])
        app.upgrade("contract")
        assert "email" not in app.db.columns("users")
        # With no cleanup deploy in this test, the tick still sees the drop.
        assert [item["phase"] for item in tick()] == ["contracted"]


class TestTheFlushEvents:
    """The app mode: the flush events of a mapped class do the dual write."""

    def test_it_writes_the_new_side_in_the_transaction_of_the_session(self, lite: App) -> None:
        with Session(lite.engine) as session:
            # Before the dual-write phase the app writes the old side only.
            early = User(email=" Early@example.com")
            session.add(early)
            session.commit()
            assert early.email_normalized is None
            lite.advance()
            eve = User(email=" EVE@example.com")
            session.add(eve)
            session.flush()
            # The record has the value of the database, and it is not a new change.
            assert eve.email_normalized == "eve@example.com"
            assert not session.is_modified(eve)
            # The other connections do not see the row before the commit.
            assert lite.db.value("SELECT count(*) FROM users WHERE id = %s", [eve.id]) == 0
            session.commit()
            assert emails(lite, eve.id) == (" EVE@example.com", "eve@example.com")
            eve.email = "Eva@example.com"
            session.commit()
            assert emails(lite, eve.id) == ("Eva@example.com", "eva@example.com")
            # A rollback removes the two sides.
            eve.email = "Lost@example.com"
            session.flush()
            assert eve.email_normalized == "lost@example.com"
            session.rollback()
            assert emails(lite, eve.id) == ("Eva@example.com", "eva@example.com")

    def test_a_flush_and_its_dual_write_are_one_transaction(
        self, lite: App, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        lite.advance()

        def fail(statement: Any, values: Any = None) -> int:
            raise RuntimeError("no")

        with Session(lite.engine) as session:
            monkeypatch.setattr(lite.db, "run_update", fail)
            session.add(User(email="lost@example.com"))
            with pytest.raises(RuntimeError):
                session.commit()
        monkeypatch.undo()
        assert lite.db.value("SELECT count(*) FROM users WHERE email = 'lost@example.com'") == 0

    def test_it_writes_the_new_side_when_the_migration_is_paused_in_the_dual_write(
        self, lite: App
    ) -> None:
        lite.advance()
        lite.steps.change("pause", ANA)
        with Session(lite.engine) as session:
            user = User(email="X@y.z")
            session.add(user)
            session.commit()
            assert user.email_normalized == "x@y.z"
        with refused("not_active"):
            lite.steps.advance(ANA)
        lite.steps.change("resume", ANA)
        assert lite.phase() == ("dual_writing", "active")

    def test_a_write_with_no_flush_event_needs_the_explicit_dual_write(self, lite: App) -> None:
        lite.advance()
        with Session(lite.engine) as session:
            session.execute(sa.insert(User).values(id=50, email=" Core@example.com", locale="en"))
            assert dual_write(session, lite.id, 50) == 1
            session.commit()
        assert emails(lite, 50) == (" Core@example.com", "core@example.com")
        # A connection of SQLAlchemy Core: the dual write joins its transaction.
        with lite.engine.connect() as connection:
            connection.exec_driver_sql("UPDATE users SET email = 'Raw@example.com' WHERE id = 50")
            assert dual_write(connection, lite.id, 50, 51) == 2
            connection.rollback()
        assert emails(lite, 50) == (" Core@example.com", "core@example.com")
        # After the cut over the new side has the authority.
        lite.to_cut_over_from_dual_writing()
        with lite.engine.begin() as connection:
            connection.exec_driver_sql(
                "UPDATE users SET email_normalized = 'new@side.io' WHERE id = 50"
            )
            dual_write(connection, lite.id, 50)
        assert emails(lite, 50) == ("new@side.io", "new@side.io")

    def test_an_app_with_no_mapped_class_tells_the_runtime_that_it_is_ready(
        self, tmp_path: Path
    ) -> None:
        app = App("sqlite", "alembic_sqlite_normalize_email", tmp_path)
        try:
            app.upgrade(BASE)
            app.start()
            assert app.steps.facts()["writers"] == {"registered": 1, "ready": 0}
            ready(app.id)
            tick()
            assert app.steps.facts()["writers"] == {"registered": 1, "ready": 1}
        finally:
            app.close()

    def test_the_heartbeat_thread_runs_the_tick(self, lite: App) -> None:
        runtime = lite.runtime
        hour = timedelta(hours=1)
        lite.db.exec("DELETE FROM benchdog_migration_writers")
        lite.db.exec("UPDATE benchdog_migrations SET phase = 'cleanup_merged'")
        lite.sql("ALTER TABLE users DROP COLUMN email")
        runtime.config.heartbeat_every = 0.01
        thread = runtime.start_heartbeat()
        assert runtime.start_heartbeat() is thread
        try:
            deadline = time.monotonic() + 10
            while lite.phase()[0] != "contracted":
                assert time.monotonic() < deadline
                time.sleep(0.01)
        finally:
            runtime.stop_heartbeat()
            thread.join(10)
        assert not thread.is_alive()
        writers = runtime.ledger.writers(lite.id, since=runtime.ledger.now() - hour)
        assert [
            (row["service"], row["build"], bool(row["dual_write_ready"])) for row in writers
        ] == [("app", "b1", True)]

    def test_a_class_of_a_different_table_is_an_error(self, lite: App) -> None:
        with pytest.raises(MigrateError, match="has the table customers"):
            install(Customer, lite.id)


class TestAHookTransform:
    """A hook forward, an expression in reverse, with no triggers."""

    def insert(self, app: App, *names: str) -> None:
        for name in names:
            app.db.exec("INSERT INTO customers (name) VALUES (%s)", [name])

    def test_it_goes_from_planned_to_soaking(self, shop: App) -> None:
        steps = shop.steps
        self.insert(shop, *(f"First{n} Last{n}" for n in range(250)))
        shop.start()
        with Session(shop.engine, expire_on_commit=False) as session:
            old = Customer(name="Old Only")
            session.add(old)
            session.commit()
            assert old.first_name is None

            steps.advance(ANA)
            ada = Customer(name="Ada Lovelace")
            session.add(ada)
            session.commit()
            assert (ada.first_name, ada.last_name) == ("Ada", "Lovelace")
            ada.name = "Ada King"
            session.commit()
            session.refresh(ada)
            assert ada.last_name == "King"

            # A bulk statement of the ORM does not run the flush events.
            session.execute(
                sa.update(Customer).where(Customer.id == ada.id).values(name="Mary Shelley")
            )
            dual_write(session, SPLIT, ada.id)
            session.commit()
            session.refresh(ada)
            assert (ada.first_name, ada.last_name) == ("Mary", "Shelley")

            # Backfill.
            steps.advance(ANA)
            assert backfill_runner(SPLIT, sleeper=no_sleep).run(max_batches=1) == "budget"
            assert shop.db.value("SELECT count(*) FROM customers WHERE first_name IS NULL") > 100
            assert shop.run_backfill() == "done"
            assert shop.phase() == ("backfilled", "active")
            assert shop.db.value("SELECT count(*) FROM customers WHERE first_name IS NULL") == 0
            job = shop.runtime.ledger.job(SPLIT, "backfill")
            assert job is not None
            assert (job["status"], job["rows_done"], job["rows_total"]) == ("succeeded", 252, 252)

            # Verify: shadow reads and the offline checks.
            steps.advance(ANA)
            with refused(
                "gate_failed", ("invariants_passed", "full_diff_passed", "shadow_mismatches")
            ):
                steps.advance(ANA)
            for _ in range(4):
                value = read(
                    SPLIT,
                    key=ada.id,
                    old=lambda: ada.name,
                    new=lambda: f"{ada.first_name} {ada.last_name}",
                )
                assert value == "Mary Shelley"
            shop.runtime.flush_shadow()
            assert steps.facts()["shadow"] == {"compared": 4, "mismatches": 0}
            checks = verifier(SPLIT).run()
            assert [(check["mismatches"], check["rowsCompared"]) for check in checks] == [
                (0, 252),
                (0, 252),
            ]
            # A row that is not the transform of the old side.
            shop.sql(f"UPDATE customers SET last_name = 'Wrong' WHERE id = {old.id}")
            check = verifier(SPLIT).run()[-1]
            assert (check["mismatches"], check["sampleKeys"]) == (1, [old.id])
            shop.sql(f"UPDATE customers SET last_name = 'Only' WHERE id = {old.id}")
            verifier(SPLIT).run()

            steps.advance(ANA)
            steps.ramp(100, ANA)
            steps.advance(ANA, approval="ben")

            # The new side has the authority: an expression writes the old column.
            ada.first_name = "Emmy"
            ada.last_name = "Noether"
            session.commit()
            assert ada.name == "Emmy Noether"
            assert shop.db.value("SELECT name FROM customers WHERE id = %s", [ada.id]) == (
                "Emmy Noether"
            )
            # The relaxed reverse diff: the rows of the backfill are as the hook left them.
            shop.sql(f"UPDATE customers SET name = '  Old   Only ' WHERE id = {old.id}")
            assert verifier(SPLIT).run("reverse")[-1]["mismatches"] == 0
            shop.sql(f"UPDATE customers SET name = 'Other Name' WHERE id = {old.id}")
            check = verifier(SPLIT).run("reverse")[-1]
            assert (check["mismatches"], check["sampleKeys"]) == (1, [old.id])
            assert [item["phase"] for item in tick()] == ["soaking"]

            # The cleanup gate reads the mapped class of the plan.
            shop.offset["seconds"] = 25 * 3600
            shop.sql(f"UPDATE customers SET name = 'Old Only' WHERE id = {old.id}")
            verifier(SPLIT).run("reverse")
            with refused("gate_failed", ("cleanup_deployed",)):
                steps.advance(ANA, approval="ben", attest={"referenceCount": 0})
        install(CleanCustomer, SPLIT)
        steps.advance(ANA, approval="ben", attest={"referenceCount": 0})
        shop.upgrade("contract")
        assert shop.db.columns("customers") == {"id", "first_name", "last_name"}
        assert [item["phase"] for item in tick()] == ["contracted"]

    def test_it_stops_the_backfill_after_three_failures_and_a_person_starts_it_again(
        self, shop: App, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        self.insert(shop, "A B", "C D")
        shop.start()
        shop.advance(2)

        def fail(row: dict[str, Any]) -> dict[str, Any]:
            raise RuntimeError("no")

        with monkeypatch.context() as patch:
            patch.setattr("shop.transforms.split_name", fail)
            assert shop.run_backfill() == "failed"
        assert shop.phase() == ("backfilling", "failed")
        job = shop.runtime.ledger.job(SPLIT, "backfill")
        assert job is not None and job["last_error"] == "RuntimeError: no"
        assert shop.db.value("SELECT count(*) FROM customers WHERE first_name IS NOT NULL") == 0
        with refused("person_required"):
            shop.steps.change("retry", AUTOMATION)
        shop.steps.change("retry", ANA)
        assert shop.run_backfill() == "done"
        assert shop.db.value("SELECT count(*) FROM customers WHERE first_name IS NULL") == 0

    def test_it_pauses_the_backfill_when_the_observe_guard_shows_harm(self, shop: App) -> None:
        shop.runtime.config.signals = lambda _: {"observeGuard": "harm"}
        shop.manifest.data["backfill"]["throttle"] = ["observe_guard", "fixed"]
        self.insert(shop, "A B")
        shop.start()
        shop.advance(2)
        assert shop.run_backfill() == "paused"
        assert shop.phase() == ("backfilling", "paused")
        assert backfill_runner(SPLIT).run() == "stopped"

    def test_it_waits_when_a_signal_is_over_its_limit_and_stops_at_the_time_budget(
        self, shop: App
    ) -> None:
        shop.runtime.config.signals = lambda _: {"load": 10**6}
        shop.manifest.data["backfill"]["throttle"] = ["load"]
        self.insert(shop, "A B")
        shop.start()
        shop.advance(2)
        slept: list[float] = []
        runner = backfill_runner(SPLIT, sleeper=slept.append)
        assert runner.run(budget_seconds=0) == "budget"
        job = shop.runtime.ledger.job(SPLIT, "backfill")
        assert job is not None and job["throttle_reason"] == "load"
        assert slept == [shop.manifest.backfill["backoffMs"]]

    def test_it_gives_the_time_of_the_last_batch_to_the_next_decision(
        self, shop: App, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        self.insert(shop, *(f"First{n} Last{n}" for n in range(250)))
        shop.start()
        shop.advance(2)
        seen: list[dict[str, Any]] = []
        decide = next_batch

        def record(job: Any, config: Any, signals: Any) -> Any:
            seen.append(dict(signals))
            return decide(job, config, signals)

        # Each call of the clock is 250 ms after the one before.
        ticks = itertools.count(step=0.25)
        clock = types.SimpleNamespace(monotonic=lambda: next(ticks), sleep=no_sleep)
        monkeypatch.setattr(backfill_module, "next_batch", record)
        monkeypatch.setattr(backfill_module, "time", clock)
        assert backfill_runner(SPLIT, sleeper=no_sleep).run(max_batches=2) == "budget"
        assert "lastBatchMs" not in seen[0]
        assert seen[1]["lastBatchMs"] == 250

    def test_the_metadata_of_the_app_opens_the_cleanup_gate(self, shop: App) -> None:
        sqla_hooks.reset()
        shop.upgrade("ledger")
        shop.steps.register(ANA)
        assert shop.steps.facts()["cleanupDeployed"] is False
        configure(metadata=Base.metadata)
        assert shop.steps.facts()["cleanupDeployed"] is False
        configure(metadata=Clean.metadata)
        assert shop.steps.facts()["cleanupDeployed"] is True
        configure(cleanup_deployed=lambda manifest: False)
        assert shop.steps.facts()["cleanupDeployed"] is False


class TestTheReadsAndTheApprovals:
    @pytest.fixture
    def ramping(self, lite: App) -> App:
        """The reads_ramping phase at 50 percent."""
        lite.advance(2)
        assert lite.run_backfill() == "done"
        lite.advance()
        verifier(lite.id).run()
        self.bump(lite, 4, 0)
        lite.advance()
        lite.steps.ramp(50, ANA)
        return lite

    def bump(self, app: App, compared: int, mismatches: int) -> None:
        app.runtime.ledger.bump(
            app.id, kind="shadow", direction="forward", compared=compared, mismatches=mismatches
        )

    def test_it_reads_the_side_of_the_phase_and_counts_the_shadow_reads(self, lite: App) -> None:
        seen: list[tuple[str, int, int]] = []
        configure(
            on_shadow=lambda id, compared, mismatches: seen.append((id, compared, mismatches))
        )
        assert read(lite.id, old=lambda: "old", new=lambda: "new") == "old"
        lite.advance(2)
        lite.run_backfill()
        lite.advance()
        assert mode_of(lite.id)["read"] == "shadow"
        for _ in range(2):
            assert read(lite.id, old=lambda: "a", new=lambda: "b") == "a"
        assert read(lite.id, old=lambda: "a", new=lambda: "a") == "a"
        lite.runtime.flush_shadow()
        assert seen == [(lite.id, 3, 2)]
        assert lite.steps.facts()["shadow"] == {"compared": 3, "mismatches": 2}
        verifier(lite.id).run()
        with refused("gate_failed", ("shadow_mismatches",)):
            lite.advance()

    def test_a_tick_moves_the_reads_back_when_the_shadow_mismatch_rate_is_over_the_budget(
        self, ramping: App
    ) -> None:
        # The counters of the verifying phase do not count in this phase.
        assert ramping.steps.facts()["shadow"] == {"compared": 0, "mismatches": 0}
        new = sum(mode_of(ramping.id, key=key)["read"] == "new" for key in range(200))
        assert 60 < new < 140
        self.bump(ramping, 3, 3)
        assert ramping.steps.guard_reads() is None
        self.bump(ramping, 5, 0)
        tick()
        row = ramping.runtime.ledger.find(ramping.id)
        assert row is not None
        assert (row["phase"], row["read_percent"]) == ("verifying", 0)
        event = ramping.runtime.ledger.events(ramping.id)[-1]
        assert (event["action"], event["actor_kind"], event["reason"]) == (
            "retreat",
            "automation",
            "read guard: shadow mismatch rate 0.375",
        )

    def test_it_does_not_move_the_reads_when_the_rate_is_in_the_budget(self, ramping: App) -> None:
        self.bump(ramping, 8, 2)
        tick()
        assert ramping.phase() == ("reads_ramping", "active")

    def test_it_moves_the_reads_back_on_harm_from_the_observe_guard(self, ramping: App) -> None:
        ramping.steps.ramp(100, ANA)
        ramping.advance(approval="ben")
        assert ramping.steps.guard_reads() is None
        ramping.runtime.config.signals = lambda _: {"observeGuard": "harm"}
        tick()
        assert ramping.phase() == ("verifying", "active")

    def test_a_second_person_approves_the_request_of_the_cut_over(self, ramping: App) -> None:
        steps = ramping.steps
        ben = {"kind": "person", "id": "ben"}
        with refused("no_request"):
            steps.approve(ben)
        with refused("no_request"):
            steps.withdraw(ANA)
        steps.request(ANA, reason="ready")
        with refused("request_pending"):
            steps.request(ANA)
        steps.withdraw(ANA)
        assert steps.pending_request() is None
        steps.request(ANA, reason="ready")
        with refused("gate_failed", ("reads_at_100",)):
            steps.approve(ben)
        steps.ramp(100, ANA)
        with refused("self_approval"):
            steps.approve(ANA)
        assert steps.approve(ben)["phase"] == "cut_over"
        event = ramping.runtime.ledger.events(ramping.id)[-1]
        assert (event["actor_id"], event["approved_by"], event["reason"]) == ("ana", "ben", "ready")
        assert steps.pending_request() is None
        assert ramping.runtime.ledger.events_valid(ramping.id)


class TestTheDatabase:
    def test_a_transaction_is_one_unit_and_a_savepoint_keeps_it_usable(self, lite: App) -> None:
        db = lite.db
        with pytest.raises(RuntimeError), db.transaction():
            db.exec("INSERT INTO users (id, email) VALUES (%s, %s)", [70, "a@b.c"])
            with db.transaction():
                db.exec("INSERT INTO users (id, email) VALUES (%s, %s)", [71, "d@e.f"])
            raise RuntimeError("no")
        assert db.value("SELECT count(*) FROM users WHERE id IN (70, 71)") == 0
        # A savepoint is the first statement: the outer transaction still has the write.
        with pytest.raises(RuntimeError), db.transaction():
            with db.transaction():
                db.exec("INSERT INTO users (id, email) VALUES (%s, %s)", [71, "d@e.f"])
            raise RuntimeError("no")
        assert db.value("SELECT count(*) FROM users WHERE id = 71") == 0
        with db.transaction():
            db.exec("INSERT INTO users (id, email) VALUES (%s, %s)", [70, "a@b.c"])
            with pytest.raises(db.integrity_errors), db.transaction():
                db.exec("INSERT INTO users (id, email) VALUES (%s, %s)", [70, "again@b.c"])
            db.exec("INSERT INTO users (id, email) VALUES (%s, %s)", [72, "g@h.i"])
        assert db.value("SELECT count(*) FROM users WHERE id IN (70, 72)") == 2

    def test_it_runs_on_the_connection_of_the_caller(self, lite: App) -> None:
        db = lite.db
        with Session(lite.engine) as session:
            with db.using(session):
                db.exec("INSERT INTO users (id, email) VALUES (%s, %s)", [80, "a@b.c"])
                assert db.value("SELECT count(*) FROM users WHERE id = 80") == 1
                assert "email_normalized" in db.columns("users")
                assert db.has_table("benchdog_migrations") and not db.has_table("nothing")
            assert db.value("SELECT count(*) FROM users WHERE id = 80") == 0
            session.rollback()
        assert db.value("SELECT count(*) FROM users WHERE id = 80") == 0
        assert db.columns("nothing") == set()

    def test_it_holds_the_times_of_the_ledger_as_utc(self, lite: App) -> None:
        row = lite.runtime.ledger.find(lite.id)
        assert row is not None
        entered = datetime.fromisoformat(str(row["phase_entered_at"]))
        assert entered.tzinfo is None
        assert abs(entered - datetime.now(UTC).replace(tzinfo=None)) < timedelta(minutes=5)

    def test_a_manifest_of_a_different_driver_is_an_error(self, lite: App) -> None:
        golden = GOLDEN / "alembic_normalize_email" / "expected" / "benchdog" / "migrate"
        manifest = Manifest.load(golden / "alembic_normalize_email.lock.json")
        with pytest.raises(MigrateError, match="parameter form format"):
            lite.runtime.register(manifest)

    def test_it_needs_an_engine(self) -> None:
        reset_runtime()
        try:
            with pytest.raises(MigrateError, match="no engine"):
                configure(cache_ttl=0).db.select("SELECT 1")
            with pytest.raises(MigrateError, match="no setting"):
                configure(nothing=1)
        finally:
            reset_runtime()

    def test_it_makes_the_url_of_an_engine(self) -> None:
        assert engine_url("sqlite:///app.db") == "sqlite:///app.db"
        # This project has psycopg 3 and does not have psycopg2.
        assert engine_url("postgres://u:p@h/d") == "postgresql+psycopg://u:p@h/d"
        assert engine_url("postgresql+asyncpg://h/d") == "postgresql+asyncpg://h/d"


class TestTheCommand:
    def test_it_gives_the_code_of_an_error(
        self, lite: App, capsys: pytest.CaptureFixture[str]
    ) -> None:
        assert cli("advance")[0] == 2
        assert cli("advance", "nothing")[0] == 2
        assert cli("explode", lite.id)[0] == 2
        assert cli("ramp", lite.id, "half")[0] == 2
        assert cli("ramp", lite.id, "50") == (1, "Refused: not_ramping\n")
        assert cli("retreat", lite.id)[0] == 2
        assert "Give the phase with --to." in capsys.readouterr().err
        code, out = cli("status", lite.id)
        assert code == 0
        assert "next: dual_writing\nclosed gates: none\n" in out
        assert cli("status")[1].split() == [lite.id, "expanded", "active", "read", "0%"]
        assert cli("advance", lite.id, "--actor", "ana") == (0, "dual_writing (active)\n")
        assert cli("tick", "--json") == (0, '{"moved": []}\n')
        assert cli()[1].startswith("usage: benchdog-migrate")

    def test_it_changes_the_status_and_the_phase_of_a_migration(self, lite: App) -> None:
        assert cli("pause", lite.id) == (0, "expanded (paused)\n")
        assert cli("resume", lite.id) == (0, "expanded (active)\n")
        assert cli("fail", lite.id) == (0, "expanded (failed)\n")
        assert cli("retry", lite.id) == (0, "expanded (active)\n")
        assert cli("backfill", lite.id) == (0, "backfill stopped: 0 rows\n")
        assert cli("rollback", lite.id) == (0, "rolled_back (active)\n")

    def test_a_migration_that_is_not_in_the_ledger_names_the_command(
        self, shop: App, capsys: pytest.CaptureFixture[str]
    ) -> None:
        shop.upgrade("ledger")
        assert cli("status", SPLIT)[0] == 2
        assert capsys.readouterr().err == (
            f"The migration {SPLIT} is not in the ledger. Run `benchdog-migrate plan`.\n"
        )

    def test_it_reads_the_database_and_the_manifests_from_the_environment(
        self, shop: App, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
    ) -> None:
        shop.upgrade("ledger")
        reset_runtime()
        assert cli("plan")[0] == 2
        assert "DATABASE_URL" in capsys.readouterr().err
        monkeypatch.setenv("DATABASE_URL", shop.url)
        monkeypatch.setenv("BENCHDOG_ACTOR", "ana")
        # The default directory is benchdog/migrate, from the directory of the process.
        plans = shop.root / "benchdog" / "migrate"
        shutil.copytree(FIXTURES / SPLIT / "expected" / "benchdog" / "migrate", plans)
        monkeypatch.chdir(shop.root)
        assert cli("plan")[1].split() == [SPLIT, "planned", "active", "read", "0%"]
        event = configure().ledger.events(SPLIT)[0]
        assert (event["action"], event["actor_id"]) == ("create", "ana")
        reset_runtime()
        result = subprocess.run(
            [sys.executable, "-m", "benchdog_migrate.sqlalchemy.cli", "status"],
            capture_output=True,
            text=True,
            check=False,
        )
        assert (result.returncode, result.stdout.split()[:2]) == (0, [SPLIT, "planned"])

    def test_it_imports_the_module_of_the_app_first(
        self, shop: App, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
    ) -> None:
        shop.start()
        shop.db.exec("DELETE FROM benchdog_migration_writers")
        hour = timedelta(hours=1)
        since = shop.runtime.ledger.now() - hour
        # With no module, the process is not a writer of the app.
        assert cli("tick") == (0, "tick: no phase changed\n")
        assert shop.runtime.ledger.writers(SPLIT, since=since) == []
        (shop.root / "shop_benchdog.py").write_text(
            "from benchdog_migrate.sqlalchemy import configure\n"
            "from test_sqlalchemy_runtime import Clean\n\n"
            "configure(metadata=Clean.metadata, service='shop-web')\n"
        )
        # The class of the plan comes before the metadata. This app has no class.
        sqla_hooks.reset()
        monkeypatch.chdir(shop.root)
        monkeypatch.setitem(sys.modules, "shop_benchdog", None)
        monkeypatch.delitem(sys.modules, "shop_benchdog")
        code, out = cli("status", SPLIT, "--app", "shop_benchdog", "--json")
        assert code == 0 and json.loads(out)["facts"]["cleanupDeployed"] is True
        monkeypatch.setenv("BENCHDOG_MIGRATE_APP", "shop_benchdog")
        assert cli("tick")[0] == 0
        writers = shop.runtime.ledger.writers(SPLIT, since=since)
        assert [row["service"] for row in writers] == ["shop-web"]
        assert cli("status", "--app", "nothing_there")[0] == 2
        assert "does not load" in capsys.readouterr().err

    def test_the_package_has_the_console_script(self) -> None:
        from importlib.metadata import entry_points

        scripts = entry_points(group="console_scripts", name="benchdog-migrate")
        assert [script.value for script in scripts] == ["benchdog_migrate.sqlalchemy.cli:main"]


class TestDeployPhases:
    """`benchdog-migrate deploy` with the migrations of the compiler."""

    def deploy(self, app: App, phase: str) -> tuple[int, str]:
        return cli("deploy", "--phase", phase, "--config", str(app.root / "alembic.ini"))

    def test_the_pre_phase_stops_before_the_contract_migration(
        self, shop: App, capsys: pytest.CaptureFixture[str]
    ) -> None:
        names = shop.revisions
        ready, held = pre_deploy(shop.alembic)
        assert [item.revision for item in ready] == [names["ledger"], names["expand"]]
        assert [item.revision for item in held] == [names["contract"]]
        assert self.deploy(shop, "pre") == (
            0,
            f"applied {names['ledger']}, {names['expand']}\n"
            f"skipped {names['contract']} (post-deploy)\n",
        )
        assert "first_name" in shop.db.columns("customers")
        # The second run has no work.
        assert self.deploy(shop, "pre") == (0, f"skipped {names['contract']} (post-deploy)\n")

        # The ledger guard stops the drop: the migration is in the planned phase.
        shop.steps.register(ANA)
        with pytest.raises(DBAPIError):
            self.deploy(shop, "post")
        assert "name" in shop.db.columns("customers")
        shop.db.exec("UPDATE benchdog_migrations SET phase = 'cleanup_merged'")
        assert self.deploy(shop, "post") == (0, f"applied {names['contract']}\n")
        assert shop.db.columns("customers") == {"id", "first_name", "last_name"}
        assert self.deploy(shop, "post") == (0, "nothing to apply\n")
        assert cli("deploy")[0] == 2
        assert cli("deploy", "--phase", "pre", "--config", "nothing.ini")[0] == 2
        assert "nothing.ini" in capsys.readouterr().err

    def test_a_post_deploy_migration_has_a_mark_in_its_docstring(self) -> None:
        contract = (
            '"""Benchdog Migrate: a_plan, contract (post-deploy). Benchdog wrote this file.\n"""\n'
        )
        expand = (
            '"""Benchdog Migrate: a_plan, expand (pre-deploy). Benchdog wrote this file.\n"""\n'
        )
        code = 'from alembic import op\n\nrevision = "1"\n'
        assert post_deploy_source(contract + code)
        assert not post_deploy_source(expand + code)
        assert not post_deploy_source(code)
        assert post_deploy_source('"""Drops a table.\n\nbenchdog:phase post\n"""\n' + code)
        assert post_deploy_source('"""One line (post-deploy)."""\n' + code)
        assert post_deploy_source(code + "# benchdog:phase post\n")
        # The words count only in the header.
        assert not post_deploy_source('"""One line."""\n' + code + 'note = "(post-deploy)"\n')
        assert not post_deploy_source(code + 'note = """\nbenchdog:phase post\n"""\n')
        for path in FIXTURES.glob("alembic_*/expected/alembic/versions/*.py"):
            assert post_deploy_source(path.read_text()) is path.stem.endswith("_contract")


def run(code: str) -> None:
    subprocess.run([sys.executable, "-c", code], check=True)


def test_the_core_and_the_django_runtime_do_not_import_sqlalchemy() -> None:
    run(
        "import sys, benchdog_migrate, benchdog_migrate.runtime.admin\n"
        "import benchdog_migrate.runtime.commands\n"
        "names = {name.split('.')[0] for name in sys.modules}\n"
        "assert not names & {'sqlalchemy', 'alembic', 'django', 'celery'}"
    )


def test_the_sqlalchemy_runtime_does_not_import_django_or_alembic() -> None:
    run(
        "import sys, benchdog_migrate.sqlalchemy, benchdog_migrate.sqlalchemy.cli\n"
        "names = {name.split('.')[0] for name in sys.modules}\n"
        "assert not names & {'alembic', 'django', 'celery'}"
    )
