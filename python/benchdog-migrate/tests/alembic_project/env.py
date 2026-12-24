"""The Alembic environment of the SQLAlchemy runtime tests.

It makes an engine of its own for each run, as the env.py of an app does.
"""

from alembic import context
from sqlalchemy import create_engine, pool

config = context.config
url = config.get_main_option("sqlalchemy.url")
assert url is not None
engine = create_engine(
    url, poolclass=pool.NullPool, connect_args=config.attributes.get("connect_args", {})
)
with engine.connect() as connection:
    context.configure(connection=connection, target_metadata=None)
    with context.begin_transaction():
        context.run_migrations()
