"""`benchdog-migrate <command> [id] [options]`: the phase control for a SQLAlchemy app."""

import argparse
import importlib
import json
import os
import sys
from collections.abc import Sequence
from pathlib import Path
from typing import Any, TextIO

from ..runtime.commands import USAGE, Commands, add_arguments, refusal
from ..runtime.errors import MigrateError, Refused
from . import configure, runtime

EXTRA = """\
  tick                 Run one round of the automation: the writer rows, the read guard and
                       the automatic edges. After the contract migration, it sets the phase
                       to contracted. Run it on a timer.
  deploy --phase pre|post
                       Apply the Alembic migrations of a deploy phase. The pre phase stops
                       before the first post-deploy migration.

The database is $DATABASE_URL. The manifests are in benchdog/migrate.
$BENCHDOG_MIGRATE_APP is the module of the app that calls `configure` and `install`.
"""


def parser() -> argparse.ArgumentParser:
    found = argparse.ArgumentParser(
        prog="benchdog-migrate",
        description=USAGE + EXTRA,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    add_arguments(found)
    found.add_argument("--database-url", help="The default is $DATABASE_URL.")
    found.add_argument(
        "--manifests",
        metavar="DIR",
        help="The default is $BENCHDOG_MIGRATE_DIR or benchdog/migrate.",
    )
    found.add_argument("--service", help="The name of this process, for the writer rows.")
    found.add_argument(
        "--app",
        metavar="MODULE",
        help="The module that configures the runtime. The default is $BENCHDOG_MIGRATE_APP.",
    )
    found.add_argument("--phase", choices=["pre", "post"], help="For the deploy command.")
    found.add_argument(
        "--config", default="alembic.ini", help="The Alembic file, for the deploy command."
    )
    return found


def main(argv: Sequence[str] | None = None, out: TextIO | None = None) -> int:
    """Runs one command. It gives 0 for success, 1 for a refusal and 2 for an error."""
    out = out or sys.stdout
    found = parser()
    options = vars(found.parse_args(argv))
    command = options["command"]
    if command is None or command == "help":
        found.print_help(out)
        return 0

    def write(line: str) -> None:
        out.write(f"{line}\n")

    try:
        if command == "deploy":
            _deploy(options, write)
            return 0
        current = _runtime(options)
        if command == "tick":
            # Without the code of the app, this process is not a writer of the app.
            _tick(current.tick(writer=_app(options) is not None), options, write)
        else:
            Commands(current, options, write).run(command, options["id"], options["extra"])
    except Refused as error:
        write(refusal(error.code, error.missing))
        return 1
    except MigrateError as error:
        print(str(error), file=sys.stderr)
        return 2
    return 0


def _app(options: dict[str, Any]) -> str | None:
    return options["app"] or os.environ.get("BENCHDOG_MIGRATE_APP") or None


def _runtime(options: dict[str, Any]) -> Any:
    """The runtime of the process. An app that called `configure` keeps its settings."""
    module = _app(options)
    if module:
        if "" not in sys.path:
            sys.path.insert(0, "")
        try:
            importlib.import_module(module)
        except ImportError as error:
            raise MigrateError(f"The module {module} of the app does not load: {error}") from error
    current = runtime()
    url = options["database_url"] or os.environ.get("DATABASE_URL")
    directory = options["manifests"] or os.environ.get("BENCHDOG_MIGRATE_DIR")
    settings: dict[str, Any] = {}
    if url:
        settings["engine"] = url
    elif current.config.engine is None:
        raise MigrateError("Set DATABASE_URL, or give --database-url.")
    if directory:
        settings["manifests_dir"] = directory
    elif current.config.manifest_dir is None:
        settings["manifests_dir"] = Path("benchdog") / "migrate"
    if options["service"]:
        settings["service"] = options["service"]
    return configure(**settings)


def _tick(moved: list[dict[str, Any]], options: dict[str, Any], write: Any) -> None:
    if options["json"]:
        write(json.dumps({"moved": moved}))
        return
    for item in moved:
        write(f"{item['id']}: {item['phase']} ({item['status']})")
    if not moved:
        write("tick: no phase changed")


def _deploy(options: dict[str, Any], write: Any) -> None:
    from alembic.config import Config

    from .deploy import deploy

    if not options["phase"]:
        raise MigrateError("Give the phase with --phase pre or --phase post.")
    if not Path(options["config"]).is_file():
        raise MigrateError(f"The Alembic file {options['config']} is not there. Give --config.")
    applied, held = deploy(Config(options["config"]), options["phase"])
    if not applied and not held:
        write("nothing to apply")
    if applied:
        write(f"applied {', '.join(applied)}")
    if held:
        write(f"skipped {', '.join(held)} (post-deploy)")


if __name__ == "__main__":
    raise SystemExit(main())
