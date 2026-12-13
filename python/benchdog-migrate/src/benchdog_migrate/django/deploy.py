"""The deploy phases of the Django migrations.

A pre-deploy migration runs before the new code is live. A post-deploy migration runs after it.
"""

import sys
from pathlib import Path
from typing import Any

from ..runtime.deploy import HEADER_MARKER, MARKER, post_deploy_source

__all__ = ["HEADER_MARKER", "MARKER", "pending", "post_deploy", "post_deploy_source", "pre_deploy"]


def post_deploy(migration: Any) -> bool:
    """True when the file of a migration says that it is a post-deploy migration."""
    module = sys.modules.get(type(migration).__module__)
    path = getattr(module, "__file__", None)
    if not path or not Path(path).is_file() or not str(path).endswith(".py"):
        return False
    return post_deploy_source(Path(path).read_text(encoding="utf-8"))


def pending(executor: Any, app: str) -> list[Any]:
    """The migrations of an app that the database does not have, in the order of the graph."""
    leaves = executor.loader.graph.leaf_nodes(app)
    plan = executor.migration_plan(leaves)
    return [migration for migration, backwards in plan if migration.app_label == app]


def pre_deploy(executor: Any, app: str) -> tuple[list[Any], list[Any]]:
    """The pending migrations of an app that the pre phase applies, and the ones that it holds.

    The pre phase stops before the first post-deploy migration. It also stops before a
    migration that needs a post-deploy migration of another app.
    """
    migrations = pending(executor, app)
    ready: list[Any] = []
    for migration in migrations:
        plan = executor.migration_plan([(app, migration.name)])
        if any(post_deploy(item) for item, backwards in plan):
            break
        ready.append(migration)
    return ready, migrations[len(ready) :]
