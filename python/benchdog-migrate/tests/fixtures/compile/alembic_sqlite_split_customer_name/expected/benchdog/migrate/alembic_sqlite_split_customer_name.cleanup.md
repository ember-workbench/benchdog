# Cleanup of alembic_sqlite_split_customer_name

Do these steps in order. Step 9 is the point of no return.

## Before the cleanup PR

1. [ ] The phase is `soaking`, and the soak time (24 hours) is over.
2. [ ] The reverse check shows no mismatch: `benchdog-migrate verify alembic_sqlite_split_customer_name --direction reverse`.
3. [ ] No code reads or writes `customers.name`. Count the references, for the `--references` option of step 8.

## The cleanup PR

4. [ ] Remove each `benchdog_migrate.sqlalchemy.read` call for `alembic_sqlite_split_customer_name`. Keep the code of the new side.
5. [ ] Remove `customers.name` from the schema or the models of the app. Step 6 writes the migration that removes them.
6. [ ] Run `benchdog migrate compile --contract` for the plan. Add the contract migration to the PR. It is a post-deploy migration.
7. [ ] A second person approves. Merge and deploy the PR. Do not run the post-deploy migrations yet.
8. [ ] Advance to `cleanup_merged`: `benchdog-migrate advance alembic_sqlite_split_customer_name --references 0 --approved-by <name>`.

## After the deploy

9. [ ] Run the post-deploy migrations. The contract migration checks the ledger and removes `customers.name`. Then run `benchdog-migrate tick`: it sets the phase to `contracted`.
10. [ ] In a second PR, remove the hook function, and delete `benchdog/migrate/alembic_sqlite_split_customer_name.lock.json` and the plan file.
11. [ ] Archive the flag `migrate.alembic_sqlite_split_customer_name`. Then close the migration: `benchdog-migrate advance alembic_sqlite_split_customer_name --flag-archived --scaffolding-removed`.
