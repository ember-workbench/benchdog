# Cleanup of redis_sqlite_sessions

Do these steps in order. Step 9 is the point of no return.

## Before the cleanup PR

1. [ ] The phase is `soaking`, and the soak time (24 hours) is over.
2. [ ] The reverse check shows no mismatch: `npx benchdog-migrate verify redis_sqlite_sessions --direction reverse`.
3. [ ] No code reads or writes `session.user_id`, `session.data`, `session.seen_at`. Count the references, for the `--references` option of step 8.

## The cleanup PR

4. [ ] Remove each `runtime.read` call for `redis_sqlite_sessions`. Keep the code of the new side.
5. [ ] Remove `session.user_id`, `session.data`, `session.seen_at` from the schema or the models of the app. Step 6 writes the migration that removes them.
6. [ ] Run `benchdog migrate compile --contract` for the plan. Add the contract migration to the PR. It is a post-deploy migration.
7. [ ] A second person approves. Merge and deploy the PR. Do not run the post-deploy migrations yet.
8. [ ] Advance to `cleanup_merged`: `npx benchdog-migrate advance redis_sqlite_sessions --references 0 --approved-by <name>`.

## After the deploy

9. [ ] Run the post-deploy migrations. The contract migration checks the ledger and removes `session.user_id`, `session.data`, `session.seen_at`. Then run `npx benchdog-migrate tick`: it sets the phase to `contracted`.
10. [ ] In a second PR, remove the hook function, and delete `benchdog/migrate/redis_sqlite_sessions.lock.json` and the plan file.
11. [ ] Archive the flag `migrate.redis_sqlite_sessions`. Then close the migration: `npx benchdog-migrate advance redis_sqlite_sessions --flag-archived --scaffolding-removed`.
