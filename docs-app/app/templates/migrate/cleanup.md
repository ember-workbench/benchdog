# Cleanup

The cleanup removes the old columns. Do it after the soak. The file
`benchdog/migrate/<id>.cleanup.md` in your repo has each step, with the commands of your app.

## The order

1. The phase is `soaking`, and the soak time is over.
2. The reverse check shows no mismatch: `verify <id> --direction reverse`.
3. The cleanup PR:
   - Remove each `read` call of the migration. Keep the code of the new side.
   - Make the app ignore the old columns.
   - Run `npx benchdog migrate compile <plan> --contract`. Add the contract migration.
4. A second person approves. Merge and deploy. Do not run the post-deploy migrations yet.
5. Advance to `cleanup_merged`. Give the count of the references that stay, and the approver.
6. Run the post-deploy migrations. The contract migration checks the ledger, then removes the
   old columns.
7. A second PR removes the scaffolding: the ignore line, the hook, the manifest and the plan.
8. Archive the flag. Close the migration.

## The ledger guard

The contract migration starts with a check of the ledger. It fails when the migration is not in
the `cleanup_merged` phase, or when the migration file is not from the plan in the ledger. So a
contract migration that runs too early, or in the wrong environment, removes nothing.

For Rails and Django the guard is code of the runtime. For the SQL migrators it is SQL at the
start of the migration file.
