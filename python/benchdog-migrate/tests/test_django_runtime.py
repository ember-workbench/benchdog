"""The runtime on PostgreSQL, with the files of the compiler."""

import json
import time
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from io import StringIO
from typing import Any

import pytest
from apps.accounts.models import User
from conftest import GOLDEN, SCHEMA, URL
from django.core.management import call_command
from django.core.management.base import CommandError
from django.db import connection
from django.db.migrations.recorder import MigrationRecorder
from django.db.models.functions import Upper
from shop.models import Customer

from benchdog_migrate import PHASES
from benchdog_migrate.django import (
    AUTOMATION,
    Control,
    Manifest,
    MigrateError,
    Refused,
    Runtime,
    backfill_runner,
    configure,
    control,
    guard,
    mode_of,
    read,
    reset_runtime,
    verifier,
)

pytestmark = pytest.mark.skipif(not URL, reason="BENCHDOG_TEST_POSTGRES_URL is not set")

ANA = {"kind": "person", "id": "ana"}
HOUR = timedelta(hours=1)
SPLIT = "django_split_customer_name"
EMAIL = "django_normalize_email"
SPLIT_EXPAND = "0002_benchdog_django_split_customer_name_expand"
SPLIT_CONTRACT = "0003_benchdog_django_split_customer_name_contract"
EMAIL_EXPAND = "0004_benchdog_django_normalize_email_expand"
EMAIL_CONTRACT = "0005_benchdog_django_normalize_email_contract"


def reset_schema() -> None:
    with connection.cursor() as cursor:
        cursor.execute(f"DROP SCHEMA IF EXISTS {SCHEMA} CASCADE")
        cursor.execute(f"CREATE SCHEMA {SCHEMA}")


def migrate(*target: str, database: str = "default") -> None:
    """Runs the migrations of the test project and of the compiler, up to a target."""
    call_command("migrate", *target, verbosity=0, interactive=False, database=database)


def applied() -> set[tuple[str, str]]:
    return set(MigrationRecorder(connection).applied_migrations())


@pytest.fixture(autouse=True)
def database() -> Iterator[None]:
    reset_schema()
    migrate("shop", "0001_initial")
    migrate("accounts", "0003_user_locale")
    migrate("benchdog_migrate")
    yield
    reset_runtime()


@pytest.fixture
def offset() -> dict[str, int]:
    """The seconds that a test adds to the clock."""
    return {"seconds": 0}


def manifest(id: str, **changes: dict[str, Any]) -> Manifest:
    """The manifest of a golden plan, with the changes of a test."""
    path = GOLDEN / id / "expected" / "benchdog" / "migrate" / f"{id}.lock.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    for key, value in changes.items():
        data[key] = {**data[key], **value}
    return Manifest(data)


def start(plan: Manifest, offset: dict[str, int]) -> Runtime:
    """A runtime with a clock that the test moves, and no phase cache."""
    reset_runtime()
    runtime = configure(
        cache_ttl=0,
        clock=lambda: datetime.now(UTC) + timedelta(seconds=offset["seconds"]),
        build="b1",
    )
    runtime.register(plan)
    runtime.install_models()
    return runtime


def no_sleep(ms: float) -> None:
    pass


def cli(*args: str) -> tuple[int, str]:
    out = StringIO()
    try:
        call_command("benchdog_migrate", *args, stdout=out)
    except SystemExit as error:
        return int(str(error.code)), out.getvalue()
    except CommandError as error:
        return error.returncode, out.getvalue() + str(error)
    return 0, out.getvalue()


def deploy(*args: str) -> str:
    out = StringIO()
    call_command("benchdog_deploy", *args, stdout=out)
    return out.getvalue()


@contextmanager
def refused(code: str, missing: tuple[str, ...] = ()) -> Iterator[None]:
    with pytest.raises(Refused) as caught:
        yield
    assert caught.value.code == code
    assert set(missing) <= set(caught.value.missing)


def phase(runtime: Runtime, id: str) -> tuple[str, str]:
    row = runtime.ledger.find(id)
    assert row is not None
    return row["phase"], row["status"]


@contextmanager
def without_field(model: Any, name: str) -> Iterator[None]:
    """The model as the cleanup deploy has it: with no field for an old column."""
    field = model._meta.get_field(name)
    model._meta.local_fields.remove(field)
    model._meta._expire_cache()
    try:
        yield
    finally:
        model._meta.add_field(field)


class TestSplitCustomerName:
    """A hook forward, an expression in reverse."""

    @pytest.fixture
    def plan(self) -> Manifest:
        return manifest(SPLIT, backfill={"batch": 100, "sleepMs": 0}, policy={"minSamples": 3})

    @pytest.fixture
    def runtime(self, plan: Manifest, offset: dict[str, int]) -> Runtime:
        return start(plan, offset)

    def insert(self, runtime: Runtime, *names: str) -> None:
        """Adds rows before the expand, when the table does not have the columns of the model."""
        for name in names:
            runtime.db.exec("INSERT INTO shop_customer (name) VALUES (%s)", [name])

    def to_backfilling(self, runtime: Runtime, steps: Control) -> None:
        steps.register(ANA)
        migrate("shop", SPLIT_EXPAND)
        runtime.heartbeat()
        for _ in range(3):
            steps.advance(ANA)

    def test_it_goes_from_planned_to_closed(
        self, runtime: Runtime, plan: Manifest, offset: dict[str, int]
    ) -> None:
        steps = control(SPLIT)
        runtime.db.exec(
            "INSERT INTO shop_customer (name) "
            "SELECT 'First' || n || ' Last' || n FROM generate_series(1, 250) AS n"
        )
        assert cli("plan")[0] == 0
        assert phase(runtime, SPLIT) == ("planned", "active")

        # Expand.
        with refused("gate_failed", ("expand_applied",)):
            steps.advance(ANA)
        migrate("shop", SPLIT_EXPAND)
        steps.advance(ANA)
        old = Customer.objects.create(name="Old Only")
        old.refresh_from_db()
        assert old.first_name is None

        # Dual write: the gate needs a live writer that has the hooks.
        with refused("gate_failed", ("writers_ready",)):
            steps.advance(ANA)
        with refused("person_required"):
            steps.advance(AUTOMATION)
        runtime.heartbeat()
        steps.advance(ANA)
        ada = Customer.objects.create(name="Ada Lovelace")
        ada.refresh_from_db()
        assert (ada.first_name, ada.last_name) == ("Ada", "Lovelace")
        ada.name = "Ada King"
        ada.save()
        ada.refresh_from_db()
        assert ada.last_name == "King"
        ada.name = "Ada Byron"
        ada.save(update_fields=["name"])
        ada.refresh_from_db()
        assert ada.last_name == "Byron"

        # The writes that do not run the hooks.
        Customer.objects.filter(id=ada.id).update(name="Grace Hopper")
        ada.refresh_from_db()
        assert ada.first_name == "Grace"
        ada.name = "Mary Shelley"
        Customer.objects.bulk_update([ada], ["name"])
        ada.refresh_from_db()
        assert ada.last_name == "Shelley"
        Customer.objects.bulk_create([Customer(name="Bulk Insert")])
        assert Customer.objects.get(name="Bulk Insert").last_name == "Insert"

        # Backfill.
        steps.advance(ANA)
        assert backfill_runner(SPLIT, sleeper=no_sleep).run(max_batches=1) == "budget"
        assert Customer.objects.filter(first_name=None).count() > 100
        assert backfill_runner(SPLIT, sleeper=no_sleep).run() == "done"
        assert phase(runtime, SPLIT) == ("backfilled", "active")
        assert Customer.objects.filter(first_name=None).count() == 0
        old.refresh_from_db()
        assert old.last_name == "Only"
        job = runtime.ledger.job(SPLIT, "backfill")
        assert job is not None
        assert (job["status"], job["rows_done"], job["rows_total"]) == ("succeeded", 253, 253)

        # Verify: shadow reads and the offline checks.
        steps.advance(ANA)
        row = runtime.ledger.find(SPLIT)
        assert row is not None and row["finalized_by"] == "ana"
        with refused("gate_failed", ("invariants_passed", "full_diff_passed", "shadow_mismatches")):
            steps.advance(ANA)
        for _ in range(4):
            value = read(
                SPLIT,
                key=ada.id,
                old=lambda: ada.name,
                new=lambda: f"{ada.first_name} {ada.last_name}",
            )
            assert value == "Mary Shelley"
        runtime.flush_shadow()
        assert steps.facts()["shadow"] == {"compared": 4, "mismatches": 0}
        assert cli("verify", SPLIT) == (
            0,
            "invariant invariant1: 0 mismatches in 253 rows\n"
            "full_diff forward: 0 mismatches in 253 rows\n",
        )

        # Ramp and cut over. The cut over needs a second person.
        steps.advance(ANA)
        assert mode_of(SPLIT, key=1)["read"] == "shadow"
        with refused("gate_failed", ("reads_at_100",)):
            steps.advance(ANA, approval="ben")
        steps.ramp(100, ANA)
        assert mode_of(SPLIT, key=1)["read"] == "new"
        with refused("approval_required"):
            steps.advance(ANA)
        with refused("self_approval"):
            steps.advance(ANA, approval="ana")
        steps.advance(ANA, approval="ben")
        assert mode_of(SPLIT) == {
            "write": "both",
            "authority": "new",
            "read": "new",
            "backfill": False,
        }

        # The new side has the authority: the reverse dual write keeps the old column.
        ada.first_name = "Emmy"
        ada.last_name = "Noether"
        ada.save()
        assert ada.name == "Emmy Noether"
        ada.refresh_from_db()
        assert ada.name == "Emmy Noether"
        assert steps.auto_advance() is None
        assert cli("verify", SPLIT, "--direction", "reverse")[0] == 0
        moved = steps.auto_advance()
        assert moved is not None and moved["phase"] == "soaking"

        # Soak, then the cleanup.
        attest = {"referenceCount": 0}
        with refused("gate_failed", ("soak_elapsed", "reverse_mismatches", "cleanup_deployed")):
            steps.advance(ANA, approval="ben", attest=attest)
        offset["seconds"] = 25 * 3600
        verifier(SPLIT).run("reverse")
        with without_field(Customer, "name"):
            with pytest.raises(MigrateError, match="soaking"):
                guard(SPLIT, phase="cleanup_merged", plan_hash=plan.plan_hash)
            # The contract migration of the compiler has the guard. It stops before the drop.
            with pytest.raises(MigrateError, match="soaking"):
                migrate("shop")
            assert "name" in runtime.db.columns("shop_customer")
            steps.advance(ANA, approval="ben", attest=attest)
            mode = mode_of(SPLIT)
            assert (mode["write"], mode["read"]) == ("new", "new")

            # Contract: the generated migration has the ledger guard, and it moves the phase.
            migrate("shop")
            assert "name" not in runtime.db.columns("shop_customer")
            assert ("shop", SPLIT_CONTRACT) in applied()
            assert phase(runtime, SPLIT) == ("contracted", "active")
            assert cli("advance", SPLIT, "--automation") == (
                1,
                "Refused: gate_failed (closed gates: flag_archived, scaffolding_removed)\n",
            )
            done = cli("advance", SPLIT, "--automation", "--flag-archived", "--scaffolding-removed")
            assert done == (0, "closed (active)\n")

        # The audit trail.
        events = runtime.ledger.events(SPLIT)
        assert sum(1 for event in events if event["action"] == "ramp") == 1
        moves = [event for event in events if event["action"] != "ramp"]
        assert [event["to_phase"] for event in moves] == ["planned", *PHASES[1:]]
        cut_over = next(event for event in moves if event["to_phase"] == "cut_over")
        assert cut_over["approved_by"] == "ben"
        assert runtime.ledger.events_valid(SPLIT)
        code, out = cli("events", SPLIT)
        assert code == 0 and out.endswith("The audit trail is whole.\n")
        runtime.db.exec(
            "UPDATE benchdog_migration_events SET actor_id = 'eve' WHERE to_phase = 'cut_over'"
        )
        assert not runtime.ledger.events_valid(SPLIT)
        assert cli("events", SPLIT)[1].endswith("The audit trail does NOT match its hashes.\n")
        code, out = cli("status", SPLIT, "--json")
        assert code == 0
        assert json.loads(out)["migration"]["phase"] == "closed"

    def test_the_command_gives_the_code_of_an_error(self, runtime: Runtime) -> None:
        assert cli("status", SPLIT) == (
            2,
            f"The migration {SPLIT} is not in the ledger. Run `benchdog_migrate plan`.",
        )
        assert cli("advance")[0] == 2
        assert cli("plan", "--actor", "ana")[0] == 0
        assert cli("ramp", SPLIT, "half")[0] == 2
        assert cli("ramp", SPLIT, "50") == (1, "Refused: not_ramping\n")
        assert cli("retreat", SPLIT)[0] == 2
        code, out = cli("status", SPLIT)
        assert code == 0
        assert "next: expanded\nclosed gates: expand_applied\n" in out
        assert cli("status")[1].split() == [SPLIT, "planned", "active", "read", "0%"]

    def test_it_stops_the_backfill_after_three_failures_and_a_person_starts_it_again(
        self, runtime: Runtime, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        steps = control(SPLIT)
        self.insert(runtime, "A B", "C D")
        self.to_backfilling(runtime, steps)

        def fail(row: dict[str, Any]) -> dict[str, Any]:
            raise RuntimeError("no")

        with monkeypatch.context() as patch:
            patch.setattr("shop.transforms.split_name", fail)
            assert backfill_runner(SPLIT, sleeper=no_sleep).run() == "failed"
        assert phase(runtime, SPLIT) == ("backfilling", "failed")
        job = runtime.ledger.job(SPLIT, "backfill")
        assert job is not None and job["last_error"] == "RuntimeError: no"
        assert Customer.objects.exclude(first_name=None).count() == 0
        with refused("person_required"):
            steps.change("retry", AUTOMATION)
        steps.change("retry", ANA)
        assert backfill_runner(SPLIT, sleeper=no_sleep).run() == "done"
        assert Customer.objects.filter(first_name=None).count() == 0

    def test_it_pauses_the_backfill_when_the_observe_guard_shows_harm(
        self, runtime: Runtime
    ) -> None:
        runtime.config.signals = lambda _: {"observeGuard": "harm"}
        steps = control(SPLIT)
        self.insert(runtime, "A B")
        self.to_backfilling(runtime, steps)
        assert backfill_runner(SPLIT, sleeper=no_sleep).run() == "paused"
        assert phase(runtime, SPLIT) == ("backfilling", "paused")
        assert backfill_runner(SPLIT).run() == "stopped"

    def test_it_does_not_count_a_writer_that_has_no_hooks_and_rolls_back(
        self, runtime: Runtime
    ) -> None:
        steps = control(SPLIT)
        steps.register(ANA)
        migrate("shop", SPLIT_EXPAND)
        steps.advance(ANA)
        runtime.ledger.heartbeat(SPLIT, "app", "b0", ready=False)
        runtime.heartbeat()
        with refused("gate_failed", ("writers_ready",)):
            steps.advance(ANA)
        steps.rollback(ANA, reason="not now")
        assert phase(runtime, SPLIT) == ("rolled_back", "active")
        customer = Customer.objects.create(name="A B")
        customer.refresh_from_db()
        assert customer.first_name is None
        with refused("terminal"):
            steps.advance(ANA)

    def test_the_heartbeat_thread_adds_the_writer_row(self, runtime: Runtime) -> None:
        control(SPLIT).register(ANA)
        runtime.config.heartbeat_every = 0.01
        thread = runtime.start_heartbeat()
        assert runtime.start_heartbeat() is thread
        try:
            deadline = time.monotonic() + 10
            while not runtime.ledger.writers(SPLIT, since=runtime.ledger.now() - HOUR):
                assert time.monotonic() < deadline
                time.sleep(0.01)
        finally:
            runtime.stop_heartbeat()
            thread.join(10)
        assert not thread.is_alive()
        writers = runtime.ledger.writers(SPLIT, since=runtime.ledger.now() - HOUR)
        assert [(row["service"], row["build"], row["dual_write_ready"]) for row in writers] == [
            ("app", "b1", True)
        ]

    def test_the_celery_task_runs_the_backfill_and_puts_the_next_run_in_the_queue(
        self, runtime: Runtime, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        from celery import Celery

        import benchdog_migrate.celery as tasks

        app = Celery("benchdog-migrate-tests")
        app.conf.task_always_eager = True
        steps = control(SPLIT)
        self.insert(runtime, *(f"First{n} Last{n}" for n in range(250)))
        self.to_backfilling(runtime, steps)
        runs = []
        run = tasks.backfill.run

        def counted(id: str) -> str:
            outcome: str = run(id)
            runs.append(outcome)
            return outcome

        # With no time, each run does one batch of 100 rows.
        monkeypatch.setattr(tasks, "BUDGET_SECONDS", 0)
        monkeypatch.setattr(tasks.backfill, "run", counted)
        assert tasks.backfill.apply(args=[SPLIT]).get() == "budget"
        assert runs == ["done", "budget", "budget", "budget"]
        assert phase(runtime, SPLIT) == ("backfilled", "active")
        assert Customer.objects.filter(first_name=None).count() == 0


class TestNormalizeEmail:
    """Expressions in both directions."""

    @pytest.fixture
    def runtime(self, offset: dict[str, int]) -> Runtime:
        runtime = start(manifest(EMAIL, policy={"shadowReads": False}), offset)
        runtime.db.exec(
            "INSERT INTO accounts_user (email, locale) "
            "VALUES (' Ana@Example.com ', 'en'), ('ben@example.com', 'en')"
        )
        steps = control(EMAIL)
        steps.register(ANA)
        migrate("accounts", EMAIL_EXPAND)
        runtime.heartbeat()
        for _ in range(2):
            steps.advance(ANA)
        return runtime

    def test_it_writes_both_sides_in_the_database_and_finds_a_row_that_breaks_an_invariant(
        self, runtime: Runtime
    ) -> None:
        steps = control(EMAIL)
        eve = User.objects.create(email=" EVE@example.com")
        assert eve.email_normalized == "eve@example.com"
        User.objects.filter(id=eve.id).update(email=Upper("email"))
        eve.refresh_from_db()
        assert (eve.email, eve.email_normalized) == (" EVE@EXAMPLE.COM", "eve@example.com")

        steps.advance(ANA)
        assert backfill_runner(EMAIL, sleeper=no_sleep).run() == "done"
        emails = User.objects.order_by("id").values_list("email_normalized", flat=True)
        assert list(emails) == ["ana@example.com", "ben@example.com", "eve@example.com"]
        steps.advance(ANA)

        bad = User.objects.create(email="N/A")
        checks = verifier(EMAIL).run()
        assert [check["mismatches"] for check in checks] == [0, 1, 0]
        assert checks[1]["sampleKeys"] == [bad.id]
        with refused("gate_failed", ("invariants_passed", "offline_mismatches")):
            steps.advance(ANA)

        # Back to the backfill: a new job, and the old checks do not count.
        bad.delete()
        steps.retreat("backfilling", ANA)
        jobs = runtime.ledger.jobs(EMAIL, "backfill")
        assert [job["status"] for job in jobs] == ["cancelled", "pending"]
        assert backfill_runner(EMAIL, sleeper=no_sleep).run() == "done"
        steps.advance(ANA)
        with refused("gate_failed", ("invariants_passed",)):
            steps.advance(ANA)
        verifier(EMAIL).run()
        steps.advance(ANA)
        assert phase(runtime, EMAIL) == ("reads_ramping", "active")

    def test_a_save_and_its_dual_write_are_one_transaction(
        self, runtime: Runtime, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        def fail(statement: Any, values: Any = None) -> int:
            raise RuntimeError("no")

        monkeypatch.setattr(runtime.db, "run_update", fail)
        with pytest.raises(RuntimeError):
            User.objects.create(email="lost@example.com")
        assert not User.objects.filter(email="lost@example.com").exists()

    def test_it_writes_the_new_side_when_the_migration_is_paused_in_the_dual_write(
        self, runtime: Runtime
    ) -> None:
        steps = control(EMAIL)
        assert phase(runtime, EMAIL) == ("dual_writing", "active")
        steps.change("pause", ANA)
        assert User.objects.create(email="X@y.z").email_normalized == "x@y.z"
        with refused("not_active"):
            steps.advance(ANA)
        steps.change("resume", ANA)
        assert phase(runtime, EMAIL) == ("dual_writing", "active")


class TestDeployPhases:
    """`benchdog_deploy` with the migrations of the compiler."""

    def test_the_pre_phase_stops_before_the_contract_migrations(self) -> None:
        reset_schema()
        out = deploy("--phase", "pre")
        assert applied() == {
            ("accounts", "0001_initial"),
            ("accounts", "0002_user_display_name"),
            ("accounts", "0003_user_locale"),
            ("accounts", EMAIL_EXPAND),
            ("benchdog_migrate", "0001_initial"),
            ("shop", "0001_initial"),
            ("shop", SPLIT_EXPAND),
        }
        assert out.splitlines() == [
            "accounts: applied 0001_initial, 0002_user_display_name, 0003_user_locale, "
            f"{EMAIL_EXPAND}",
            f"accounts: skipped {EMAIL_CONTRACT} (post-deploy)",
            "benchdog_migrate: applied 0001_initial",
            f"shop: applied 0001_initial, {SPLIT_EXPAND}",
            f"shop: skipped {SPLIT_CONTRACT} (post-deploy)",
        ]
        # The second run has no work.
        assert deploy("--phase", "pre").splitlines() == [
            f"accounts: skipped {EMAIL_CONTRACT} (post-deploy)",
            "benchdog_migrate: nothing to apply",
            f"shop: skipped {SPLIT_CONTRACT} (post-deploy)",
        ]

    def test_the_post_phase_applies_the_contract_migrations(self, offset: dict[str, int]) -> None:
        runtime = start(manifest(SPLIT), offset)
        runtime.register(manifest(EMAIL))
        deploy("--phase", "pre")
        for id in (SPLIT, EMAIL):
            control(id).register(ANA)

        # The ledger guard stops the drop: the migrations are in the planned phase.
        with pytest.raises(MigrateError, match="planned"):
            deploy("--phase", "post")
        assert "name" in runtime.db.columns("shop_customer")
        assert "email" in runtime.db.columns("accounts_user")

        runtime.db.exec("UPDATE benchdog_migrations SET phase = 'cleanup_merged'")
        assert deploy("--phase", "post").splitlines() == [
            f"accounts: applied {EMAIL_CONTRACT}",
            "benchdog_migrate: nothing to apply",
            f"shop: applied {SPLIT_CONTRACT}",
        ]
        assert {("shop", SPLIT_CONTRACT), ("accounts", EMAIL_CONTRACT)} <= applied()
        assert runtime.db.columns("shop_customer") == {"id", "first_name", "last_name"}
        assert "email" not in runtime.db.columns("accounts_user")
        assert phase(runtime, SPLIT) == ("contracted", "active")
        assert phase(runtime, EMAIL) == ("contracted", "active")
