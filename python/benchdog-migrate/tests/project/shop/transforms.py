"""The hooks of the plans of the shop app."""

from typing import Any


def split_name(row: dict[str, Any]) -> dict[str, Any]:
    """The forward hook of the plan django_split_customer_name."""
    parts = str(row["name"] or "").strip().split(" ", 1)
    return {
        "first_name": parts[0] or None,
        "last_name": parts[1] if len(parts) > 1 else None,
    }
