"""The ledger: the tables in the app database that hold the state of each migration."""

import hashlib
import json
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime
from typing import Any

from .db import Db
from .manifest import Manifest, Row

MIGRATIONS = "benchdog_migrations"
JOBS = "benchdog_migration_jobs"
CHECKS = "benchdog_migration_checks"
COUNTERS = "benchdog_migration_counters"
WRITERS = "benchdog_migration_writers"
EVENTS = "benchdog_migration_events"

_INSERT_ATTEMPTS = 3


@dataclass(frozen=True)
class _Step:
    """What the audit event of a change records: the action, the actor and why."""

    action: str
    actor: Mapping[str, Any]
    reason: str | None = None
    approved_by: str | None = None
    read_percent: int | None = None


def utc_time(value: Any) -> datetime | None:
    """A time of the ledger as an aware UTC time. A naive time is a UTC time."""
    if value is None:
        return None
    time = value if isinstance(value, datetime) else datetime.fromisoformat(str(value))
    return time.replace(tzinfo=UTC) if time.tzinfo is None else time.astimezone(UTC)


def _iso(value: Any) -> str:
    time = utc_time(value)
    assert time is not None
    return time.strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def _hour(value: datetime) -> datetime:
    return datetime.fromtimestamp((int(value.timestamp()) // 3600) * 3600, tz=UTC)


def _event_hash(prev: str | None, fields: Mapping[str, Any]) -> str:
    text = json.dumps(dict(sorted(fields.items())), separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(f"{prev or ''}\n{text}".encode()).hexdigest()


class Ledger:
    """The ledger of one database. `benchdog migrate init` writes the migration of its tables."""

    def __init__(self, db: Db, clock: Callable[[], datetime] | None = None) -> None:
        self.db = db
        self._clock = clock or (lambda: datetime.now(UTC))

    def now(self) -> datetime:
        time = utc_time(self._clock())
        assert time is not None
        return time

    def installed(self) -> bool:
        return self.db.has_table(MIGRATIONS)

    def find(self, id: str) -> Row | None:
        rows = self.db.select(f"SELECT * FROM {MIGRATIONS} WHERE id = %s", [str(id)])
        return rows[0] if rows else None

    def all(self) -> list[Row]:
        return self.db.select(f"SELECT * FROM {MIGRATIONS} ORDER BY created_at, id")

    def create(self, manifest: Manifest, actor: Mapping[str, Any]) -> Row:
        """Adds a migration in the planned phase."""
        at = self.now()
        plan = [manifest.id, manifest.plan_hash, 1, manifest.shape]
        with self.db.transaction():
            self.db.exec(
                f"INSERT INTO {MIGRATIONS} (id, plan_hash, spec_version, shape, phase, status, "
                "phase_entered_at, sync_mode, flag_key, owner, deadline, read_percent, "
                "created_at, updated_at) "
                "VALUES (%s, %s, %s, %s, 'planned', 'active', %s, %s, %s, %s, %s, 0, %s, %s)",
                [*plan, at, *_plan_fields(manifest), at, at],
            )
            step = _Step("create", actor)
            self._event(manifest.id, step, (None, "planned"), (None, "active"), at)
        row = self.find(manifest.id)
        assert row is not None
        return row

    def replan(self, manifest: Manifest) -> None:
        """Writes the fields of a plan that changed before the expand."""
        self.db.exec(
            f"UPDATE {MIGRATIONS} SET plan_hash = %s, shape = %s, sync_mode = %s, flag_key = %s, "
            "owner = %s, deadline = %s, updated_at = %s WHERE id = %s",
            [manifest.plan_hash, manifest.shape, *_plan_fields(manifest), self.now(), manifest.id],
        )

    # skillsaw-exempt CQ-PARAM: Public API. A change of the parameters breaks the callers.
    def apply(
        self,
        id: str,
        *,
        action: str,
        origin: Mapping[str, Any],
        to: Mapping[str, Any],
        actor: Mapping[str, Any],
        approved_by: str | None = None,
        reason: str | None = None,
        read_percent: int | None = None,
    ) -> bool:
        """Moves a migration from one state to the next state, with an event.

        It changes nothing and gives False when another process moved the migration first.
        """
        at = self.now()
        with self.db.transaction():
            sets = ["phase = %s", "status = %s", "updated_at = %s"]
            binds: list[Any] = [to["phase"], to["status"], at]
            if to["phase"] != origin["phase"]:
                sets.append("phase_entered_at = %s")
                binds.append(at)
            if read_percent is not None:
                sets.append("read_percent = %s")
                binds.append(read_percent)
            changed = self.db.exec(
                f"UPDATE {MIGRATIONS} SET {', '.join(sets)} "
                "WHERE id = %s AND phase = %s AND status = %s",
                [*binds, str(id), origin["phase"], origin["status"]],
            )
            if changed == 0:
                return False
            self._event(
                id,
                _Step(action, actor, reason, approved_by),
                (origin["phase"], to["phase"]),
                (origin["status"], to["status"]),
                at,
            )
            return True

    def ramp(
        self, id: str, percent: int, actor: Mapping[str, Any], reason: str | None = None
    ) -> None:
        row = self.find(id)
        assert row is not None
        at = self.now()
        with self.db.transaction():
            self.db.exec(
                f"UPDATE {MIGRATIONS} SET read_percent = %s, updated_at = %s WHERE id = %s",
                [percent, at, str(id)],
            )
            step = _Step(
                "ramp", actor, reason or f"read_percent {row['read_percent']} to {percent}"
            )
            self._event(id, step, (row["phase"], row["phase"]), (row["status"], row["status"]), at)

    # skillsaw-exempt CQ-PARAM: Public API. A change of the parameters breaks the callers.
    def note(
        self,
        id: str,
        action: str,
        row: Mapping[str, Any],
        to_phase: str,
        actor: Mapping[str, Any],
        reason: str | None = None,
    ) -> None:
        """An event that does not change the phase or the status: a request or its withdrawal."""
        with self.db.transaction():
            self._event(
                id,
                _Step(action, actor, reason),
                (row["phase"], to_phase),
                (row["status"], row["status"]),
                self.now(),
            )

    def finalized_by(self, id: str, who: str | None) -> None:
        self.db.exec(
            f"UPDATE {MIGRATIONS} SET finalized_by = %s, updated_at = %s WHERE id = %s",
            [who, self.now(), str(id)],
        )

    def events(self, id: str) -> list[Row]:
        return self.db.select(
            f"SELECT * FROM {EVENTS} WHERE migration_id = %s ORDER BY id", [str(id)]
        )

    def events_valid(self, id: str) -> bool:
        """True when the hash of each event follows from the event before it."""
        prev: str | None = None
        for row in self.events(id):
            fields = {name: value for name, value in row.items() if name not in ("id", "hash")}
            fields["at"] = _iso(row["at"])
            if row["hash"] != _event_hash(prev, fields):
                return False
            prev = row["hash"]
        return True

    # --- Writers ---

    def heartbeat(self, id: str, service: str, build: str, *, ready: bool) -> None:
        keys = [str(id), service, build]
        self._upsert(
            f"UPDATE {WRITERS} SET dual_write_ready = %s, last_seen_at = %s "
            "WHERE migration_id = %s AND service = %s AND build = %s",
            f"INSERT INTO {WRITERS} (dual_write_ready, last_seen_at, migration_id, service, build) "
            "VALUES (%s, %s, %s, %s, %s)",
            [ready, self.now(), *keys],
        )

    def writers(self, id: str, *, since: datetime) -> list[Row]:
        return self.db.select(
            f"SELECT * FROM {WRITERS} WHERE migration_id = %s AND last_seen_at >= %s "
            "ORDER BY service, build",
            [str(id), since],
        )

    # --- Jobs ---

    def job(self, id: str, kind: str) -> Row | None:
        rows = self.db.select(
            f"SELECT * FROM {JOBS} WHERE migration_id = %s AND kind = %s ORDER BY id DESC LIMIT 1",
            [str(id), kind],
        )
        return rows[0] if rows else None

    def jobs(self, id: str, kind: str) -> list[Row]:
        return self.db.select(
            f"SELECT * FROM {JOBS} WHERE migration_id = %s AND kind = %s ORDER BY id",
            [str(id), kind],
        )

    def create_job(self, id: str, kind: str, *, batch_size: int) -> Row:
        self.db.exec(
            f"INSERT INTO {JOBS} (migration_id, kind, status, batch_size, rows_done, attempts, "
            "updated_at) VALUES (%s, %s, 'pending', %s, 0, 0, %s)",
            [str(id), kind, batch_size, self.now()],
        )
        job = self.job(id, kind)
        assert job is not None
        return job

    def update_job(self, job_id: int, attrs: Mapping[str, Any]) -> None:
        values = {**attrs, "updated_at": self.now()}
        # `cursor` is a reserved word of MySQL.
        sets = ", ".join(f"{self.db.quote(name)} = %s" for name in values)
        self.db.exec(
            f"UPDATE {JOBS} SET {sets} WHERE id = %s",
            [*values.values(), job_id],
        )

    def cancel_jobs(self, id: str, kind: str) -> None:
        """Stops each job of a migration that did not end. A retreat to backfilling uses it."""
        self.db.exec(
            f"UPDATE {JOBS} SET status = 'cancelled', updated_at = %s "
            "WHERE migration_id = %s AND kind = %s AND status NOT IN ('cancelled')",
            [self.now(), str(id), kind],
        )

    def retry_jobs(self, id: str) -> None:
        """Makes each failed job of a migration ready to run again."""
        self.db.exec(
            f"UPDATE {JOBS} SET status = 'pending', attempts = 0, updated_at = %s "
            "WHERE migration_id = %s AND status = 'failed'",
            [self.now(), str(id)],
        )

    # --- Checks and counters ---

    # skillsaw-exempt CQ-PARAM: Public API. A change of the parameters breaks the callers.
    def add_check(
        self,
        id: str,
        *,
        kind: str,
        direction: str,
        rows_compared: int,
        mismatches: int,
        name: str | None = None,
        sample_keys: Sequence[Any] = (),
    ) -> None:
        keys = json.dumps([str(key) for key in sample_keys[:20]])
        self.db.exec(
            f"INSERT INTO {CHECKS} (migration_id, kind, direction, name, rows_compared, "
            "mismatches, sample_keys, ran_at) VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
            [str(id), kind, direction, name, rows_compared, mismatches, keys, self.now()],
        )

    def checks(self, id: str, limit: int) -> list[Row]:
        """The newest checks of a migration."""
        return self.db.select(
            f"SELECT * FROM {CHECKS} WHERE migration_id = %s ORDER BY id DESC LIMIT {int(limit)}",
            [str(id)],
        )

    def latest_checks(
        self, id: str, *, kind: str, direction: str, since: datetime | None = None
    ) -> list[Row]:
        """The last check of each name, for a kind and a direction, at or after `since`."""
        rows = self.db.select(
            f"SELECT * FROM {CHECKS} WHERE migration_id = %s AND kind = %s AND direction = %s "
            "ORDER BY id",
            [str(id), kind, direction],
        )
        latest: dict[str | None, Row] = {}
        for row in rows:
            ran_at = utc_time(row["ran_at"])
            if since is None or (ran_at is not None and ran_at >= since):
                latest[row["name"]] = row
        return list(latest.values())

    def bump(self, id: str, *, kind: str, direction: str, compared: int, mismatches: int) -> None:
        """Adds to the counter of the current hour."""
        keys = [str(id), kind, direction, _hour(self.now())]
        self._upsert(
            f"UPDATE {COUNTERS} SET compared = compared + %s, mismatches = mismatches + %s "
            "WHERE migration_id = %s AND kind = %s AND direction = %s AND bucket_at = %s",
            f"INSERT INTO {COUNTERS} (compared, mismatches, migration_id, kind, direction, "
            "bucket_at) VALUES (%s, %s, %s, %s, %s, %s)",
            [compared, mismatches, *keys],
        )

    def reset_counters(self, id: str, kind: str) -> None:
        self.db.exec(
            f"DELETE FROM {COUNTERS} WHERE migration_id = %s AND kind = %s", [str(id), kind]
        )

    def counter(self, id: str, *, kind: str, direction: str, since: datetime) -> dict[str, int]:
        """The sum of the counters from the hour of `since`."""
        row = self.db.select(
            "SELECT COALESCE(SUM(compared), 0) AS compared, "
            f"COALESCE(SUM(mismatches), 0) AS mismatches FROM {COUNTERS} "
            "WHERE migration_id = %s AND kind = %s AND direction = %s AND bucket_at >= %s",
            [str(id), kind, direction, _hour(since)],
        )[0]
        return {"compared": int(row["compared"]), "mismatches": int(row["mismatches"])}

    def _upsert(self, update: str, insert: str, binds: Sequence[Any]) -> None:
        """Changes a row, or adds it. Another process can add the same row at the same time."""
        for attempt in range(_INSERT_ATTEMPTS):
            if self.db.exec(update, binds) > 0:
                return
            try:
                # The savepoint keeps an open transaction usable after a unique violation.
                with self.db.transaction():
                    self.db.exec(insert, binds)
                return
            except self.db.integrity_errors:
                if attempt == _INSERT_ATTEMPTS - 1:
                    raise

    def _event(
        self,
        id: str,
        step: _Step,
        phases: tuple[str | None, str],
        statuses: tuple[str | None, str],
        at: datetime,
    ) -> None:
        fields: dict[str, Any] = {
            "migration_id": str(id),
            "action": step.action,
            "from_phase": phases[0],
            "to_phase": phases[1],
            "from_status": statuses[0],
            "to_status": statuses[1],
            "actor_kind": step.actor["kind"],
            "actor_id": step.actor["id"],
            "approved_by": step.approved_by,
            "reason": step.reason,
        }
        prev = self.db.value(
            f"SELECT hash FROM {EVENTS} WHERE migration_id = %s ORDER BY id DESC LIMIT 1",
            [str(id)],
        )
        digest = _event_hash(prev, {**fields, "at": _iso(at)})
        columns = [*fields, "hash", "at"]
        self.db.exec(
            f"INSERT INTO {EVENTS} ({', '.join(columns)}) "
            f"VALUES ({', '.join('%s' for _ in columns)})",
            [*fields.values(), digest, at],
        )
        self.db.exec(
            f"UPDATE {MIGRATIONS} SET last_audit_hash = %s WHERE id = %s", [digest, str(id)]
        )


def _plan_fields(manifest: Manifest) -> list[Any]:
    """The values of sync_mode, flag_key, owner and deadline."""
    deadline = date.fromisoformat(manifest.deadline) if manifest.deadline else None
    return [manifest.sync["mode"], manifest.flag, manifest.owner, deadline]
