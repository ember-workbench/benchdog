"""The runtime of Benchdog Migrate for SQLAlchemy and Alembic.

The core (`import benchdog_migrate`) has no dependencies. This package needs SQLAlchemy 2.
Call `configure(engine=...)` when the app starts.
"""

from collections.abc import Callable, Iterable, Mapping
from pathlib import Path
from typing import Any, TypeVar

from sqlalchemy import create_engine

from ..runtime import admin
from ..runtime.backfill import BackfillRunner
from ..runtime.control import AUTOMATION, Control
from ..runtime.errors import MigrateError, Refused
from ..runtime.manifest import Manifest
from ..runtime.verify import Verifier
from ..types import Behaviour
from . import hooks
from .db import Db, engine_url
from .runtime import Config, Runtime

__all__ = [
    "AUTOMATION",
    "BackfillRunner",
    "Config",
    "Control",
    "Db",
    "Manifest",
    "MigrateError",
    "Refused",
    "Runtime",
    "Verifier",
    "admin_api",
    "backfill_runner",
    "configure",
    "control",
    "dual_write",
    "engine_url",
    "install",
    "mode_of",
    "read",
    "ready",
    "reset_runtime",
    "runtime",
    "tick",
    "verifier",
    "wsgi_app",
]

_T = TypeVar("_T")
_runtime: Runtime | None = None


def runtime() -> Runtime:
    """The runtime of this process."""
    global _runtime
    if _runtime is None:
        _runtime = Runtime()
    return _runtime


def configure(
    *, engine: Any = None, manifests_dir: str | Path | None = None, **settings: Any
) -> Runtime:
    """Changes the settings of the runtime, and loads the manifests. `Config` has the names.

    engine: a SQLAlchemy `Engine`, or a database URL.
    manifests_dir: the directory of the *.lock.json files, for example `benchdog/migrate`.
    """
    current = runtime()
    config = current.config
    for name, value in settings.items():
        if name.startswith("_") or not hasattr(config, name):
            raise MigrateError(f"Benchdog Migrate has no setting {name}.")
        setattr(config, name, value)
    if engine is not None:
        config.engine = create_engine(engine_url(engine)) if isinstance(engine, str) else engine
        for manifest in current.manifests.values():
            current.check(manifest)
    if manifests_dir is not None:
        config.manifest_dir = manifests_dir
    if engine is not None or manifests_dir is not None:
        current.load_manifests()
    return current


def reset_runtime() -> None:
    """Removes the runtime of this process. The tests use it."""
    global _runtime
    if _runtime is not None:
        _runtime.stop_heartbeat()
    _runtime = None
    hooks.reset()


def control(id: str) -> Control:
    return Control(runtime(), runtime().manifest(id))


def backfill_runner(id: str, **options: Any) -> BackfillRunner:
    return BackfillRunner(runtime(), runtime().manifest(id), **options)


def verifier(id: str) -> Verifier:
    return Verifier(runtime(), runtime().manifest(id))


def mode_of(id: str, key: Any = None) -> Behaviour:
    """What the app does now: {"write": , "authority": , "read": , "backfill": }."""
    return runtime().mode(id, key)


def read(id: str, *, old: Callable[[], _T], new: Callable[[], _T], key: Any = None) -> _T:
    """Reads a value from the side that the phase selects.

    read("split_customer_name", key=customer.id,
         old=lambda: customer.name, new=lambda: customer.full_name)
    """
    return runtime().read(id, old=old, new=new, key=key)


def install(model: type, id: str) -> None:
    """Adds the dual write of a migration to the flush events of a mapped class.

    Call it one time, after `configure`. In a dual-write phase, each flush of a record of the
    class writes the two sides, in the transaction of the session. With sync triggers
    (`mode: trigger`) the events do no work, and the class is for the cleanup gate only.
    """
    hooks.install(runtime(), runtime().manifest(id), model)


def ready(id: str) -> None:
    """Tells the runtime that the app calls `dual_write` after each write of the migration.

    An app that has no mapped class for the table calls it one time, after `configure`.
    """
    hooks.declare(runtime().manifest(id))


def dual_write(connection: Any, id: str, *keys: Any) -> int:
    """Makes the two sides of the rows of the keys equal, in a dual-write phase.

    `connection` is the `Session` or the `Connection` that wrote the rows. The statements
    join its transaction. Call it after a write that does not go through the flush events:
    SQLAlchemy Core, raw SQL, or a bulk statement of the ORM. It gives the number of keys
    that it wrote. In each other phase, and with sync triggers, it does nothing and gives 0.
    """
    return hooks.dual_write(runtime(), runtime().manifest(id), connection, list(keys))


def tick() -> list[dict[str, Any]]:
    """One round of the automation. Call it on a timer, or run `benchdog-migrate tick`.

    It writes the writer rows, runs the read guard and takes the automatic edges. After the
    contract migration removed the old columns, it moves the phase from cleanup_merged to
    contracted. It gives the edges that it took.
    """
    return runtime().tick()


def admin_api(request: Mapping[str, Any]) -> dict[str, Any]:
    """The admin API, for a host with no Django.

    The request is {"method": , "path": , "headers": , "body": }. The path starts at the root
    of the API, for example `/migrations`. The answer is {"status": , "headers": , "body": }.
    The body of the answer is JSON text.
    """
    return admin.AdminApi(runtime).handle(request)


def wsgi_app(
    prefix: str = "",
) -> Callable[[Mapping[str, Any], Callable[..., Any]], Iterable[bytes]]:
    """The admin API as a WSGI app. Mount it at `benchdog/api/migrate`."""
    return admin.wsgi_app(admin.AdminApi(runtime), prefix)
