"""The deploy phases of the Alembic migrations.

A pre-deploy migration runs before the new code is live. A post-deploy migration runs after it.
The docstring of a post-deploy migration contains `(post-deploy)` or the line
`benchdog:phase post`. The compiler writes the two in each contract migration.
"""

from pathlib import Path
from typing import Any

from ..runtime.deploy import post_deploy_source
from ..runtime.errors import MigrateError


def post_deploy(revision: Any) -> bool:
    """True when the file of a revision says that it is a post-deploy migration."""
    path = getattr(revision, "path", None)
    if not path or not Path(path).is_file():
        return False
    return post_deploy_source(Path(path).read_text(encoding="utf-8"))


def pending(config: Any) -> list[Any]:
    """The revisions that the database does not have, from the oldest to the newest.

    `config` is the `alembic.config.Config` of the app. The history must have one head.
    """
    from alembic.runtime.environment import EnvironmentContext
    from alembic.script import ScriptDirectory

    script = ScriptDirectory.from_config(config)
    if len(script.get_heads()) > 1:
        raise MigrateError(
            "The Alembic history has more than one head. Merge the heads, then run the deploy."
        )
    current: list[str] = []

    def read(heads: tuple[str, ...], context: Any) -> list[Any]:
        current.extend(heads)
        return []

    with EnvironmentContext(config, script, fn=read):
        script.run_env()
    revisions = list(script.walk_revisions())[::-1]
    names = [revision.revision for revision in revisions]
    done = max((names.index(name) + 1 for name in current if name in names), default=0)
    return revisions[done:]


def pre_deploy(config: Any) -> tuple[list[Any], list[Any]]:
    """The pending revisions that the pre phase applies, and the ones that it holds.

    The pre phase stops before the first post-deploy migration.
    """
    revisions = pending(config)
    ready: list[Any] = []
    for revision in revisions:
        if post_deploy(revision):
            break
        ready.append(revision)
    return ready, revisions[len(ready) :]


def deploy(config: Any, phase: str) -> tuple[list[str], list[str]]:
    """Applies the migrations of a deploy phase: "pre" or "post".

    It gives the revisions that it applied and the ones that it held.
    """
    from alembic import command

    ready, held = (pending(config), []) if phase == "post" else pre_deploy(config)
    if ready:
        command.upgrade(config, ready[-1].revision)
    return [item.revision for item in ready], [item.revision for item in held]
