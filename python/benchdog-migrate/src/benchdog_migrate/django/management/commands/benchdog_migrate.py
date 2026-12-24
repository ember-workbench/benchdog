"""`python manage.py benchdog_migrate <command> [id] [options]`."""

import argparse
from typing import Any

from django.core.management.base import BaseCommand, CommandError, CommandParser

from ....runtime.commands import USAGE, Commands, add_arguments, refusal
from ... import runtime as current_runtime
from ...errors import MigrateError, Refused


class Command(BaseCommand):
    help = USAGE

    def create_parser(self, prog_name: str, subcommand: str, **kwargs: Any) -> CommandParser:
        kwargs.setdefault("formatter_class", argparse.RawDescriptionHelpFormatter)
        return super().create_parser(prog_name, subcommand, **kwargs)

    def add_arguments(self, parser: CommandParser) -> None:
        add_arguments(parser)

    def handle(self, *args: Any, **options: Any) -> None:
        command = options["command"]
        if command is None or command == "help":
            self.print_help("manage.py", "benchdog_migrate")
            return
        runtime = current_runtime()
        if not runtime.manifests:
            runtime.load_manifests()
        try:
            Commands(runtime, options, self.stdout.write).run(
                command, options["id"], options["extra"]
            )
        except Refused as error:
            self.stdout.write(refusal(error.code, error.missing))
            raise SystemExit(1) from None
        except MigrateError as error:
            raise CommandError(str(error), returncode=2) from error
