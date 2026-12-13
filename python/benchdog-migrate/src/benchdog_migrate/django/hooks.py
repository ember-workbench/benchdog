"""The dual write: the hooks of a model and the guards of the bulk writes."""

import functools
from collections.abc import Iterable, Sequence
from contextvars import ContextVar
from typing import TYPE_CHECKING, Any

from django.apps import apps
from django.db import router, transaction
from django.db.models import QuerySet
from django.db.models.signals import post_save, pre_save

from ..runtime.sync import Sync as BaseSync
from .errors import MigrateError
from .manifest import Manifest, Row

if TYPE_CHECKING:
    from .runtime import Runtime


class Sync(BaseSync):
    """The dual write of one migration, for the records of a Django model."""

    def before_save(self, record: Any) -> None:
        """A hook transform runs in Python, before the write."""
        direction = self.direction()
        hook = self.manifest.hook(direction) if direction else None
        if direction is None or hook is None:
            return
        attributes = _attributes(type(record))
        values = hook(self._row(record, direction))
        for column in self.manifest.writes(direction):
            if column in attributes:
                setattr(record, attributes[column], self.pick(values, column))

    def after_save(
        self, record: Any, created: bool = False, update_fields: Iterable[str] | None = None
    ) -> None:
        """An expression transform runs in the database, after the write."""
        direction = self.direction()
        if direction is None:
            return
        saved = None
        if not created and update_fields is not None:
            saved = _columns(type(record), update_fields)
            if not self.touches(saved, direction):
                return
        attributes = _attributes(type(record))
        writes = self.manifest.writes(direction)
        hook = self.manifest.hook(direction)
        if hook:
            # A save of some fields does not write the columns that the hook changed.
            if saved is not None and not set(writes) <= set(saved):
                self.write_hook(self._row(record, direction), hook, direction)
            return
        name = f"sync{direction.capitalize()}"
        if not self.manifest.has_statement(name):
            return
        key = getattr(record, attributes[self.manifest.key])
        self.runtime.db.run_update(self.manifest.statement(name), {"key": key})
        rows = self.runtime.db.run(self.manifest.statement("selectKey"), {"key": key})
        if not rows:
            return
        for column in writes:
            if column in attributes:
                setattr(record, attributes[column], rows[0][column])

    def _row(self, record: Any, direction: str) -> Row:
        attributes = _attributes(type(record))
        names = (self.manifest.key, *self.manifest.reads(direction))
        return {name: getattr(record, attributes[name]) for name in names if name in attributes}


# The syncs of each model, and the models that have the bulk guard.
_syncs: dict[type, list[Sync]] = {}
_guarded: set[type] = set()
# True in a bulk write that makes the rows equal again itself.
_guarding: ContextVar[bool] = ContextVar("benchdog_migrate_guarding", default=False)


def model_of(manifest: Manifest) -> Any:
    """The model class of a manifest, or None when the app does not have it."""
    name = manifest.model_name
    if name is None:
        return None
    try:
        return apps.get_model(name)
    except (LookupError, ValueError):
        return None


def syncs(model: type) -> list[Sync]:
    """The syncs of a model. A model has the syncs of each model that it extends."""
    return [sync for base, items in _syncs.items() if issubclass(model, base) for sync in items]


def installed(manifest: Manifest) -> bool:
    """True when this process has the dual-write hooks of the manifest."""
    if manifest.model_name is None:
        return True
    model = model_of(manifest)
    return model is not None and any(
        sync.manifest.id == manifest.id for sync in _syncs.get(model, [])
    )


def install(runtime: "Runtime", manifest: Manifest, model: type) -> None:
    """Adds the dual-write hooks of a manifest to its model."""
    pre_save.connect(_before_save, dispatch_uid="benchdog_migrate.before_save")
    post_save.connect(_after_save, dispatch_uid="benchdog_migrate.after_save")
    kept = [sync for sync in _syncs.get(model, []) if sync.manifest.id != manifest.id]
    _syncs[model] = [*kept, Sync(runtime, manifest)]
    _wrap_save(model)
    if manifest.sync.get("bulkGuard") == "patch":
        _guarded.add(model)
        patch_querysets()


def reset() -> None:
    """Removes the syncs of each model. The hooks stay, and do nothing."""
    _syncs.clear()
    _guarded.clear()


def active(model: type) -> bool:
    """True when a bulk write to the model needs the guard now."""
    if not any(issubclass(model, base) for base in _guarded):
        return False
    return any(sync.direction() for sync in syncs(model))


def resync(model: type, keys: Sequence[Any], columns: Iterable[str] | None = None) -> int:
    names = None if columns is None else list(columns)
    return sum(sync.resync(keys) for sync in syncs(model) if names is None or sync.touches(names))


def _attributes(model: Any) -> dict[str, str]:
    """The attribute of a model for each column."""
    return {field.column: field.attname for field in model._meta.concrete_fields}


def _columns(model: Any, names: Iterable[str]) -> list[str]:
    """The columns of the field names of a model."""
    fields = {field.name: field.column for field in model._meta.concrete_fields}
    fields.update({field.attname: field.column for field in model._meta.concrete_fields})
    return [fields[name] for name in names if name in fields]


def _before_save(sender: Any, instance: Any, **_: Any) -> None:
    for sync in syncs(type(instance)):
        sync.before_save(instance)


def _after_save(
    sender: Any,
    instance: Any,
    created: bool = False,
    update_fields: Iterable[str] | None = None,
    **_: Any,
) -> None:
    for sync in syncs(type(instance)):
        sync.after_save(instance, created, update_fields)


def _wrap_save(model: Any) -> None:
    """Puts the save and its hooks in one transaction, in a dual-write phase."""
    if "_benchdog_migrate_save" in vars(model):
        return
    original = model.save_base

    @functools.wraps(original)
    def save_base(self: Any, *args: Any, **kwargs: Any) -> Any:
        if not any(sync.direction() for sync in syncs(type(self))):
            return original(self, *args, **kwargs)
        using = kwargs.get("using") or router.db_for_write(type(self), instance=self)
        with transaction.atomic(using=using):
            return original(self, *args, **kwargs)

    model.save_base = save_base
    model._benchdog_migrate_save = True


def patch_querysets() -> None:
    """Adds the guards to the writes that do not run the hooks.

    The writes are `update`, `bulk_create` and `bulk_update`. After each of them the guard makes
    the rows equal again, in the same transaction.
    """
    if getattr(QuerySet, "_benchdog_migrate_guard", False):
        return
    original_update = QuerySet.update
    original_bulk_create = QuerySet.bulk_create
    original_bulk_update = QuerySet.bulk_update

    @functools.wraps(original_update)
    def update(self: Any, **kwargs: Any) -> Any:
        if _guarding.get() or not active(self.model):
            return original_update(self, **kwargs)
        self._for_write = True
        with transaction.atomic(using=self.db):
            keys = list(self.order_by().values_list("pk", flat=True))
            count = original_update(self, **kwargs)
            resync(self.model, keys, _columns(self.model, kwargs))
            return count

    @functools.wraps(original_bulk_create)
    def bulk_create(self: Any, objs: Iterable[Any], *args: Any, **kwargs: Any) -> Any:
        if not active(self.model):
            return original_bulk_create(self, objs, *args, **kwargs)
        self._for_write = True
        with transaction.atomic(using=self.db):
            created = original_bulk_create(self, objs, *args, **kwargs)
            keys = [record.pk for record in created]
            if any(key is None for key in keys):
                raise MigrateError(
                    f"Benchdog Migrate: bulk_create on {self.model.__name__} must give the "
                    "primary keys in a dual-write phase."
                )
            resync(self.model, keys)
            return created

    @functools.wraps(original_bulk_update)
    def bulk_update(
        self: Any, objs: Iterable[Any], fields: Iterable[str], *args: Any, **kwargs: Any
    ) -> Any:
        if not active(self.model):
            return original_bulk_update(self, objs, fields, *args, **kwargs)
        records = list(objs)
        names = list(fields)
        self._for_write = True
        with transaction.atomic(using=self.db):
            # `bulk_update` calls `update`. The guard runs one time, here.
            token = _guarding.set(True)
            try:
                count = original_bulk_update(self, records, names, *args, **kwargs)
            finally:
                _guarding.reset(token)
            resync(self.model, [record.pk for record in records], _columns(self.model, names))
            return count

    QuerySet.update = update
    QuerySet.bulk_create = bulk_create
    QuerySet.bulk_update = bulk_update
    QuerySet._benchdog_migrate_guard = True
