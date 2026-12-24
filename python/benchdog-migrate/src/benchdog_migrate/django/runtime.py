"""The state of one process: the manifests, the phase cache and the shadow counters."""

from ..runtime.core import (
    FLUSH_COUNT,
    FLUSH_SECONDS,
    PLANNED,
    TERMINAL,
    database_signals,
    plain,
)
from ..runtime.core import Config as BaseConfig
from ..runtime.core import Runtime as BaseRuntime
from .db import Db
from .manifest import Manifest

__all__ = [
    "FLUSH_COUNT",
    "FLUSH_SECONDS",
    "PLANNED",
    "TERMINAL",
    "Config",
    "Runtime",
    "database_signals",
    "plain",
]


class Config(BaseConfig):
    """The settings of the runtime. `benchdog_migrate.django.configure` sets them.

    It has each setting of `benchdog_migrate.runtime.core.Config`, and this one:

    database: the alias of the Django database that has the ledger and the tables of the plans.

    The `authenticate` callable gets the Django request.
    """

    def __init__(self) -> None:
        super().__init__()
        self.database = "default"


class Runtime(BaseRuntime):
    """The runtime of one Django process."""

    config: Config

    def __init__(self, config: Config | None = None) -> None:
        super().__init__(config or Config())

    def database(self) -> Db:
        return Db(lambda: self.config.database)

    def hooks_installed(self, manifest: Manifest) -> bool:
        from . import hooks

        return hooks.installed(manifest)

    def cleanup_deployed(self, manifest: Manifest) -> bool:
        """The cleanup is live when the model has no field for an old column."""
        from . import hooks

        model = hooks.model_of(manifest)
        if model is None:
            return False
        columns = {field.column for field in model._meta.concrete_fields}
        return not any(column in columns for column in manifest.source_columns)

    def install_models(self) -> None:
        """Adds the dual-write hooks to the model of each manifest."""
        from . import hooks

        for manifest in self.manifests.values():
            model = hooks.model_of(manifest)
            if model is not None:
                hooks.install(self, manifest, model)
