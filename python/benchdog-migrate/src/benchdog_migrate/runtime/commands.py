"""The commands of the phase control. Each framework layer has a command line for them."""

import argparse
import json
import os
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Final

from .. import GATES, gate_open, next_phase
from .._lookup import find
from .backfill import BackfillRunner
from .control import AUTOMATION, Control
from .errors import MigrateError
from .manifest import Row
from .verify import Verifier

if TYPE_CHECKING:
    from .core import Runtime

USAGE = """\
The phase control of Benchdog Migrate.

  plan                 Add each compiled plan to the ledger.
  status [id]          Show the phase of each migration, or the facts of one.
  advance <id>         Go to the next phase. The gates must be open.
  retreat <id> --to P  Go back to the phase P.
  rollback <id>        Stop the migration. The app uses only the old side.
  pause|resume|retry|fail <id>
  ramp <id> <percent>  Set the percent of the reads that use the new side.
  backfill <id>        Run the backfill in this process.
  verify <id>          Run the invariants and the full diff.
  events <id>          Show the audit trail.
"""


def add_arguments(parser: argparse.ArgumentParser) -> None:
    """Adds the arguments of the commands to a parser."""
    parser.add_argument("command", nargs="?")
    parser.add_argument("id", nargs="?")
    parser.add_argument("extra", nargs="?")
    parser.add_argument(
        "--actor", help="Who does the action. The default is $BENCHDOG_ACTOR or $USER."
    )
    parser.add_argument(
        "--automation", action="store_true", help="The actor is automation, not a person."
    )
    parser.add_argument("--approved-by", help="The second person, for cut_over and cleanup_merged.")
    parser.add_argument("--reason")
    parser.add_argument("--to", metavar="PHASE")
    parser.add_argument("--direction", choices=["forward", "reverse"], default="forward")
    parser.add_argument(
        "--references", type=int, help="The count of the code references to the old side."
    )
    parser.add_argument("--flag-archived", action="store_true")
    parser.add_argument("--scaffolding-removed", action="store_true")
    parser.add_argument("--budget", type=int, metavar="SECONDS")
    parser.add_argument("--json", action="store_true")


@dataclass(frozen=True)
class _Call:
    """One command: its name, its arguments and the actor."""

    command: str
    id: str | None
    extra: str | None
    actor: Mapping[str, str]
    reason: str | None


class Commands:
    """Runs one command. `write` gets each line of the output.

    A refusal of the phase machine raises `Refused`. An error raises `MigrateError`.
    """

    def __init__(
        self, runtime: "Runtime", options: Mapping[str, Any], write: Callable[[str], Any]
    ) -> None:
        self._runtime = runtime
        self._options = options
        self._write = write

    def run(self, command: str, id: str | None, extra: str | None) -> None:
        # The reason and the actor come first: a bad option fails before any work.
        reason = self._options["reason"]
        actor = self._actor()
        handler = find(_COMMANDS, command)
        if handler is None:
            raise MigrateError(f"Unknown command {command}.")
        handler(self, _Call(command, id, extra, actor, reason))

    def _plan(self, call: "_Call") -> None:
        for manifest in self._runtime.manifests.values():
            self._show(Control(self._runtime, manifest).register(call.actor))

    def _statuses(self, call: "_Call") -> None:
        if call.id:
            self._status(call.id)
            return
        for row in self._runtime.ledger.all():
            self._show(row)

    def _advance(self, call: "_Call") -> None:
        result = self._control(call.id).advance(
            call.actor,
            approval=self._options["approved_by"],
            attest=self._attest(),
            reason=call.reason,
        )
        self._moved(result)

    def _retreat(self, call: "_Call") -> None:
        if not self._options["to"]:
            raise MigrateError("Give the phase with --to.")
        control = self._control(call.id)
        self._moved(control.retreat(self._options["to"], call.actor, reason=call.reason))

    def _rollback(self, call: "_Call") -> None:
        control = self._control(call.id)
        self._moved(control.rollback(call.actor, reason=call.reason))

    def _change(self, call: "_Call") -> None:
        control = self._control(call.id)
        self._moved(control.change(call.command, call.actor, reason=call.reason))

    def _ramp(self, call: "_Call") -> None:
        control = self._control(call.id)
        percent = control.ramp(_percent(call.extra), call.actor, reason=call.reason)
        self._write(f"{call.id}: read percent {percent}")

    def _on_backfill(self, call: "_Call") -> None:
        self._backfill(self._control(call.id))

    def _on_verify(self, call: "_Call") -> None:
        self._verify(self._control(call.id))

    def _on_events(self, call: "_Call") -> None:
        self._events(self._control(call.id))

    def _attest(self) -> dict[str, Any]:
        attest: dict[str, Any] = {}
        if self._options["references"] is not None:
            attest["referenceCount"] = self._options["references"]
        if self._options["flag_archived"]:
            attest["flagArchived"] = True
        if self._options["scaffolding_removed"]:
            attest["scaffoldingRemoved"] = True
        return attest

    def _actor(self) -> Mapping[str, str]:
        if self._options["automation"]:
            return AUTOMATION
        name = self._options["actor"] or os.environ.get("BENCHDOG_ACTOR")
        return {"kind": "person", "id": name or os.environ.get("USER") or "unknown"}

    def _control(self, id: str | None) -> Control:
        if id is None:
            raise MigrateError("Give the id of a migration.")
        return Control(self._runtime, self._runtime.manifest(id))

    def _show(self, row: Row) -> None:
        self._write(
            f"{row['id']:<32} {row['phase']:<16} {row['status']:<8} read {row['read_percent']}%"
        )

    def _moved(self, result: Mapping[str, Any]) -> None:
        self._write(f"{result['phase']} ({result['status']})")

    def _status(self, id: str) -> None:
        control = self._control(id)
        row = control.row()
        facts: Any = control.facts(row, self._attest())
        to = next_phase(row["phase"])
        policy = control.manifest.policy
        closed = [gate for gate in GATES[to] if not gate_open(gate, facts, policy)] if to else []
        if self._options["json"]:
            document = {"migration": row, "facts": facts, "next": to, "closedGates": closed}
            self._write(json.dumps(document, indent=2, default=str))
            return
        self._show(row)
        self._write(f"next: {to or 'none'}")
        self._write(f"closed gates: {', '.join(closed) if closed else 'none'}")
        for name, value in facts.items():
            self._write(f"  {name}: {value!r}")

    def _backfill(self, control: Control) -> None:
        runner = BackfillRunner(self._runtime, control.manifest)
        outcome = runner.run(budget_seconds=self._options["budget"])
        job = self._runtime.ledger.job(control.id, "backfill")
        self._write(f"backfill {outcome}: {job['rows_done'] if job else 0} rows")

    def _verify(self, control: Control) -> None:
        verifier = Verifier(self._runtime, control.manifest)
        for check in verifier.run(self._options["direction"]):
            keys = ""
            if check["sampleKeys"]:
                keys = f" (keys {', '.join(str(key) for key in check['sampleKeys'])})"
            self._write(
                f"{check['kind']} {check['name'] or check['direction']}: "
                f"{check['mismatches']} mismatches in {check['rowsCompared']} rows{keys}"
            )

    def _events(self, control: Control) -> None:
        ledger = self._runtime.ledger
        for event in ledger.events(control.id):
            approved = f", approved by {event['approved_by']}" if event["approved_by"] else ""
            self._write(
                f"{event['at']} {event['action']} {event['from_phase']} -> {event['to_phase']} "
                f"({event['to_status']}) by {event['actor_kind']} {event['actor_id']}{approved}"
            )
        whole = ledger.events_valid(control.id)
        self._write(
            "The audit trail is whole." if whole else "The audit trail does NOT match its hashes."
        )


def refusal(code: str, missing: list[str]) -> str:
    """The line that a command line shows for a refusal."""
    gates = f" (closed gates: {', '.join(missing)})" if missing else ""
    return f"Refused: {code}{gates}"


def _percent(text: str | None) -> int:
    try:
        return int(text or "")
    except ValueError:
        raise MigrateError("The percent must be a whole number from 0 to 100.") from None


_COMMANDS: Final[Mapping[str, Callable[[Commands, _Call], None]]] = {
    "plan": Commands._plan,
    "status": Commands._statuses,
    "advance": Commands._advance,
    "retreat": Commands._retreat,
    "rollback": Commands._rollback,
    "pause": Commands._change,
    "resume": Commands._change,
    "retry": Commands._change,
    "fail": Commands._change,
    "ramp": Commands._ramp,
    "backfill": Commands._on_backfill,
    "verify": Commands._on_verify,
    "events": Commands._on_events,
}
