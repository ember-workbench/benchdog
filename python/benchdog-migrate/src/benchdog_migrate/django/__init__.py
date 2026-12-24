"""The runtime of Benchdog Migrate for Django.

The core (`import benchdog_migrate`) has no dependencies. This package needs Django. Add
`benchdog_migrate.django` to `INSTALLED_APPS`.
"""

from collections.abc import Callable
from typing import Any, TypeVar

from ..types import Behaviour
from .backfill import BackfillRunner
from .control import AUTOMATION, Control
from .errors import MigrateError, Refused
from .manifest import Manifest
from .runtime import Config, Runtime
from .verify import Verifier

__all__ = [
    "AUTOMATION",
    "BackfillRunner",
    "Config",
    "Control",
    "Manifest",
    "MigrateError",
    "Refused",
    "Runtime",
    "Verifier",
    "backfill_runner",
    "configure",
    "contracted",
    "control",
    "guard",
    "mode_of",
    "read",
    "reset_runtime",
    "runtime",
    "verifier",
]

_T = TypeVar("_T")
_runtime: Runtime | None = None


def runtime() -> Runtime:
    """The runtime of this process."""
    global _runtime
    if _runtime is None:
        _runtime = Runtime()
    return _runtime


def configure(**settings: Any) -> Runtime:
    """Changes the settings of the runtime. `Config` has the names."""
    config = runtime().config
    for name, value in settings.items():
        if name.startswith("_") or not hasattr(config, name):
            raise MigrateError(f"Benchdog Migrate has no setting {name}.")
        setattr(config, name, value)
    return runtime()


def reset_runtime() -> None:
    """Removes the runtime of this process. The tests use it."""
    from . import hooks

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

    read("split_customer_name", key=customer.pk,
         old=lambda: customer.name, new=lambda: customer.full_name)
    """
    return runtime().read(id, old=old, new=new, key=key)


def guard(id: str, *, phase: str, plan_hash: str) -> bool:
    """The ledger guard of a contract migration. It stops a drop that the phase does not permit."""
    row = runtime().ledger.find(id)
    if row is None:
        raise MigrateError(
            f"Benchdog Migrate: {id} is not in the ledger. Do not drop the old columns."
        )
    if row["phase"] != phase or row["status"] != "active":
        raise MigrateError(
            f"Benchdog Migrate: {id} is in the phase {row['phase']} ({row['status']}). "
            f"The contract needs the phase {phase}."
        )
    if row["plan_hash"] != plan_hash:
        raise MigrateError(
            f"Benchdog Migrate: the contract migration of {id} is not from the plan in the ledger."
        )
    return True


def contracted(id: str) -> dict[str, Any]:
    """The end of a contract migration: the phase goes to contracted."""
    runtime().expire(id)
    result = control(id).auto_advance()
    if result is None:
        raise MigrateError(f"Benchdog Migrate: {id} did not go to the contracted phase.")
    return result
