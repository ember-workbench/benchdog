"""`python manage.py benchdog_deploy --phase pre|post`."""

from typing import Any

from django.core.management import call_command
from django.core.management.base import BaseCommand, CommandParser
from django.db import DEFAULT_DB_ALIAS, connections
from django.db.migrations.executor import MigrationExecutor

from ...deploy import pending, pre_deploy


class Command(BaseCommand):
    help = (
        "Applies the migrations of a deploy phase. The pre phase stops before the first "
        "post-deploy migration of each app. The post phase applies each migration."
    )

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument("--phase", choices=["pre", "post"], required=True)
        parser.add_argument("--database", default=DEFAULT_DB_ALIAS)

    def handle(self, *args: Any, **options: Any) -> None:
        database = options["database"]
        connection = connections[database]
        verbosity = max(options["verbosity"] - 1, 0)
        apps = sorted(MigrationExecutor(connection).loader.migrated_apps)
        if options["phase"] == "post":
            executor = MigrationExecutor(connection)
            plans = {app: pending(executor, app) for app in apps}
            call_command("migrate", database=database, interactive=False, verbosity=verbosity)
            for app in apps:
                self._report(app, plans[app], [])
            return
        for app in apps:
            # A migration of an app before this one can apply migrations of this app.
            ready, held = pre_deploy(MigrationExecutor(connection), app)
            if ready:
                call_command(
                    "migrate",
                    app,
                    ready[-1].name,
                    database=database,
                    interactive=False,
                    verbosity=verbosity,
                )
            self._report(app, ready, held)

    def _report(self, app: str, applied: list[Any], held: list[Any]) -> None:
        if not applied and not held:
            self.stdout.write(f"{app}: nothing to apply")
        if applied:
            names = ", ".join(migration.name for migration in applied)
            self.stdout.write(f"{app}: applied {names}")
        if held:
            names = ", ".join(migration.name for migration in held)
            self.stdout.write(f"{app}: skipped {names} (post-deploy)")
