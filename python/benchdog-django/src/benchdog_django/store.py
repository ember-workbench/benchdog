"""The flag store and the approval store on the Django ORM."""

import json
import random
import time
from typing import Any

from benchdog.store import next_audit_entry
from django.db import IntegrityError, OperationalError, transaction
from django.db.models import Max

from .models import Approval, AuditEntry, Flag, Segment

MAX_RETRIES = 20
CONFLICTS = ("locked", "deadlock", "could not serialize")


def _conflict(error: Exception) -> bool:
    """Did another writer take the same seq, or hold a lock?"""
    return isinstance(error, IntegrityError) or any(c in str(error).lower() for c in CONFLICTS)


class DjangoStore:
    """A Benchdog flag store on the Django ORM. Each write is one transaction: it reads the last
    audit entry, appends the next entry and applies the change. The unique ``(environment, seq)``
    stops two writers from taking the same seq, and the second writer tries again."""

    def load(self, environment: str) -> dict[str, Any]:
        flags = Flag.objects.filter(environment=environment).order_by("pk")
        segments = Segment.objects.filter(environment=environment).order_by("pk")
        return {
            "environment": environment,
            "flags": {row.key: json.loads(row.data) for row in flags},
            "segments": {row.name: json.loads(row.data) for row in segments},
        }

    def version(self, environment: str) -> str:
        last = AuditEntry.objects.filter(environment=environment).aggregate(Max("seq"))
        return str(last["seq__max"] or 0)

    def write(
        self, environment: str, change: dict[str, Any], audit: dict[str, Any]
    ) -> dict[str, Any]:
        attempt = 0
        while True:
            try:
                with transaction.atomic():
                    return self._write(environment, change, audit)
            except (IntegrityError, OperationalError) as error:
                attempt += 1
                if attempt > MAX_RETRIES or not _conflict(error):
                    raise
                time.sleep(random.random() * 0.01 * attempt)

    def _write(
        self, environment: str, change: dict[str, Any], audit: dict[str, Any]
    ) -> dict[str, Any]:
        row = AuditEntry.objects.filter(environment=environment).order_by("-seq").first()
        last = json.loads(row.data) if row else None
        flag_set = self.load(environment)
        entry = next_audit_entry(environment, last, flag_set, change, audit, time.time())
        # The entry goes in first: if another writer took this seq, the write stops here.
        AuditEntry.objects.create(environment=environment, seq=entry["seq"], data=json.dumps(entry))
        kind = change["kind"]
        if kind == "putFlag":
            data = json.dumps(change["flag"])
            key = change["flag"]["key"]
            Flag.objects.update_or_create(environment=environment, key=key, defaults={"data": data})
        elif kind == "deleteFlag":
            Flag.objects.filter(environment=environment, key=change["key"]).delete()
        elif kind == "putSegment":
            data = json.dumps(change["expression"])
            Segment.objects.update_or_create(
                environment=environment, name=change["name"], defaults={"data": data}
            )
        else:
            Segment.objects.filter(environment=environment, name=change["name"]).delete()
        return entry

    def audit_log(self, environment: str) -> list[dict[str, Any]]:
        rows = AuditEntry.objects.filter(environment=environment).order_by("seq")
        return [json.loads(row.data) for row in rows]


def _approval(row: Approval) -> dict[str, Any]:
    approval: dict[str, Any] = json.loads(row.data)
    return {**approval, "state": row.state, "decidedAt": row.decided_at}


class DjangoApprovalStore:
    """Approval requests on the Django ORM, so that each process of the app sees them."""

    def create(self, approval: dict[str, Any]) -> None:
        Approval.objects.create(
            environment=approval["environment"],
            uid=approval["id"],
            state=approval["state"],
            requested_at=approval["requestedAt"],
            data=json.dumps(approval),
        )

    def get(self, environment: str, id: str) -> dict[str, Any] | None:
        row = Approval.objects.filter(environment=environment, uid=id).first()
        return _approval(row) if row else None

    def list(self, environment: str, state: str | None = None) -> list[dict[str, Any]]:
        rows = Approval.objects.filter(environment=environment)
        if state is not None:
            rows = rows.filter(state=state)
        return [_approval(row) for row in rows.order_by("requested_at", "pk")]

    def decide(self, environment: str, id: str, decision: dict[str, Any]) -> dict[str, Any] | None:
        row = Approval.objects.filter(environment=environment, uid=id, state="pending").first()
        if row is None:
            return None
        approval = {**_approval(row), **decision}
        # The update checks the state again, so only one of two deciders changes the row.
        pending = Approval.objects.filter(pk=row.pk, state="pending")
        changed = pending.update(
            state=approval["state"], decided_at=approval.get("decidedAt"), data=json.dumps(approval)
        )
        if not changed:
            return None
        return approval

    def set_state(self, environment: str, id: str, state: str) -> None:
        Approval.objects.filter(environment=environment, uid=id).update(state=state)
