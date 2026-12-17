"""The offline checks: the invariants of the plan and the full diff of the two sides."""

from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from .. import compare_values
from .core import plain
from .errors import MigrateError
from .manifest import Hook, Manifest, Row
from .sync import Sync

if TYPE_CHECKING:
    from .core import Runtime


@dataclass(frozen=True)
class _Check:
    """The result of one check, as `Verifier` records it."""

    kind: str
    direction: str
    rows_compared: int
    mismatches: int
    name: str | None = None
    sample_keys: Sequence[Any] = ()


class Verifier:
    """Runs the checks of a migration and writes a row for each one."""

    def __init__(self, runtime: "Runtime", manifest: Manifest) -> None:
        self._runtime = runtime
        self._manifest = manifest
        self._sync = Sync(runtime, manifest)

    def run(self, direction: str = "forward") -> list[dict[str, Any]]:
        """Runs the checks of a direction.

        The forward direction compares the new side with the transform of the old side.
        """
        results = self.invariants() if direction == "forward" else []
        if self._manifest.policy["fullDiff"] or direction == "reverse":
            results.append(self.full_diff(direction))
        return results

    def invariants(self) -> list[dict[str, Any]]:
        results = []
        for invariant in self._manifest.invariants:
            name = invariant["name"]
            mismatches = int(self._db.run(self._manifest.statement(name))[0]["n"])
            keys = []
            if mismatches:
                keys = [row["k"] for row in self._db.run(self._manifest.statement(f"{name}Keys"))]
            results.append(
                self._record(_Check("invariant", "forward", self._total(), mismatches, name, keys))
            )
        return results

    def full_diff(self, direction: str) -> dict[str, Any]:
        """The full diff of a direction.

        The forward diff is exact: the new side is the transform of the old side. The reverse
        diff runs after the cut over. A row passes it when the old side is the reverse
        transform of the new side. A row also passes it when the row is as the forward
        transform left it: no write changed the row after the cut over, and the old side is
        still correct.
        """
        if not self._has_transform(direction):
            raise MigrateError(f"The plan of {self._manifest.id} has no {direction} transform.")
        compared = 0
        keys: list[Any] = []
        for low, high in self._ranges():
            count, bad = self._bad_rows(low, high, direction)
            if direction == "reverse" and bad:
                bad = self._forward_bad(bad, low, high)
            compared += count
            keys.extend(row[self._manifest.key] for row in bad)
        # The database counts the mismatches of an expression transform, not the rows.
        rows = compared if self._manifest.hook(direction) else self._total()
        return self._record(_Check("full_diff", direction, rows, len(keys), None, keys))

    @property
    def _db(self) -> Any:
        return self._runtime.db

    def _total(self) -> int:
        return int(self._db.run(self._manifest.statement("total"))[0]["n"])

    def _record(self, check: _Check) -> dict[str, Any]:
        self._runtime.ledger.add_check(
            self._manifest.id,
            kind=check.kind,
            direction=check.direction,
            name=check.name,
            rows_compared=check.rows_compared,
            mismatches=check.mismatches,
            sample_keys=check.sample_keys,
        )
        return {
            "kind": check.kind,
            "direction": check.direction,
            "name": check.name,
            "rowsCompared": check.rows_compared,
            "mismatches": check.mismatches,
            "sampleKeys": list(check.sample_keys)[:20],
        }

    def _ranges(self) -> Iterator[tuple[Any, Any]]:
        size = self._manifest.backfill["batch"]
        low = None
        while True:
            statement = "rangeEndFirst" if low is None else "rangeEnd"
            binds = {"lo": low, "limit": size}
            high = self._db.run(self._manifest.statement(statement), binds)[0]["hi"]
            if high is None:
                return
            yield low, high
            low = high

    def _has_transform(self, direction: str) -> bool:
        return self._manifest.hook(direction) is not None or self._manifest.has_statement(
            f"diff{direction.capitalize()}"
        )

    def _bad_rows(self, low: Any, high: Any, direction: str) -> tuple[int, list[Row]]:
        """The count of the rows of a range, and the rows that are not the transform."""
        suffix = "First" if low is None else ""
        binds = {"lo": low, "hi": high}
        hook = self._manifest.hook(direction)
        if hook:
            rows = self._db.run(self._manifest.statement(f"selectRange{suffix}"), binds)
            return len(rows), [row for row in rows if not self._same(row, hook, direction)]
        name = f"diff{direction.capitalize()}"
        count = int(self._db.run(self._manifest.statement(f"{name}{suffix}"), binds)[0]["n"])
        if count == 0:
            return 0, []
        return 0, self._db.run(self._manifest.statement(f"{name}Rows{suffix}"), binds)

    def _forward_bad(self, rows: list[Row], low: Any, high: Any) -> list[Row]:
        """The rows that are not as the forward transform left them."""
        if not self._has_transform("forward"):
            return rows
        hook = self._manifest.hook("forward")
        if hook:
            return [row for row in rows if not self._same(row, hook, "forward")]
        key = self._manifest.key
        bad = {row[key] for row in self._bad_rows(low, high, "forward")[1]}
        return [row for row in rows if row[key] in bad]

    def _same(self, row: Row, hook: Hook, direction: str) -> bool:
        names = (self._manifest.key, *self._manifest.reads(direction))
        values = hook({name: row[name] for name in names})
        return all(
            compare_values(
                plain(self._sync.pick(values, column)), plain(row[column]), self._manifest.compare
            )
            for column in self._manifest.writes(direction)
        )
