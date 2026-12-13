"""The errors of the runtime."""

from collections.abc import Mapping
from typing import Any


class MigrateError(Exception):
    """An error of Benchdog Migrate."""


class Refused(MigrateError):
    """The phase machine refused an action. `code` is the code of SPEC phases."""

    def __init__(self, result: Mapping[str, Any]) -> None:
        self.code: str = result["code"]
        self.missing: list[str] = list(result.get("missing") or [])
        detail = f" ({', '.join(self.missing)})" if self.missing else ""
        super().__init__(f"The phase machine refused the action: {self.code}{detail}")
