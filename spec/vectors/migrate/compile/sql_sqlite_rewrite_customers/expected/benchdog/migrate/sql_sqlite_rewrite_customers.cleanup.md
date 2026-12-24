# Cleanup of sql_sqlite_rewrite_customers

Do these steps in order. Step 9 is the point of no return.

## Before the cleanup PR

1. [ ] The phase is `soaking`, and the soak time (24 hours) is over.
2. [ ] The reverse check shows no mismatch: `npx benchdog-migrate verify sql_sqlite_rewrite_customers --direction reverse`.
3. [ ] No code reads or writes the table `customers`. Count the references, for the `--references` option of step 8.

## The cleanup PR

4. [ ] Remove each `runtime.read` call for `sql_sqlite_rewrite_customers`. Keep the code of the new side.
5. [ ] Remove the table `customers` from the schema or the models of the app. Step 6 writes the migration that removes them.
6. [ ] Run `benchdog migrate compile --contract` for the plan. Add the contract migration to the PR. It is a post-deploy migration.
7. [ ] A second person approves. Merge and deploy the PR. Do not run the post-deploy migrations yet.
8. [ ] Advance to `cleanup_merged`: `npx benchdog-migrate advance sql_sqlite_rewrite_customers --references 0 --approved-by <name>`.

## After the deploy

9. [ ] Run the post-deploy migrations. The contract migration checks the ledger and removes the table `customers`. Then run `npx benchdog-migrate tick`: it sets the phase to `contracted`.
10. [ ] In a second PR, remove the hook function, and delete `benchdog/migrate/sql_sqlite_rewrite_customers.lock.json` and the plan file.
11. [ ] Archive the flag `migrate.sql_sqlite_rewrite_customers`. Then close the migration: `npx benchdog-migrate advance sql_sqlite_rewrite_customers --flag-archived --scaffolding-removed`.
