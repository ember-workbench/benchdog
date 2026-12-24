"""The database of the app, through a SQLAlchemy engine."""

import importlib.util
from collections.abc import Callable, Iterator, Mapping, Sequence
from contextlib import AbstractContextManager, contextmanager
from contextvars import ContextVar
from datetime import date
from typing import Any, Final

import sqlalchemy
from sqlalchemy.engine import Connection, Engine
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..runtime.db import naive_bind, statement_binds
from ..runtime.errors import MigrateError
from ..runtime.manifest import Row, Statement

# The parameter form of a manifest, for each parameter form of a driver.
PARAM_STYLES: Final[Mapping[str, str]] = {
    "format": "format",
    "pyformat": "format",
    "qmark": "question",
}
VENDORS: Final[Mapping[str, str]] = {"mariadb": "mysql"}


def engine_url(url: str) -> str:
    """A database URL for `create_engine`.

    `postgres://` becomes `postgresql://`. A URL with no driver gets the driver that the app
    has: psycopg 3 for PostgreSQL and PyMySQL for MySQL, when the default driver is not there.
    """
    scheme, separator, rest = url.partition("://")
    if not separator:
        return url
    if scheme == "postgres":
        scheme = "postgresql"
    if scheme == "postgresql" and not _has("psycopg2") and _has("psycopg"):
        scheme = "postgresql+psycopg"
    if scheme == "mysql" and not _has("MySQLdb") and _has("pymysql"):
        scheme = "mysql+pymysql"
    return f"{scheme}://{rest}"


def _has(module: str) -> bool:
    return importlib.util.find_spec(module) is not None


class Db:
    """Runs SQL on the database of one engine, with `exec_driver_sql`.

    Outside `using` and `transaction`, each statement has a connection and a transaction of
    its own. In `using`, each statement runs on the connection of the caller, in the
    transaction of the caller. The engine is PostgreSQL, MySQL or SQLite.
    """

    integrity_errors: Final[tuple[type[BaseException], ...]] = (IntegrityError,)

    def __init__(self, engine: Callable[[], Engine | None]) -> None:
        self._engine = engine
        # The connection of the caller, or of the open transaction, in this thread or task.
        self._bound: ContextVar[Connection | None] = ContextVar(
            "benchdog_migrate_connection", default=None
        )

    @property
    def engine(self) -> Engine:
        engine = self._engine()
        if engine is None:
            raise MigrateError(
                "Benchdog Migrate has no engine. Call `configure(engine=...)` first."
            )
        return engine

    @property
    def vendor(self) -> str:
        """The engine: "postgresql", "mysql" or "sqlite"."""
        name = self.engine.dialect.name
        return VENDORS.get(name, name)

    @property
    def postgres(self) -> bool:
        return self.vendor == "postgresql"

    @property
    def param_style(self) -> str:
        """The parameter form that the driver reads: "format" (`%s`) or "question" (`?`)."""
        style = self.engine.dialect.paramstyle
        try:
            return PARAM_STYLES[style]
        except KeyError:
            raise MigrateError(
                f"Benchdog Migrate does not use a driver with the parameter form {style}."
            ) from None

    def quote(self, name: str) -> str:
        """A column name, with the quotes of the engine."""
        return str(self.engine.dialect.identifier_preparer.quote(name))

    @contextmanager
    def using(self, bind: Session | Connection) -> Iterator[Connection]:
        """Runs each statement of the block on the connection of a session or a connection.

        The statements join the transaction of the caller. The caller commits it.
        """
        connection = bind.connection() if isinstance(bind, Session) else bind
        token = self._bound.set(connection)
        try:
            yield connection
        finally:
            self._bound.reset(token)

    def script(self, sql: str) -> None:
        """Runs a statement that has no parameters, as it is. The sync triggers use it."""
        # A driver with the `%s` form reads each `%`, also when there are no parameters.
        text = sql.replace("%", "%%") if self.param_style == "format" else sql
        with self._connection() as connection:
            connection.exec_driver_sql(text)

    def select(self, sql: str, binds: Sequence[Any] = ()) -> list[Row]:
        """Rows as dicts with string keys. The SQL has `%s` for each parameter."""
        return self._select(self._ledger_sql(sql), binds)

    def value(self, sql: str, binds: Sequence[Any] = ()) -> Any:
        rows = self.select(sql, binds)
        return next(iter(rows[0].values())) if rows else None

    def exec(self, sql: str, binds: Sequence[Any] = ()) -> int:
        """The number of rows that the statement changed. The SQL has `%s` for each parameter."""
        return self._exec(self._ledger_sql(sql), binds)

    def run(self, statement: Statement, values: Mapping[str, Any] | None = None) -> list[Row]:
        """Runs a statement of a manifest. `values` has a value for each parameter name."""
        return self._select(statement["sql"], statement_binds(statement, values))

    def run_update(self, statement: Statement, values: Mapping[str, Any] | None = None) -> int:
        return self._exec(statement["sql"], statement_binds(statement, values))

    def transaction(self) -> AbstractContextManager[Connection]:
        """A transaction, or a savepoint when a transaction is open."""
        return self._transaction()

    def has_table(self, name: str) -> bool:
        with self._connection() as connection:
            return bool(sqlalchemy.inspect(connection).has_table(name))

    def columns(self, table: str) -> set[str]:
        """The names of the columns of a table. A table that is not there has no columns."""
        with self._connection() as connection:
            inspector = sqlalchemy.inspect(connection)
            if not inspector.has_table(table):
                return set()
            return {str(column["name"]) for column in inspector.get_columns(table)}

    def close(self) -> None:
        """Does nothing: a statement gives its connection back to the pool of the engine."""

    @contextmanager
    def _connection(self) -> Iterator[Connection]:
        bound = self._bound.get()
        if bound is not None:
            yield bound
            return
        with self.engine.begin() as connection:
            yield connection

    @contextmanager
    def _transaction(self) -> Iterator[Connection]:
        bound = self._bound.get()
        if bound is not None:
            with bound.begin_nested():
                yield bound
            return
        with self.engine.connect() as connection, connection.begin():
            if self.vendor == "sqlite":
                # The sqlite3 module starts a transaction only before a write. A savepoint
                # with no transaction commits when it ends. So start the transaction here.
                connection.exec_driver_sql("BEGIN")
            token = self._bound.set(connection)
            try:
                yield connection
            finally:
                self._bound.reset(token)

    def _select(self, sql: str, binds: Sequence[Any]) -> list[Row]:
        with self._connection() as connection:
            result = connection.exec_driver_sql(sql, self._cast(binds))
            names = list(result.keys())
            return [dict(zip(names, row, strict=True)) for row in result.fetchall()]

    def _exec(self, sql: str, binds: Sequence[Any]) -> int:
        with self._connection() as connection:
            return int(connection.exec_driver_sql(sql, self._cast(binds)).rowcount)

    def _ledger_sql(self, sql: str) -> str:
        return sql.replace("%s", "?") if self.param_style == "question" else sql

    def _cast(self, binds: Sequence[Any]) -> tuple[Any, ...]:
        """The ledger holds UTC, in columns without a time zone."""
        vendor = self.vendor
        return tuple(
            naive_bind(value, vendor) if isinstance(value, date) else value for value in binds
        )
