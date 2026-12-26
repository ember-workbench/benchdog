"""The audit hash chain (SPEC section 8)."""

import hashlib
import json
import math
from typing import Any

GENESIS_HASH = "0" * 64


def canonical_json(value: Any) -> str:
    """Canonical JSON (RFC 8785): keys in UTF-16 code unit order, no white space, and numbers in
    their shortest form (an integral float has no ``.0``)."""
    if isinstance(value, dict):
        keys = sorted(value, key=lambda k: str(k).encode("utf-16-be"))
        return (
            "{"
            + ",".join(
                f"{json.dumps(str(k), ensure_ascii=False)}:{canonical_json(value[k])}" for k in keys
            )
            + "}"
        )
    if isinstance(value, list):
        return "[" + ",".join(canonical_json(v) for v in value) + "]"
    if isinstance(value, float):
        return _canonical_float(value)
    return json.dumps(value, ensure_ascii=False)


def _canonical_float(value: float) -> str:
    if not math.isfinite(value):
        raise ValueError(f"Canonical JSON has no form for {value}")
    return str(int(value)) if value == math.floor(value) and abs(value) < 1e21 else repr(value)


def hash_entry(entry: dict[str, Any]) -> str:
    """The SHA-256 of the entry without its ``hash`` field."""
    body = {k: v for k, v in entry.items() if k != "hash"}
    return hashlib.sha256(canonical_json(body).encode("utf-8")).hexdigest()


def _entry_error(entry: dict[str, Any], index: int, prev: str) -> str | None:
    if entry.get("seq") != index + 1:
        return "SEQ_GAP"
    if entry.get("prevHash") != prev:
        return "PREV_HASH_MISMATCH"
    return None if hash_entry(entry) == entry.get("hash") else "HASH_MISMATCH"


def verify_chain(entries: list[dict[str, Any]]) -> dict[str, Any]:
    """Checks a chain in order (SPEC section 8)."""
    prev = GENESIS_HASH
    for index, entry in enumerate(entries):
        error = _entry_error(entry, index, prev)
        if error:
            return {"valid": False, "seq": entry.get("seq"), "error": error}
        prev = entry["hash"]
    return {"valid": True}
