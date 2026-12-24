"""The Django app of Benchdog Migrate."""

import os
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from django.apps import AppConfig
from django.conf import settings
from django.utils.module_loading import import_string

from .runtime import Config

# The settings that are callables. A value is a callable or its dotted import path.
CALLABLES = ("AUTHENTICATE", "ROLE_FOR", "ENQUEUE", "ON_SHADOW", "SIGNALS", "VARIANT")


class BenchdogMigrateConfig(AppConfig):
    """Loads the manifests, adds the dual-write hooks and starts the heartbeat of the writers."""

    name = "benchdog_migrate.django"
    label = "benchdog_migrate"
    verbose_name = "Benchdog Migrate"

    def ready(self) -> None:
        from . import runtime

        options = getattr(settings, "BENCHDOG_MIGRATE", None) or {}
        current = runtime()
        config = current.config
        _read_manifest_dir(config, options)
        _read_service(config, options)
        if options.get("BUILD"):
            config.build = options["BUILD"]
        if options.get("CACHE_TTL") is not None:
            config.cache_ttl = options["CACHE_TTL"]
        if options.get("WRITER_TTL") is not None:
            config.writer_ttl = options["WRITER_TTL"]
        if options.get("ENVIRONMENT"):
            config.environment = options["ENVIRONMENT"]
        _read_callables(config, options)
        current.load_manifests()
        current.install_models()
        if options.get("HEARTBEAT", True) and os.environ.get("BENCHDOG_MIGRATE_HEARTBEAT") != "0":
            current.start_heartbeat()


def _read_manifest_dir(config: Config, options: Mapping[str, Any]) -> None:
    base = getattr(settings, "BASE_DIR", None)
    if options.get("MANIFEST_DIR"):
        config.manifest_dir = options["MANIFEST_DIR"]
    elif config.manifest_dir is None and base is not None:
        config.manifest_dir = Path(base) / "benchdog" / "migrate"


def _read_service(config: Config, options: Mapping[str, Any]) -> None:
    module = getattr(settings, "SETTINGS_MODULE", None)
    if options.get("SERVICE"):
        config.service = options["SERVICE"]
    elif config.service == "app" and module:
        # The name of the project, as the service of the writer rows.
        config.service = str(module).split(".")[0]


def _read_callables(config: Config, options: Mapping[str, Any]) -> None:
    for name in CALLABLES:
        value = options.get(name)
        if value is not None:
            setattr(config, name.lower(), import_string(value) if isinstance(value, str) else value)
