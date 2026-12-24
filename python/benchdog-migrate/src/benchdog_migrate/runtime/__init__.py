"""The runtime of Benchdog Migrate that does not know the framework of the app.

The ledger, the phase control, the backfill, the checks and the admin API use a small `Db`
protocol. `benchdog_migrate.django` and `benchdog_migrate.sqlalchemy` give the database, the
dual-write hooks and the commands. An app does not import this package.
"""
