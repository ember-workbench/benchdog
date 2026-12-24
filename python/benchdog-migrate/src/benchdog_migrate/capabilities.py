"""What each store can do."""

from collections.abc import Mapping
from typing import Final

from .types import Capabilities, StoreName, Throttle

_SQL_THROTTLE: Final[tuple[Throttle, ...]] = (
    "replication_lag",
    "lock_waits",
    "load",
    "observe_guard",
    "fixed",
)

CAPABILITIES: Final[Mapping[StoreName, Capabilities]] = {
    "postgres": {
        "transactionalDdl": True,
        "triggerSync": True,
        "serverSideTransform": True,
        "partialBatchSuccess": False,
        "asyncApply": False,
        "softDeleteWindowDays": 0,
        "throttle": [*_SQL_THROTTLE],
    },
    "mysql": {
        "transactionalDdl": False,
        "triggerSync": True,
        "serverSideTransform": True,
        "partialBatchSuccess": False,
        "asyncApply": False,
        "softDeleteWindowDays": 0,
        "throttle": [*_SQL_THROTTLE],
    },
    "sqlite": {
        "transactionalDdl": True,
        "triggerSync": True,
        "serverSideTransform": True,
        "partialBatchSuccess": False,
        "asyncApply": False,
        "softDeleteWindowDays": 0,
        "throttle": ["observe_guard", "fixed"],
    },
    "redis": {
        "transactionalDdl": False,
        "triggerSync": False,
        "serverSideTransform": False,
        "partialBatchSuccess": False,
        "asyncApply": False,
        "softDeleteWindowDays": 0,
        "throttle": ["observe_guard", "fixed"],
    },
    "salesforce": {
        "transactionalDdl": False,
        "triggerSync": True,
        "serverSideTransform": False,
        "partialBatchSuccess": True,
        "asyncApply": True,
        "softDeleteWindowDays": 15,
        "throttle": ["api_allocation", "observe_guard", "fixed"],
    },
}
"""What each store can do. The plan validator refuses a plan that asks for more."""
