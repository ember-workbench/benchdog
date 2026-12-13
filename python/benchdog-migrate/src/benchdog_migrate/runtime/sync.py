"""The dual write of one migration, without the records of a framework."""

from collections.abc import Iterable, Mapping, Sequence
from typing import TYPE_CHECKING, Any

from .errors import MigrateError
from .manifest import Hook, Manifest, Row

if TYPE_CHECKING:
    from .core import Runtime


class Sync:
    """The dual write of one migration.

    It keeps the side without the authority equal to the side with the authority, in the
    transaction of the write.
    """

    def __init__(self, runtime: "Runtime", manifest: Manifest) -> None:
        self.runtime = runtime
        self.manifest = manifest

    def direction(self) -> str | None:
        """ "forward" when the old side has the authority, "reverse" when the new side has it.

        It is None when the app writes one side only, and when the sync triggers do the dual
        write.
        """
        if self.manifest.trigger_sync:
            return None
        mode = self.runtime.mode(self.manifest.id)
        if mode["write"] != "both":
            return None
        return "forward" if mode["authority"] == "old" else "reverse"

    def touches(self, columns: Iterable[str], direction: str | None = None) -> bool:
        direction = direction or self.direction()
        if direction is None:
            return False
        own = {*self.manifest.reads(direction), *self.manifest.writes(direction)}
        return not own.isdisjoint(columns)

    def resync(self, keys: Sequence[Any], direction: str | None = None) -> int:
        """Makes the rows of the keys equal again, after a write that did not run the hooks."""
        direction = direction or self.direction()
        if direction is None or not keys:
            return 0
        hook = self.manifest.hook(direction)
        name = f"sync{direction.capitalize()}"
        if hook is None and not self.manifest.has_statement(name):
            return 0
        db = self.runtime.db
        with db.transaction():
            for key in keys:
                if hook is None:
                    db.run_update(self.manifest.statement(name), {"key": key})
                    continue
                rows = db.run(self.manifest.statement("lockKey"), {"key": key})
                if rows:
                    self.write_hook(rows[0], hook, direction)
        return len(keys)

    def write_hook(self, row: Row, hook: Hook, direction: str) -> int:
        """Writes the result of a hook to one row.

        `row` has the key and the columns that the direction reads.
        """
        key = self.manifest.key
        values = hook({name: row[name] for name in (key, *self.manifest.reads(direction))})
        binds = {column: self.pick(values, column) for column in self.manifest.writes(direction)}
        name = "writeTarget" if direction == "forward" else "writeSource"
        return self.runtime.db.run_update(self.manifest.statement(name), {**binds, "key": row[key]})

    def pick(self, values: Mapping[str, Any], column: str) -> Any:
        try:
            return values[column]
        except KeyError:
            raise MigrateError(
                f"The hook of {self.manifest.id} gave no value for {column}."
            ) from None
