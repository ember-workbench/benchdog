---
name: benchdog-migrate-cleanup
description: Remove the old side of a Benchdog Migrate migration after the soak, in two pull requests - the cleanup PR with the contract migration, then the PR that removes the scaffolding. Use when a migration is in the soaking phase and the person asks you to clean up, contract, finish or close it.
---

# Cleanup of a Benchdog Migrate migration

The cleanup removes the old columns, or the old table of a table rewrite. There is no way back
from the contract migration without a restore. Work in small steps, and stop when a check fails.

## Rules

- Do not merge a pull request that you opened. A person reviews and merges each one.
- Do not change a phase. Give the person the command, and wait.
- Do not run a contract migration. The deploy of the app runs it.
- Do not edit a file that the compiler wrote. Change the plan, then compile again.
- Do not read rows of the database of the app.

## Before you start

1. Read `benchdog/migrate/<id>.cleanup.md`. It is the checklist of this migration, and it has
   the exact commands for the migrator of the app.
2. Ask the person for the status: `benchdog-migrate status <id>`. Go on only when the phase is
   `soaking`, the status is `active`, and the soak time is over.
3. Ask the person to run the reverse check: `benchdog-migrate verify <id> --direction reverse`.
   Go on only when it shows no mismatch.

If one of these fails, stop. Tell the person what is not ready.

## Pull request 1: the cleanup

1. Find each reference to the old columns: models, queries, serializers, fixtures, factories,
   views, jobs, raw SQL, reports and other services. Search for the column name and for the
   name of each accessor. Write the list in the pull request.
2. Change each read of the migration to the new side. Remove the `read` call for this
   migration and keep the code of its `new` branch.
3. Remove each write to the old columns.
4. Make the app ignore the old columns:
   - Rails: add `self.ignored_columns += %w[<columns>]` to the model. For a table rewrite,
     remove the model of the old table.
   - Django: remove the fields from the model.
   - Node and SQLAlchemy: remove the columns from the schema or the models.
5. Run `npx benchdog migrate compile <plan> --contract --dir <app>`. It writes the contract
   migration. It is a post-deploy migration.
6. Run `npx benchdog migrate lint --dir <app>` and the tests of the app. Fix each failure.
7. Open the pull request. In its text, give:
   - the list of step 1, and the count of the references that stay (it must be 0);
   - the explanation of the contract migration (the `explain` tool, when it is available);
   - the sentence: "The contract migration removes data. It runs only in the `cleanup_merged`
     phase."

After a second person approves and the pull request is deployed, the person advances the
migration. The command is in step 8 of the checklist. It needs the reference count and the name
of the approver. Then the deploy runs the post-deploy migrations, and the phase goes to
`contracted`.

## Pull request 2: the scaffolding

Start it only when the phase is `contracted`.

1. Remove the ignore line of pull request 1 (Rails), and the hook class or function of the
   transform, when the plan had one.
2. Remove the dual write code that is only for this migration: a `dualWrite` call (Node), an
   `install` call (SQLAlchemy), a trigger that the app made by hand.
3. Delete `benchdog/migrate/<id>.lock.json`, `benchdog/migrate/<id>.cleanup.md` and the plan
   file.
4. Remove the flag of the migration from the code, when the code names it.
5. Open the pull request. Say in its text that the person archives the flag and then closes the
   migration. The command is in the last step of the checklist.

## When something is wrong

- A reference to the old columns stays and you cannot remove it: stop, and list it. The person
  decides.
- The reverse check shows mismatches: do not open pull request 1. The old side is not equal to
  the new side, so a rollback is not safe.
- The contract migration fails with the ledger guard: the phase is not `cleanup_merged`. Do not
  remove the guard. Ask the person for the status.
