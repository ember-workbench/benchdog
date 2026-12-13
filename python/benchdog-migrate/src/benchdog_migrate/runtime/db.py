"""The database of the app, as the runtime sees it."""

from collections.abc import Mapping, Sequence
from contextlib import AbstractContextManager
from datetime import UTC, date, datetime
from typing import Any, Protocol

from .manifest import Row, Statement


class Db(Protocol):
    """Runs SQL on one database of the app. Each framework layer has a class for it.

    The ledger SQL of this package uses `%s` for each parameter: `select`, `value` and `exec`
    get that form. `run` and `run_update` get a statement of a manifest, in the form that the
    compiler wrote for the driver. The engine is PostgreSQL, MySQL or SQLite.
    """

    @property
    def vendor(self) -> str:
        """The engine: "postgresql", "mysql" or "sqlite"."""

    @property
    def postgres(self) -> bool: ...

    @property
    def integrity_errors(self) -> tuple[type[BaseException], ...]:
        """The errors that the driver raises for a row that breaks a unique index."""

    def quote(self, name: str) -> str:
        """A column name, with the quotes of the engine."""

    def script(self, sql: str) -> None:
        """Runs a statement that has no parameters, as it is. The sync triggers use it."""

    def select(self, sql: str, binds: Sequence[Any] = ()) -> list[Row]:
        """Rows as dicts with string keys."""

    def value(self, sql: str, binds: Sequence[Any] = ()) -> Any: ...

    def exec(self, sql: str, binds: Sequence[Any] = ()) -> int:
        """The number of rows that the statement changed."""

    def run(self, statement: Statement, values: Mapping[str, Any] | None = None) -> list[Row]:
        """Runs a statement of a manifest. `values` has a value for each parameter name."""

    def run_update(self, statement: Statement, values: Mapping[str, Any] | None = None) -> int: ...

    def transaction(self) -> AbstractContextManager[Any]:
        """A transaction, or a savepoint when a transaction is open."""

    def has_table(self, name: str) -> bool: ...

    def columns(self, table: str) -> set[str]:
        """The names of the columns of a table. A table that is not there has no columns."""

    def close(self) -> None:
        """Closes the connection of this thread."""


def statement_binds(statement: Statement, values: Mapping[str, Any] | None) -> list[Any]:
    """The values of the parameters of a manifest statement, in the order of the statement."""
    return [(values or {})[name] for name in statement["binds"]]


def naive_bind(value: date, vendor: str) -> Any:
    """A date or a time for an engine without time zones: a UTC time with no zone.

    The ledger holds UTC.
    """
    if not isinstance(value, datetime):
        return value.isoformat() if vendor == "sqlite" else value
    naive = value if value.tzinfo is None else value.astimezone(UTC).replace(tzinfo=None)
    # SQLite holds a time as text. The text has the same form each time, so it sorts.
    return naive.strftime("%Y-%m-%d %H:%M:%S.%f") if vendor == "sqlite" else naive
