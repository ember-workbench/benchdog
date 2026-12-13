# Node and SQL migrators

The compiler writes SQL for five migrators. Set one in the plan:

```yaml
adapter: { migrator: prisma, store: postgres }
```

| Migrator  | The files                                       | The runtime                    |
| --------- | ----------------------------------------------- | ------------------------------ |
| `sql`     | `db/migrations/<time>_<name>.sql`               | `@benchdog-ts/migrate-node`    |
| `prisma`  | `prisma/migrations/<time>_<name>/migration.sql` | `@benchdog-ts/migrate-node`    |
| `drizzle` | `drizzle/<time>_<name>/migration.sql`           | `@benchdog-ts/migrate-node`    |
| `kysely`  | `migrations/<time>_<name>.ts`                   | `@benchdog-ts/migrate-node`    |
| `alembic` | `alembic/versions/<time>_<name>.py`             | `benchdog-migrate[sqlalchemy]` |

The store is `postgres`, `mysql` or `sqlite`. The option `--migrations-dir` sets a different
directory.

```bash
npx benchdog migrate init --migrator prisma --store postgres
npx benchdog migrate compile plans/split_customer_name.yaml
```

`init` writes the ledger tables as one migration. `compile` writes the expand migration and the
manifest `benchdog/migrate/<id>.lock.json`. Apply the migrations with the tool of your migrator.

## The Node runtime

```bash
npm install @benchdog-ts/migrate-node
```

```ts
import pg from 'pg'
import { Runtime, pgExecutor } from '@benchdog-ts/migrate-node'

const runtime = new Runtime({
  executor: pgExecutor(new pg.Pool({ connectionString: process.env.DATABASE_URL })),
  manifestDir: 'benchdog/migrate',
  service: 'api',
  build: process.env.GIT_SHA,
})
runtime.loadManifests()
runtime.startHeartbeat()
```

An executor is the database of the app in a small form. There is one for `pg`, `mysql2`,
SQLite, Kysely, Prisma and Drizzle.

### The dual write

Use trigger sync in a Node app:

```yaml
sync: { mode: trigger }
```

The expand migration makes the triggers. The triggers keep the two sides equal for each write.
The app needs no code for the dual write.

Node has no one callback for each write. With `sync: { mode: app }`, call `dualWrite` next to
each write, in the transaction of that write:

```ts
await executor.transaction(async tx => {
  await tx.query('UPDATE customers SET name = $1 WHERE id = $2', [name, id])
  await runtime.dualWrite(tx, 'split_customer_name', id)
})
```

Call `runtime.declareDualWrite(id)` in each build that has these calls. The gate
`writers_ready` counts a process only after this call.

### Read the field

```ts
const name = await runtime.read('split_customer_name', {
  key: customer.id,
  old: () => customer.name,
  new: () => `${customer.first_name} ${customer.last_name}`,
})
```

### The commands

```bash
npx benchdog-migrate status split_customer_name
npx benchdog-migrate advance split_customer_name --actor ana
npx benchdog-migrate backfill split_customer_name
npx benchdog-migrate verify split_customer_name
npx benchdog-migrate tick
```

Run `tick` from a cron or from the queue worker. It sends the heartbeat, runs the guard of the
reads and takes each edge that automation can take.

## SQLAlchemy and Alembic

```bash
pip install "benchdog-migrate[sqlalchemy]"
npx benchdog migrate init --migrator alembic --store postgres --head <revision>
npx benchdog migrate compile plan.yaml --head <revision>
```

`--head` is the head revision of the Alembic history. The expand migration comes after it.

```python
from benchdog_migrate.sqlalchemy import configure, install

configure(engine=engine, manifests_dir="benchdog/migrate", service="shop-web", build=GIT_SHA)
install(Customer, "split_customer_name")
```

`install` adds the dual write to the flush events of the mapped class. A write that does not go
through the ORM flush needs `dual_write(connection, id, *keys)`, or a plan with trigger sync.

The console script `benchdog-migrate` has the same commands as the Django management command.

## The contract migration

A contract migration in SQL starts with the ledger guard, as SQL. It cannot write a ledger
event. After it runs, `tick` sees that the old columns are gone and moves the phase to
`contracted`.
