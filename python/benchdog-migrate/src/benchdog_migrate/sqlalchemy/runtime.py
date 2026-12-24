"""The state of one process that uses SQLAlchemy."""

from collections.abc import Callable
from typing import Any

from sqlalchemy import MetaData
from sqlalchemy.engine import Engine

from ..runtime.core import Config as BaseConfig
from ..runtime.core import Runtime as BaseRuntime
from ..runtime.errors import MigrateError
from ..runtime.manifest import Manifest
from . import hooks
from .db import Db


class Config(BaseConfig):
    """The settings of the runtime. `benchdog_migrate.sqlalchemy.configure` sets them.

    It has each setting of `benchdog_migrate.runtime.core.Config`, and these:

    engine: the SQLAlchemy engine of the database that has the ledger and the tables of the
        plans.
    metadata: the `MetaData` of the tables of the app. The cleanup gate reads it when a plan
        has no mapped class.
    cleanup_deployed: a callable. It gets the manifest and gives True when the code of the
        app does not have the old columns. It replaces the check of the class and the metadata.

    The `authenticate` callable gets the request mapping, or the WSGI environ.
    """

    def __init__(self) -> None:
        super().__init__()
        self.engine: Engine | None = None
        self.metadata: MetaData | None = None
        self.cleanup_deployed: Callable[[Manifest], Any] | None = None


class Runtime(BaseRuntime):
    """The runtime of one process that uses SQLAlchemy."""

    command = "benchdog-migrate"
    backfill_command = "benchdog-migrate backfill <id>"
    config: Config
    db: Db

    def __init__(self, config: Config | None = None) -> None:
        super().__init__(config or Config())

    def database(self) -> Db:
        return Db(lambda: self.config.engine)

    def register(self, manifest: Manifest) -> Manifest:
        if self.config.engine is not None:
            self.check(manifest)
        return super().register(manifest)

    def check(self, manifest: Manifest) -> None:
        """Stops a manifest that has the parameter form of a different driver."""
        style = manifest.data.get("paramStyle")
        if style is not None and style != self.db.param_style:
            raise MigrateError(
                f"The manifest of {manifest.id} has the parameter form {style}. The driver of "
                f"the engine reads the form {self.db.param_style}. Compile the plan with "
                "`adapter: { migrator: alembic }` and the store of the engine."
            )

    def hooks_installed(self, manifest: Manifest) -> bool:
        return hooks.installed(manifest)

    def cleanup_deployed(self, manifest: Manifest) -> bool:
        """The cleanup is live when the mapped class or the table has no old column."""
        if self.config.cleanup_deployed is not None:
            return bool(self.config.cleanup_deployed(manifest))
        columns = hooks.model_columns(manifest)
        if columns is None and self.config.metadata is not None:
            table = self.config.metadata.tables.get(manifest.table)
            columns = None if table is None else {str(column.name) for column in table.columns}
        if columns is None:
            return False
        return not any(column in columns for column in manifest.source_columns)

    def beat(self) -> None:
        """The heartbeat thread also takes the automatic edges."""
        self.tick()
