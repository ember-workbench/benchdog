"""The state of one process: the manifests, the phase cache and the shadow counters."""

import logging
import os
import random
import threading
import time
import zlib
from collections.abc import Callable, Mapping
from datetime import UTC, date, datetime
from decimal import Decimal
from pathlib import Path
from typing import Any, Final, TypeVar, cast

from .. import behaviour, compare_values
from ..types import Behaviour
from .db import Db
from .errors import MigrateError
from .ledger import Ledger, utc_time
from .manifest import Manifest

TERMINAL: Final = ("closed", "rolled_back")
PLANNED: Final[Mapping[str, Any]] = {"phase": "planned", "status": "active", "read_percent": 0}
FLUSH_COUNT: Final = 100
FLUSH_SECONDS: Final = 5

_T = TypeVar("_T")


class Config:
    """The settings of the runtime. The `configure` function of each framework layer sets them.

    manifest_dir: the directory of the *.lock.json files.
    service, build: the name and the build of this process, for the writer rows.
    cache_ttl: how long, in seconds, a process keeps the phase of a migration.
    writer_ttl: how long, in seconds, a writer row counts as a live process.
    heartbeat_every: the seconds from one heartbeat to the next.
    signals: a callable. It gets the manifest and gives the throttle signals of SPEC backfill.
    variant: a callable. It gets (manifest, state, key) and gives "old", "shadow", "new" or None.
    on_shadow: a callable. It gets (id, compared, mismatches) after each batch of shadow reads.
        Use it to send the mismatch count to Benchdog Observe.
    clock: a callable that gives the time now.

    The admin API uses these settings:

    authenticate: a callable. It gets the request and gives the user as a mapping with an
        "id", or None. With no callable, the admin API answers 401.
    role_for: a callable. It gets (user, environment) and gives "viewer", "editor", "approver",
        "admin" or None. With no callable, a user has no role.
    environment: the environment of this app, for `role_for`.
    enqueue: a callable. It gets the id of a migration and starts its backfill on the job
        system of the host, for example `benchdog_migrate.celery.backfill.delay`.
    """

    def __init__(self) -> None:
        self.manifest_dir: str | Path | None = None
        self.service = "app"
        self.build = os.environ.get("BENCHDOG_BUILD") or "dev"
        self.cache_ttl: float = 5
        self.writer_ttl: float = 90
        self.heartbeat_every: float = 30
        self.signals: Callable[[Manifest], Mapping[str, Any] | None] | None = None
        self.variant: Callable[[Manifest, Mapping[str, Any], Any], str | None] | None = None
        self.on_shadow: Callable[[str, int, int], Any] | None = None
        self.authenticate: Callable[[Any], Mapping[str, Any] | None] | None = None
        self.role_for: Callable[[Mapping[str, Any], str], str | None] | None = None
        self.environment = "production"
        self.enqueue: Callable[[str], Any] | None = None
        self.clock: Callable[[], datetime] = lambda: datetime.now(UTC)
        self.logger: logging.Logger | None = logging.getLogger("benchdog_migrate")


class Runtime:
    """The runtime of one process. Each framework layer has a class that extends it."""

    # The name of the command of the framework layer, for the messages.
    command = "benchdog_migrate"
    # What an app with no job system runs to start the backfill.
    backfill_command = "python manage.py benchdog_migrate backfill"

    def __init__(self, config: Config | None = None) -> None:
        self.config = config or Config()
        self.manifests: dict[str, Manifest] = {}
        self.db: Db = self.database()
        self.ledger = Ledger(self.db, clock=lambda: self.config.clock())
        self._cache: dict[str, tuple[float, Mapping[str, Any]]] = {}
        self._shadow: dict[str, list[int]] = {}
        self._shadow_at = time.monotonic()
        self._lock = threading.Lock()
        self._installed = False
        self._heartbeat: threading.Thread | None = None
        self._stop = threading.Event()

    def database(self) -> Db:
        """The database of the app. The framework layer makes it."""
        raise NotImplementedError

    def hooks_installed(self, manifest: Manifest) -> bool:
        """True when this process does the dual write of the manifest."""
        raise NotImplementedError

    def cleanup_deployed(self, manifest: Manifest) -> bool:
        """True when the code of the app does not have the old columns of the manifest."""
        raise NotImplementedError

    def register(self, manifest: Manifest) -> Manifest:
        self.manifests[manifest.id] = manifest
        return manifest

    def load_manifests(self, directory: str | Path | None = None) -> list[Manifest]:
        directory = directory or self.config.manifest_dir
        if directory is None or not Path(directory).is_dir():
            return []
        return [self.register(manifest) for manifest in Manifest.load_dir(directory)]

    def manifest(self, id: str) -> Manifest:
        try:
            return self.manifests[str(id)]
        except KeyError:
            raise MigrateError(
                f"No manifest for the migration {id}. Run `benchdog migrate compile`."
            ) from None

    def state(self, id: str) -> Mapping[str, Any]:
        """The phase, the status and the read percent of a migration, from the cache.

        A migration that is not in the ledger is in the planned phase: the app uses only the
        old side.
        """
        with self._lock:
            entry = self._cache.get(str(id))
        if entry and time.monotonic() - entry[0] < self.config.cache_ttl:
            return entry[1]
        return self.fresh_state(id)

    def fresh_state(self, id: str) -> Mapping[str, Any]:
        row = self.ledger.find(id) if self._ledger_installed() else None
        state: Mapping[str, Any] = PLANNED
        if row:
            state = {
                "phase": row["phase"],
                "status": row["status"],
                "read_percent": int(row["read_percent"]),
            }
        with self._lock:
            self._cache[str(id)] = (time.monotonic(), state)
        return state

    def expire(self, id: str | None = None) -> None:
        with self._lock:
            if id is None:
                self._cache.clear()
            else:
                self._cache.pop(str(id), None)

    def mode(self, id: str, key: Any = None) -> Behaviour:
        """What the app does now for a migration: the write mode, the authority, the read mode."""
        state = self.state(id)
        variant = self.variant(self.manifest(id), state, key)
        return behaviour(state["phase"], state["status"], variant)

    def variant(self, manifest: Manifest, state: Mapping[str, Any], key: Any) -> str | None:
        if self.config.variant:
            return self.config.variant(manifest, state, key)
        phase = state["phase"]
        if phase == "verifying":
            return "shadow"
        if phase == "reads_ramping":
            return "new" if self.bucket(manifest.id, key) < state["read_percent"] else "shadow"
        if phase in ("cut_over", "soaking"):
            return "new"
        return None

    def bucket(self, id: str, key: Any) -> int:
        """A number from 0 to 99 for a key. A key is in the same bucket each time."""
        if key is None:
            return random.randrange(100)
        return zlib.crc32(f"{id}:{key}".encode()) % 100

    def read(self, id: str, *, old: Callable[[], _T], new: Callable[[], _T], key: Any = None) -> _T:
        """Reads a value. `old` and `new` are callables that read each side.

        In the shadow mode the app gets the old value, and the runtime compares it with the new
        value.
        """
        read = self.mode(id, key)["read"]
        if read == "new":
            return new()
        value = old()
        if read == "shadow":
            self._shadow_compare(id, value, new)
        return value

    def flush_shadow(self) -> None:
        with self._lock:
            counts = self._shadow
            self._shadow = {}
            self._shadow_at = time.monotonic()
        for id, (compared, mismatches) in counts.items():
            self.ledger.bump(
                id, kind="shadow", direction="forward", compared=compared, mismatches=mismatches
            )
            if self.config.on_shadow:
                self.config.on_shadow(id, compared, mismatches)

    def heartbeat(self) -> None:
        """Tells the ledger that this process is live, for each migration that did not end."""
        if not self._ledger_installed():
            return
        for row in self.ledger.all():
            if row["phase"] in TERMINAL:
                continue
            manifest = self.manifests.get(row["id"])
            ready = (
                manifest is not None
                and manifest.plan_hash == row["plan_hash"]
                and self.hooks_installed(manifest)
            )
            self.ledger.heartbeat(row["id"], self.config.service, self.config.build, ready=ready)
        self.flush_shadow()
        self.guard_reads()

    def guard_reads(self) -> None:
        """Runs the guard of the reads for each migration that this process has."""
        from .control import Control

        for manifest in list(self.manifests.values()):
            if self.ledger.find(manifest.id):
                Control(self, manifest).guard_reads()

    def auto_advance(self) -> list[dict[str, Any]]:
        """Automation takes the next edge of each migration, when the phase machine permits it.

        It gives the result of each edge that it took. After the contract migration removed
        the old columns, this moves the phase from cleanup_merged to contracted.
        """
        from .control import Control

        moved = []
        for manifest in list(self.manifests.values()):
            row = self.ledger.find(manifest.id)
            if row is None or row["phase"] in TERMINAL or row["status"] != "active":
                continue
            result = Control(self, manifest).auto_advance()
            if result is not None:
                moved.append({"id": manifest.id, **result})
        return moved

    def tick(self, writer: bool = True) -> list[dict[str, Any]]:
        """One round of the automation: the heartbeat, the read guard and the automatic edges.

        It gives the edges that automation took. A process that is not a writer of the app
        gives `writer=False`: it then writes no writer row.
        """
        if not self._ledger_installed():
            return []
        if writer:
            self.heartbeat()
        else:
            self.guard_reads()
        self.expire()
        return self.auto_advance()

    def beat(self) -> None:
        """The work of the heartbeat thread, each `heartbeat_every` seconds."""
        self.heartbeat()

    def start_heartbeat(self) -> threading.Thread:
        """Starts the thread that sends a heartbeat each `heartbeat_every` seconds."""
        with self._lock:
            if self._heartbeat is None:
                self._heartbeat = threading.Thread(
                    target=self._beat, name="benchdog-migrate-heartbeat", daemon=True
                )
                self._heartbeat.start()
            return self._heartbeat

    def stop_heartbeat(self) -> None:
        self._stop.set()

    def signals(self, manifest: Manifest) -> dict[str, Any]:
        base = database_signals(self.db)
        if self.config.signals:
            base.update(self.config.signals(manifest) or {})
        return base

    def _ledger_installed(self) -> bool:
        if not self._installed:
            self._installed = self.ledger.installed()
        return self._installed

    def _beat(self) -> None:
        while not self._stop.is_set():
            try:
                self.beat()
            except Exception as error:
                if self.config.logger:
                    self.config.logger.warning("Benchdog Migrate: the heartbeat failed: %s", error)
            finally:
                # The thread does not keep a connection open from one heartbeat to the next.
                self.db.close()
            self._stop.wait(self.config.heartbeat_every)

    def _shadow_compare(self, id: str, value: Any, new: Callable[[], Any]) -> None:
        try:
            match = compare_values(plain(value), plain(new()), self.manifest(id).compare)
        except Exception:
            match = False
        with self._lock:
            counts = self._shadow.setdefault(str(id), [0, 0])
            counts[0] += 1
            if not match:
                counts[1] += 1
            total = sum(item[0] for item in self._shadow.values())
            flush = total >= FLUSH_COUNT or time.monotonic() - self._shadow_at >= FLUSH_SECONDS
        if flush:
            self.flush_shadow()


def plain(value: Any) -> Any:
    """A JSON value. The compare rules read JSON values."""
    if value is None or isinstance(value, str | bool | int | float):
        return value
    if isinstance(value, Mapping):
        return {str(key): plain(item) for key, item in value.items()}
    if isinstance(value, list | tuple):
        return [plain(item) for item in value]
    if isinstance(value, datetime):
        return cast(datetime, utc_time(value)).strftime("%Y-%m-%dT%H:%M:%S.%fZ")
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, Decimal):
        return int(value) if value == value.to_integral_value() else float(value)
    return str(value)


def database_signals(db: Db) -> dict[str, Any]:
    """The throttle signals that the database gives."""
    if not db.postgres:
        return {}
    try:
        # The savepoint keeps an open transaction usable when a query fails.
        with db.transaction():
            lag = db.value(
                "SELECT max(extract(epoch FROM replay_lag) * 1000) FROM pg_stat_replication"
            )
            waits = db.value("SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock'")
            # The load is the part of the connection limit that runs a statement now.
            load = db.value(
                "SELECT (SELECT count(*) FROM pg_stat_activity WHERE state = 'active')::float8 / "
                "current_setting('max_connections')::float8"
            )
    except Exception:
        return {}
    signals: dict[str, Any] = {"lockWaits": int(waits)}
    if lag is not None:
        signals["replicationLagMs"] = float(lag)
    if load is not None:
        signals["load"] = float(load)
    return signals
