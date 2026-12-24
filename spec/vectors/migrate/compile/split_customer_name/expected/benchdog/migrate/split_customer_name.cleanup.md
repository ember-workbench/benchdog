# Cleanup of split_customer_name

Do these steps in order. Step 9 is the point of no return.

## Before the cleanup PR

1. [ ] The phase is `soaking`, and the soak time (24 hours) is over.
2. [ ] The reverse check shows no mismatch: `bundle exec benchdog-migrate verify split_customer_name --direction reverse`.
3. [ ] No code reads or writes `customers.name`. Count the references, for the `--references` option of step 8.

## The cleanup PR

4. [ ] Remove each `Benchdog::Migrate.read` call for `split_customer_name`. Keep the code of the new side.
5. [ ] Add `self.ignored_columns += %w[name]` to `Customer`.
6. [ ] Run `benchdog migrate compile --contract` for the plan. Add the contract migration to the PR. It is a post-deploy migration.
7. [ ] A second person approves. Merge and deploy the PR. Do not run the post-deploy migrations yet.
8. [ ] Advance to `cleanup_merged`: `bundle exec benchdog-migrate advance split_customer_name --references 0 --approved-by <name>`.

## After the deploy

9. [ ] Run the post-deploy migrations. The contract migration checks the ledger, removes `customers.name` and sets the phase to `contracted`.
10. [ ] In a second PR, remove the ignore line and the hook class, and delete `benchdog/migrate/split_customer_name.lock.json` and the plan file.
11. [ ] Archive the flag `migrate.split_customer_name`. Then close the migration: `bundle exec benchdog-migrate advance split_customer_name --flag-archived --scaffolding-removed`.
