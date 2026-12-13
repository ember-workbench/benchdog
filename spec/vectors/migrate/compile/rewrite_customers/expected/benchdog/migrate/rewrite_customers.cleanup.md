# Cleanup of rewrite_customers

Do these steps in order. Step 9 is the point of no return.

## Before the cleanup PR

1. [ ] The phase is `soaking`, and the soak time (24 hours) is over.
2. [ ] The reverse check shows no mismatch: `bundle exec benchdog-migrate verify rewrite_customers --direction reverse`.
3. [ ] No code reads or writes the table `customers`. Count the references, for the `--references` option of step 8.

## The cleanup PR

4. [ ] Remove each `Benchdog::Migrate.read` call for `rewrite_customers`. Keep the code of the new side.
5. [ ] Remove the model `Customer` from the app.
6. [ ] Run `benchdog migrate compile --contract` for the plan. Add the contract migration to the PR. It is a post-deploy migration.
7. [ ] A second person approves. Merge and deploy the PR. Do not run the post-deploy migrations yet.
8. [ ] Advance to `cleanup_merged`: `bundle exec benchdog-migrate advance rewrite_customers --references 0 --approved-by <name>`.

## After the deploy

9. [ ] Run the post-deploy migrations. The contract migration checks the ledger, removes the table `customers` and sets the phase to `contracted`.
10. [ ] In a second PR, remove the ignore line and the hook class, and delete `benchdog/migrate/rewrite_customers.lock.json` and the plan file.
11. [ ] Archive the flag `migrate.rewrite_customers`. Then close the migration: `bundle exec benchdog-migrate advance rewrite_customers --flag-archived --scaffolding-removed`.
