# @benchdog-ts/migrate

## 0.10.1

### Patch Changes

- bb3bb4d: The source of the compiler and of the explainer has smaller functions. The SQL, the migration files and the records of the explainer are the same.

## 0.10.0

### Patch Changes

- 9566e0b: The explainer gives a record for more statements and calls of a migration file. It lost a statement after a string with an escaped quote, after a comment with a quote, after a routine with a `;` in its body, and between two marks of the runner. It left out each Django operation that it does not know, each operation outside the first `operations = [...]`, and some Kysely calls. It does not call a statement safe when a name hides the risk: a temporary table stays temporary only until its removal. The lint rules also read SQL in lowercase, in the strings that are SQL. The expand and the contract migration of one compile have two versions. A file whose up step or list of operations it cannot read has one `unknown` record. A Rails line with more than one call, a method on one line and the options with `=>` are read, or are `unknown`. A `REPLACE` counts as a change of the rows that are there, and only the full text of a transaction statement counts as one.

## 0.9.0

### Minor Changes

- 6521364: Add the Migrate compiler (`@benchdog-ts/migrate/compiler`) and the commands
  `benchdog migrate init`, `benchdog migrate compile` and `benchdog migrate check`. The compiler
  checks a plan, parses its expressions with a closed grammar, and writes the Rails migrations,
  the manifest and the cleanup checklist of a same-table plan on PostgreSQL.
- ed17310: Add the types of the Migrate admin API (`MigrationSummary`, `MigrationDetail`, `MigrationAction`)
  and its schema. The events of the ledger have the actions `request` and `withdraw`: the approval
  of the cut over and the cleanup by a second person.
- baa7e4a: Add `@benchdog-ts/migrate`, the TypeScript core of Benchdog Migrate: the phase machine, the
  behaviour of each phase, the plan rules, the backfill decision and the compare function. The
  vectors are in `spec/vectors/migrate/`.
- ea213c3: The Migrate compiler writes Django migrations: the expand and the contract migration of a
  same-table plan, with the ledger guard. `benchdog migrate compile` reads the migrations of the
  Django app and takes the next number. Add `benchdog migrate lint`: a data change in the
  migration chain is an error, a schema change with a data change in one migration is an error,
  and a removal or a rename that is not a post-deploy migration is an error. It checks that
  strong_migrations (Rails) or django-migration-linter (Django) is in the app.
- 8237a36: The Migrate compiler writes sync triggers for PostgreSQL, MySQL and SQLite when the plan has
  `sync.mode: trigger` or `sync.triggerNet`. The manifest has the trigger statements and the
  statements `diffForwardRows` and `diffReverseRows` for the full-table diff.
- 2170644: New package `@benchdog-ts/migrate-mcp`: a stdio MCP server (`benchdog-migrate-mcp`) for the
  coding agent. Its tools are `inspect_schema`, `statistics`, `lint`, `explain`, `propose_plan`,
  `compile` and `shadow_apply`. It reads the database of the app as read-only, it gives no value
  of a row, and it writes only to the shadow database. No tool changes a phase.

  `@benchdog-ts/migrate/compiler` has the explainer: `explainStatement` and `explainMigration`
  give a typed record for each statement, with the locks, the table rewrite, the way back, the
  risk for the data, the N-1 compatibility and the findings. Each field names its source: a rule
  of the explainer, a lint rule or a trace.

- 5f30af2: The Migrate compiler writes plans with two tables: `move_field` and `table_rewrite`, for Rails
  and for the SQL migrators. The manifest has `target.link` and `target.aliases`. The statements
  `deleteTarget`, `deleteSource`, `orphans`, `orphanKeys` and `deleteOrphans` are for a table
  rewrite.
- a15c129: The Migrate compiler writes migrations for the migrators `sql`, `prisma`, `drizzle`, `kysely`
  and `alembic`. The contract migration starts with a SQL form of the ledger guard. `benchdog
migrate init` writes the ledger tables as SQL for PostgreSQL, MySQL or SQLite. New options:
  `--store`, `--migrations-dir` and `--head`.
