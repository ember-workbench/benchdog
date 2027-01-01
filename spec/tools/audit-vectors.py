"""Writes vectors/audit.json and vectors/authz/audit.json: audit entries, their canonical JSON, their hashes, and chains.

The canonical JSON here is RFC 8785 (JCS) for the values that audit entries hold: objects,
arrays, strings, booleans, null, integers, and decimals with a short form. Python's json module
gives the same bytes for these values (keys in the vectors are ASCII, so code point order is the
same as UTF-16 order). The TypeScript, Ruby and Python cores must give the same strings and
hashes with their own code.

    python3 spec/tools/audit-vectors.py
"""

import copy
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
GENESIS = "0" * 64


def canonical(value: object) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def seal(entry: dict, prev_hash: str) -> dict:
    body = {**entry, "prevHash": prev_hash}
    body["hash"] = hashlib.sha256(canonical(body).encode("utf-8")).hexdigest()
    return body


entries = [
    {
        "seq": 1,
        "at": "2026-12-01T12:00:00Z",
        "environment": "production",
        "flag": "new-checkout",
        "action": "flag.create",
        "actor": {"id": "user:42", "name": "Joe"},
        "source": "dashboard",
        "reason": "Add the flag",
        "before": None,
        "after": {"key": "new-checkout", "gates": {"percentageOfActors": 5}},
    },
    {
        "seq": 2,
        "at": "2026-12-02T09:30:00Z",
        "environment": "production",
        "flag": "new-checkout",
        "action": "flag.update",
        "actor": {"id": "user:7", "name": "Zoë"},
        "source": "api",
        "reason": "Ramp to 33.333% — see \"launch plan\"\nstep 2 🚩",
        "before": {"gates": {"percentageOfActors": 5}},
        "after": {"gates": {"percentageOfActors": 33.333, "percentageOfTime": 0.5}},
    },
    {
        "seq": 3,
        "at": "2026-12-03T00:00:00Z",
        "environment": "production",
        "flag": "new-checkout",
        "action": "schedule.apply",
        "actor": {"id": "benchdog:worker"},
        "source": "worker",
        "before": {"gates": {"percentageOfActors": 33.333}},
        "after": {"gates": {"percentageOfActors": 100, "actors": ["user:1", "user:2"]}, "enabled": True},
    },
    {
        "seq": 4,
        "at": "2026-12-04T08:00:00Z",
        "environment": "production",
        "flag": "new-checkout",
        "action": "rollout.step",
        "actor": {"id": "benchdog:rollout"},
        "source": "worker",
        "reason": "Exposure 0.25 to 0.5",
        "before": {"key": "new-checkout", "gates": {"percentageOfActors": 25}},
        "after": {"key": "new-checkout", "gates": {"percentageOfActors": 50}},
    },
]

chain = []
prev = GENESIS
for e in entries:
    sealed = seal(e, prev)
    chain.append(sealed)
    prev = sealed["hash"]

singles = [
    {
        "name": f"entry {s['seq']}",
        "entry": {k: v for k, v in s.items() if k != "hash"},
        "canonical": canonical({k: v for k, v in s.items() if k != "hash"}),
        "hash": s["hash"],
    }
    for s in chain
]

tampered = copy.deepcopy(chain)
tampered[1]["reason"] = "Ramp to 50%"

relinked = copy.deepcopy(chain)
relinked[1]["reason"] = "Ramp to 50%"
relinked[1] = seal({k: v for k, v in relinked[1].items() if k not in ("hash", "prevHash")}, chain[0]["hash"])

gap = [
    *copy.deepcopy(chain[:1]),
    seal({k: v for k, v in chain[2].items() if k not in ("hash", "prevHash")}, chain[0]["hash"]),
]

chains = [
    {"name": "a valid chain", "entries": chain, "expect": {"valid": True}},
    {"name": "an empty chain is valid", "entries": [], "expect": {"valid": True}},
    {"name": "a changed field breaks its hash", "entries": tampered, "expect": {"valid": False, "seq": 2, "error": "HASH_MISMATCH"}},
    {"name": "a resealed entry breaks the next link", "entries": relinked, "expect": {"valid": False, "seq": 3, "error": "PREV_HASH_MISMATCH"}},
    {"name": "a missing entry breaks the sequence", "entries": gap, "expect": {"valid": False, "seq": 3, "error": "SEQ_GAP"}},
    {"name": "a wrong first link", "entries": [seal({k: v for k, v in chain[0].items() if k not in ("hash", "prevHash")}, "f" * 64)], "expect": {"valid": False, "seq": 1, "error": "PREV_HASH_MISMATCH"}},
]

doc = {
    "description": "Audit entries: canonical JSON (RFC 8785) and SHA-256 hashes, and chain verification.",
    "genesis": GENESIS,
    "entries": singles,
    "chains": chains,
}
(ROOT / "vectors" / "audit.json").write_text(json.dumps(doc, indent=2, ensure_ascii=False) + "\n")
print(f"{len(singles)} entries, {len(chains)} chains")

# Authz (SPEC 11.10): the same chain rules, with environment "authz" and the authz actions.
authz_entries = [
    {
        "seq": 1,
        "at": "2026-12-03T10:00:00Z",
        "environment": "authz",
        "action": "authz.role.create",
        "actor": {"id": "user:42", "name": "Joe"},
        "source": "dashboard",
        "reason": "Auditors read invoices",
        "before": None,
        "after": {"name": "auditor", "permissions": ["invoice.read", "audit.*"]},
    },
    {
        "seq": 2,
        "at": "2026-12-03T10:05:00Z",
        "environment": "authz",
        "action": "authz.grant.create",
        "actor": {"id": "user:42", "name": "Joe"},
        "source": "dashboard",
        "before": None,
        "after": {"subject": "auth0|65f0", "role": "auditor", "effect": "allow", "tenant": "org_acme"},
    },
    {
        "seq": 3,
        "at": "2026-12-03T11:00:00Z",
        "environment": "authz",
        "action": "authz.grant.delete",
        "actor": {"id": "scim:workos"},
        "source": "external",
        "reason": "Directory sync: user left the group",
        "before": {"subject": "auth0|65f0", "role": "auditor", "effect": "allow", "tenant": "org_acme"},
        "after": None,
    },
]
authz_chain = []
prev = GENESIS
for e in authz_entries:
    sealed = seal(e, prev)
    authz_chain.append(sealed)
    prev = sealed["hash"]
authz_tampered = copy.deepcopy(authz_chain)
authz_tampered[0]["after"]["permissions"].append("*")
authz_doc = {
    "description": "Authz audit entries (SPEC 11.10): canonical JSON (RFC 8785), SHA-256 hashes and chains.",
    "genesis": GENESIS,
    "entries": [
        {
            "name": f"authz entry {s['seq']}",
            "entry": {k: v for k, v in s.items() if k != "hash"},
            "canonical": canonical({k: v for k, v in s.items() if k != "hash"}),
            "hash": s["hash"],
        }
        for s in authz_chain
    ],
    "chains": [
        {"name": "a valid authz chain", "entries": authz_chain, "expect": {"valid": True}},
        {"name": "a role with one more permission breaks its hash", "entries": authz_tampered, "expect": {"valid": False, "seq": 1, "error": "HASH_MISMATCH"}},
    ],
}
(ROOT / "vectors" / "authz" / "audit.json").write_text(json.dumps(authz_doc, indent=2, ensure_ascii=False) + "\n")
print(f"{len(authz_doc['entries'])} authz entries, {len(authz_doc['chains'])} authz chains")
