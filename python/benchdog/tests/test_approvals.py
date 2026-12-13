from benchdog.approvals import MemoryApprovalStore

REQUEST = {
    "id": "a1",
    "environment": "production",
    "state": "pending",
    "requestedBy": "eve",
    "requestedAt": "2026-12-01T00:00:00.000Z",
    "reason": "Staging is clean",
    "decidedBy": None,
    "change": {"kind": "deleteFlag", "key": "a"},
}


# Console API data PRD, DEC-7: the store keeps the time of the decision.
def test_the_store_keeps_the_decision_time_and_decides_once() -> None:
    store = MemoryApprovalStore()
    store.create(REQUEST)
    decision = {
        "state": "rejected",
        "decidedBy": "amy",
        "decisionReason": "not now",
        "decidedAt": "2026-12-01T01:00:00.000Z",
    }
    assert store.decide("production", "a1", decision) == {**REQUEST, **decision}
    assert store.decide("production", "a1", decision) is None
    assert store.list("production", "rejected") == [{**REQUEST, **decision}]
    assert store.list("production", "pending") == []
