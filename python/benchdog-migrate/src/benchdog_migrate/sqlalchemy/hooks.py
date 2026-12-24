"""The dual write: the flush events of a mapped class and the explicit dual write."""

from collections.abc import Sequence
from typing import TYPE_CHECKING, Any, Final

import sqlalchemy
from sqlalchemy import event
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import set_committed_value

from ..runtime.errors import MigrateError
from ..runtime.manifest import Manifest, Row
from ..runtime.sync import Sync as BaseSync

if TYPE_CHECKING:
    from .runtime import Runtime

# The key of `Session.info` that has the records of a flush.
PENDING: Final = "benchdog_migrate_pending"


class Sync(BaseSync):
    """The dual write of one migration, for the records of a mapped class."""

    runtime: "Runtime"

    def before_flush(self, record: Any) -> None:
        """A hook transform runs in Python, before the write."""
        direction = self.direction()
        hook = self.manifest.hook(direction) if direction else None
        if direction is None or hook is None:
            return
        names = attributes(type(record))
        values = hook(self._row(record, direction))
        for column in self.manifest.writes(direction):
            if column in names:
                setattr(record, names[column], self.pick(values, column))

    def after_flush(self, record: Any) -> None:
        """An expression transform runs in the database, after the write."""
        direction = self.direction()
        name = f"sync{(direction or '').capitalize()}"
        if direction is None or self.manifest.hook(direction) or not self._has(name):
            return
        names = attributes(type(record))
        key = getattr(record, names[self.manifest.key])
        db = self.runtime.db
        db.run_update(self.manifest.statement(name), {"key": key})
        rows = db.run(self.manifest.statement("selectKey"), {"key": key})
        if not rows:
            return
        for column in self.manifest.writes(direction):
            if column in names:
                # The record has the value of the database, and it is not a new change.
                set_committed_value(record, names[column], rows[0][column])

    def _has(self, name: str) -> bool:
        return self.manifest.has_statement(name)

    def _row(self, record: Any, direction: str) -> Row:
        names = attributes(type(record))
        columns = (self.manifest.key, *self.manifest.reads(direction))
        return {name: getattr(record, names[name]) for name in columns if name in names}


# The syncs of each mapped class, and the migrations that the app writes with `dual_write`.
_syncs: dict[type, list[Sync]] = {}
_declared: set[str] = set()
_listening = False


def attributes(model: Any) -> dict[str, str]:
    """The attribute of a mapped class for each column."""
    mapper = sqlalchemy.inspect(model)
    return {
        str(column.name): attribute.key
        for attribute in mapper.column_attrs
        for column in attribute.columns
    }


def syncs(model: type) -> list[Sync]:
    """The syncs of a class. A class has the syncs of each class that it extends."""
    return [sync for base, items in _syncs.items() if issubclass(model, base) for sync in items]


def model_columns(manifest: Manifest) -> set[str] | None:
    """The columns of the mapped class of a manifest, or None when there is no class."""
    for model, items in _syncs.items():
        if any(sync.manifest.id == manifest.id for sync in items):
            return set(attributes(model))
    return None


def installed(manifest: Manifest) -> bool:
    """True when this process does the dual write of the manifest."""
    if manifest.trigger_sync or manifest.id in _declared:
        return True
    return any(sync.manifest.id == manifest.id for items in _syncs.values() for sync in items)


def install(runtime: "Runtime", manifest: Manifest, model: type) -> None:
    """Adds the dual write of a manifest to the flush events of a mapped class."""
    table = getattr(sqlalchemy.inspect(model).local_table, "name", None)
    if table != manifest.table:
        raise MigrateError(
            f"The class {model.__name__} has the table {table}. "
            f"The plan {manifest.id} has the table {manifest.table}."
        )
    _listen()
    # A plan has one class. A second call replaces the first one.
    for other in list(_syncs):
        _syncs[other] = [sync for sync in _syncs[other] if sync.manifest.id != manifest.id]
    _syncs[model] = [*_syncs.get(model, []), Sync(runtime, manifest)]


def declare(manifest: Manifest) -> None:
    """Records that the app calls `dual_write` for each write of the plan."""
    _declared.add(manifest.id)


def reset() -> None:
    """Removes the syncs of each class. The events stay, and do nothing."""
    _syncs.clear()
    _declared.clear()


def dual_write(runtime: "Runtime", manifest: Manifest, bind: Any, keys: Sequence[Any]) -> int:
    """Makes the rows of the keys equal again, in the transaction of the caller."""
    with runtime.db.using(bind):
        return BaseSync(runtime, manifest).resync(keys)


def _listen() -> None:
    global _listening
    if not _listening:
        event.listen(Session, "before_flush", _before_flush)
        event.listen(Session, "after_flush", _after_flush)
        _listening = True


def _before_flush(session: Session, context: Any, instances: Any) -> None:
    if not _syncs:
        return
    pending = []
    for record in [*session.new, *session.dirty]:
        found = syncs(type(record))
        if not found or (record in session.dirty and not session.is_modified(record)):
            continue
        with found[0].runtime.db.using(session):
            for sync in found:
                sync.before_flush(record)
        pending.append(record)
    if pending:
        session.info.setdefault(PENDING, []).extend(pending)


def _after_flush(session: Session, context: Any) -> None:
    for record in session.info.pop(PENDING, []):
        found = syncs(type(record))
        if found:
            # The statements run in the transaction of the flush.
            with found[0].runtime.db.using(session):
                for sync in found:
                    sync.after_flush(record)
