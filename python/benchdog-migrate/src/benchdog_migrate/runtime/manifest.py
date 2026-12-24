"""The compiled form of a plan: benchdog/migrate/<id>.lock.json."""

import importlib
import json
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Any, cast

from ..types import BackfillConfig, CompareRules, VerifyPolicy
from .errors import MigrateError

Row = dict[str, Any]
Hook = Callable[[Row], Mapping[str, Any]]
Statement = Mapping[str, Any]


class Manifest:
    """The compiler of the CLI writes it. The runtime reads it, and does not read the plan file."""

    def __init__(self, data: dict[str, Any]) -> None:
        if data.get("spec") != 1:
            raise MigrateError(
                f"The manifest has spec {data.get('spec')!r}. This package reads spec 1."
            )
        self.data = data

    @classmethod
    def load(cls, path: str | Path) -> "Manifest":
        return cls(json.loads(Path(path).read_text(encoding="utf-8")))

    @classmethod
    def load_dir(cls, directory: str | Path) -> list["Manifest"]:
        return [cls.load(path) for path in sorted(Path(directory).glob("*.lock.json"))]

    @property
    def id(self) -> str:
        return cast(str, self.data["id"])

    @property
    def plan_hash(self) -> str:
        return cast(str, self.data["planHash"])

    @property
    def shape(self) -> str:
        return cast(str, self.data["shape"])

    @property
    def table(self) -> str:
        return cast(str, self.data["source"]["table"])

    @property
    def key(self) -> str:
        return cast(str, self.data["source"]["key"])

    @property
    def source_columns(self) -> list[str]:
        return cast(list[str], self.data["source"]["columns"])

    @property
    def target_columns(self) -> list[str]:
        return cast(list[str], self.data["target"]["columns"])

    @property
    def sync(self) -> dict[str, Any]:
        return cast(dict[str, Any], self.data["sync"])

    @property
    def backfill(self) -> BackfillConfig:
        return cast(BackfillConfig, self.data["backfill"])

    @property
    def policy(self) -> VerifyPolicy:
        return cast(VerifyPolicy, self.data["policy"])

    @property
    def compare(self) -> CompareRules:
        return cast(CompareRules, self.data["compare"])

    @property
    def invariants(self) -> list[dict[str, Any]]:
        return cast(list[dict[str, Any]], self.data["invariants"])

    @property
    def flag(self) -> str:
        return cast(str, self.data["flag"])

    @property
    def owner(self) -> str:
        return cast(str, self.data["owner"])

    @property
    def deadline(self) -> str | None:
        return cast("str | None", self.data.get("deadline"))

    @property
    def model_name(self) -> str | None:
        """The model of the plan, as `app_label.Model`."""
        return cast("str | None", (self.data.get("host") or {}).get("model"))

    @property
    def triggers(self) -> dict[str, list[str]] | None:
        """The statements that make and remove the sync triggers, or None."""
        return cast("dict[str, list[str]] | None", self.data.get("triggers"))

    @property
    def trigger_sync(self) -> bool:
        """True when the triggers do the dual write, and the app does not."""
        return self.sync.get("mode") == "trigger"

    def has_statement(self, name: str) -> bool:
        return name in self.data["statements"]

    def statement(self, name: str) -> Statement:
        """The SQL and the parameter names of a statement."""
        try:
            return cast(Statement, self.data["statements"][name])
        except KeyError:
            raise MigrateError(f"The manifest of {self.id} has no statement {name}.") from None

    def hook(self, direction: str) -> Hook | None:
        """The hook of a direction, or None when the direction uses SQL expressions.

        A hook is the dotted path of a callable. It gets a row as a dict and gives a dict.
        """
        name = self.data.get("forwardHook" if direction == "forward" else "reverseHook")
        if name is None:
            return None
        module, _, attribute = str(name).rpartition(".")
        try:
            hook = getattr(importlib.import_module(module), attribute)
        except (ImportError, AttributeError, ValueError) as error:
            raise MigrateError(f"The hook {name} of {self.id} does not load: {error}") from error
        if not callable(hook):
            raise MigrateError(f"The hook {name} of {self.id} is not a callable.")
        return cast(Hook, hook)

    def reads(self, direction: str) -> list[str]:
        """The columns that a direction reads."""
        return self.source_columns if direction == "forward" else self.target_columns

    def writes(self, direction: str) -> list[str]:
        """The columns that a direction writes."""
        return self.target_columns if direction == "forward" else self.source_columns
