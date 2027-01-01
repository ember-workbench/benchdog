import type { Manifest } from './manifest.js'

/** What the checklist says for one migrator. */
interface Terms {
  /** The command of the runtime. */
  cli: string
  /** The call that reads the two sides. */
  read: string
  /** Step 5: how the code stops using the old side, before the migration removes it. */
  ignore: (manifest: Manifest, old: string) => string
  /** The scaffolding that goes last. */
  last: string
  /**
   * True when the contract migration sets the phase. A native migration of Rails or Django does.
   * A SQL migration cannot write an event.
   */
  setsPhase: boolean
}

const modelOf = (manifest: Manifest): string => manifest.host.model ?? manifest.source.table

const SQL_TERMS: Terms = {
  cli: 'npx benchdog-migrate',
  read: '`runtime.read`',
  ignore: (_manifest, old) =>
    `Remove ${old} from the schema or the models of the app. Step 6 writes the migration that removes them.`,
  last: 'remove the hook function',
  setsPhase: false,
}

const TERMS: Partial<Record<Manifest['migrator'], Terms>> = {
  rails: {
    cli: 'bundle exec benchdog-migrate',
    read: '`Benchdog::Migrate.read`',
    ignore: manifest =>
      manifest.shape === 'table_rewrite'
        ? `Remove the model \`${modelOf(manifest)}\` from the app.`
        : `Add \`self.ignored_columns += %w[${manifest.source.columns.join(' ')}]\` to \`${modelOf(manifest)}\`.`,
    last: 'remove the ignore line and the hook class',
    setsPhase: true,
  },
  django: {
    cli: 'python manage.py benchdog_migrate',
    read: '`benchdog_migrate.django.read`',
    ignore: (manifest, old) =>
      `Remove the fields of ${old} from the model \`${modelOf(manifest)}\`. Step 6 writes the migration that removes them.`,
    last: 'remove the hook function',
    setsPhase: true,
  },
  alembic: {
    ...SQL_TERMS,
    cli: 'benchdog-migrate',
    read: '`benchdog_migrate.sqlalchemy.read`',
  },
}

/** What the contract migration removes. */
function oldSide({ shape, source }: Manifest): string {
  // A table rewrite removes the old table. The other shapes remove the old columns.
  if (shape === 'table_rewrite') return `the table \`${source.table}\``
  return source.columns.map(column => `\`${source.table}.${column}\``).join(', ')
}

/** The cleanup checklist of a migration, as Markdown. A person follows it after the soak. */
export function cleanupChecklist(manifest: Manifest): string {
  const { cli, read, ignore, last, setsPhase } = TERMS[manifest.migrator] ?? SQL_TERMS
  const old = oldSide(manifest)
  const contracted = setsPhase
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
5. [ ] ${ignore(manifest, old)}
6. [ ] Run \`benchdog migrate compile --contract\` for the plan. Add the contract migration to the PR. It is a post-deploy migration.
7. [ ] A second person approves. Merge and deploy the PR. Do not run the post-deploy migrations yet.
8. [ ] Advance to \`cleanup_merged\`: \`${cli} advance ${manifest.id} --references 0 --approved-by <name>\`.

## After the deploy

9. [ ] Run the post-deploy migrations. ${contracted}
10. [ ] In a second PR, ${last}, and delete \`benchdog/migrate/${manifest.id}.lock.json\` and the plan file.
11. [ ] Archive the flag \`${manifest.flag}\`. Then close the migration: \`${cli} advance ${manifest.id} --flag-archived --scaffolding-removed\`.
`
}
