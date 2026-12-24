import type { Manifest } from './manifest.js'

/** The cleanup checklist of a migration, as Markdown. A person follows it after the soak. */
export function cleanupChecklist(manifest: Manifest): string {
  // A table rewrite removes the old table. The other shapes remove the old columns.
  const old =
    manifest.shape === 'table_rewrite'
      ? `the table \`${manifest.source.table}\``
      : manifest.source.columns.map(column => `\`${manifest.source.table}.${column}\``).join(', ')
  const model = manifest.host.model ?? manifest.source.table
  const rails = manifest.migrator === 'rails'
  const django = manifest.migrator === 'django'
  const alembic = manifest.migrator === 'alembic'
  const cli = rails
    ? 'bundle exec benchdog-migrate'
    : django
      ? 'python manage.py benchdog_migrate'
      : alembic
        ? 'benchdog-migrate'
        : 'npx benchdog-migrate'
  const read = rails
    ? '`Benchdog::Migrate.read`'
    : django
      ? '`benchdog_migrate.django.read`'
      : alembic
        ? '`benchdog_migrate.sqlalchemy.read`'
        : '`runtime.read`'
  const ignore =
    rails && manifest.shape === 'table_rewrite'
      ? `Remove the model \`${model}\` from the app.`
      : rails
        ? `Add \`self.ignored_columns += %w[${manifest.source.columns.join(' ')}]\` to \`${model}\`.`
        : django
          ? `Remove the fields of ${old} from the model \`${model}\`. Step 6 writes the migration that removes them.`
          : `Remove ${old} from the schema or the models of the app. Step 6 writes the migration that removes them.`
  const last = rails ? 'remove the ignore line and the hook class' : 'remove the hook function'
  // A native migration of Rails or Django sets the phase. A SQL migration cannot write an event.
  const contracted =
    rails || django
      ? `The contract migration checks the ledger, removes ${old} and sets the phase to \`contracted\`.`
      : `The contract migration checks the ledger and removes ${old}. Then run \`${cli} tick\`: it sets the phase to \`contracted\`.`
  return `# Cleanup of ${manifest.id}

Do these steps in order. Step 9 is the point of no return.

## Before the cleanup PR

1. [ ] The phase is \`soaking\`, and the soak time (${manifest.policy.soakHours} hours) is over.
2. [ ] The reverse check shows no mismatch: \`${cli} verify ${manifest.id} --direction reverse\`.
3. [ ] No code reads or writes ${old}. Count the references, for the \`--references\` option of step 8.

## The cleanup PR

4. [ ] Remove each ${read} call for \`${manifest.id}\`. Keep the code of the new side.
5. [ ] ${ignore}
6. [ ] Run \`benchdog migrate compile --contract\` for the plan. Add the contract migration to the PR. It is a post-deploy migration.
7. [ ] A second person approves. Merge and deploy the PR. Do not run the post-deploy migrations yet.
8. [ ] Advance to \`cleanup_merged\`: \`${cli} advance ${manifest.id} --references 0 --approved-by <name>\`.

## After the deploy

9. [ ] Run the post-deploy migrations. ${contracted}
10. [ ] In a second PR, ${last}, and delete \`benchdog/migrate/${manifest.id}.lock.json\` and the plan file.
11. [ ] Archive the flag \`${manifest.flag}\`. Then close the migration: \`${cli} advance ${manifest.id} --flag-archived --scaffolding-removed\`.
`
}
