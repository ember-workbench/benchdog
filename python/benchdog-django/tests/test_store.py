import pytest
from benchdog.store_contract import STORE_CONTRACT, StoreCase

from benchdog_django.models import Approval
from benchdog_django.store import DjangoApprovalStore, DjangoStore


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize("case", STORE_CONTRACT, ids=lambda case: case.__name__)
def test_django_store(case: StoreCase) -> None:
    case(DjangoStore())


@pytest.mark.django_db
def test_an_approval_is_decided_once() -> None:
    approvals = DjangoApprovalStore()
    approval = {
        "id": "a1",
        "environment": "production",
        "state": "pending",
        "requestedBy": "eve",
        "requestedAt": "2026-12-01T00:00:00.000Z",
        "reason": "ship",
        "decidedBy": None,
        "change": {"kind": "deleteFlag", "key": "a"},
    }
    approvals.create(approval)
    # A pending request, and a request from before migration 0002, have no decision time.
    assert approvals.list("production", "pending") == [{**approval, "decidedAt": None}]

    decision = {
        "state": "approved",
        "decidedBy": "amy",
        "decisionReason": "ok",
        "decidedAt": "2026-12-01T01:00:00.000Z",
    }
    assert approvals.decide("production", "a1", decision) == {**approval, **decision}
    assert approvals.decide("production", "a1", decision) is None
    approvals.set_state("production", "a1", "applied")
    assert approvals.get("production", "a1") == {**approval, **decision, "state": "applied"}
    assert Approval.objects.get(uid="a1").decided_at == "2026-12-01T01:00:00.000Z"
    assert approvals.list("production", "pending") == []
    assert approvals.get("development", "a1") is None
