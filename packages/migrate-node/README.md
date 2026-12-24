# @benchdog-ts/migrate-node

The Node runtime of Benchdog Migrate. Migrate moves a field or a table to a new form while the
app runs. This package runs a compiled plan in a Node app: it has the ledger, the phase control,
the backfill, the checks, the read path and the admin API.

It runs on PostgreSQL, MySQL and SQLite. The pure logic is in `@benchdog-ts/migrate`. The Ruby
gem `benchdog-migrate` has the same runtime for Rails, and the two runtimes can use one ledger:
the hash chain of the events has the same bytes.

The runtime needs the files that `benchdog migrate init` and `benchdog migrate compile` write:
the ledger migration, the expand and contract migrations, and `benchdog/migrate/<id>.lock.json`.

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

## Executors

An executor is the database of the app in a small form. The drivers are optional: install the
one that the app uses.

| Function                                         | Database                                                                    |
| ------------------------------------------------ | --------------------------------------------------------------------------- |
| `pgExecutor(poolOrClient)`                       | node-postgres (`pg`). Give it a Pool in a server.                           |
| `mysqlExecutor(poolOrConnection)`                | `mysql2/promise`.                                                           |
| `sqliteExecutor(db)`                             | better-sqlite3, or `DatabaseSync` of `node:sqlite`.                         |
| `kyselyExecutor(db, { CompiledQuery, dialect })` | A Kysely database or transaction.                                           |
| `prismaExecutor(prisma, { dialect })`            | A Prisma client, or the client of an interactive transaction.               |
| `drizzleExecutor(db, { sql, dialect })`          | A Drizzle database or transaction. `sql` is the `sql` tag of `drizzle-orm`. |

The adapters for Kysely, Prisma and Drizzle send raw SQL through the query builder, so a
statement runs on the connection of the transaction that you give.

## Dual write

**Use trigger sync (`sync: { mode: trigger }` in the plan).** It is the recommended mode for
Node. The expand migration makes the triggers, and the triggers keep the two sides equal for
each write. The app needs no code for the dual write.

Node has no one ORM callback for each write. With app sync (`sync: { mode: app }`), call
`dualWrite` next to each write of the source or target columns, in the transaction of that write:

```ts
await executor.transaction(async tx => {
  await tx.query('UPDATE customers SET name = $1 WHERE id = $2', [name, id])
  await runtime.dualWrite(tx, 'split_customer_name', id)
})
```

- `dualWrite` takes one key or a list of keys. It makes the side without the authority equal to
  the side with the authority. In a phase that writes one side, it does nothing.
- A hook transform is a function of the app. Add it with `runtime.hook(name, fn)`, where `name`
  is the `forwardHook` or the `reverseHook` of the plan.
- Call `runtime.declareDualWrite(id)` in each build that has the `dualWrite` calls. The gate
  `writers_ready` counts a process only after this. A write that has no `dualWrite` call makes
  the two sides different, and the verify phase finds it.

## Plans with two tables

A `move_field` plan and a `table_rewrite` plan have a source table and a target table. The
target row has the key of its source row in the link column (`manifest.target.link`). These
plans have no sync triggers: use `sync.mode: app`.

```ts
// A write to the table that has the authority. The key is the key of the source row.
await executor.transaction(async tx => {
  await tx.query('UPDATE customers SET name = $1 WHERE id = $2', [name, id])
  await runtime.dualWrite(tx, 'rewrite_customers', id)
})

// A delete. The other table loses the row too, and the ledger keeps a tombstone.
await executor.transaction(async tx => {
  await tx.query('DELETE FROM customers WHERE id = $1', [id])
  await runtime.dualDelete(tx, 'rewrite_customers', id)
})
```

- Call `dualWrite` after a write to each of the two tables. Before the cut over, it copies the
  source row to the target row. After the cut over, it copies the target row to the source row.
- For a new target row of a `move_field` plan, call `dualWrite` too. The row gets the value of
  its source row.
- `dualDelete` removes the row of the other table of a `table_rewrite` plan. For the other
  plans it does nothing and gives null.
- The full diff of a `table_rewrite` plan counts each target row that has no source row.
- The contract migration of a `table_rewrite` plan drops the source table. Call
  `runtime.declareCleanup(id)` only in a build that does not use the source table.

## Cross-store plans: Redis to SQL

A `cross_store` plan moves Redis hashes with the key `<prefix>:<key>` to the rows of a SQL
table. Give a Redis store to the runtime. The package does not import a Redis client.

```ts
import { Runtime, ioredisStore, nodeRedisStore, pgExecutor } from '@benchdog-ts/migrate-node'

const runtime = new Runtime({
  executor: pgExecutor(pool),
  redis: ioredisStore(new Redis(url)), // or nodeRedisStore(client) for the package `redis`
})
runtime.declareDualWrite('redis_sessions')
```

Before the cut over, Redis has the authority:

```ts
await redis.hset(`session:${id}`, fields)
await runtime.dualWrite(executor, 'redis_sessions', id) // reads the hash, writes the row
await redis.del(`session:${id}`)
await runtime.dualDelete(executor, 'redis_sessions', id) // removes the row, keeps a tombstone
```

After the cut over, the SQL table has the authority. Write the row and call `dualWrite` in one
transaction. The call adds a row to the outbox table. Do not write to Redis in the app.

```ts
await executor.transaction(async tx => {
  await tx.query('UPDATE sessions SET data = $1 WHERE id = $2', [data, id])
  await runtime.dualWrite(tx, 'redis_sessions', id) // dualDelete after a DELETE
})
```

- The relay sends the outbox to Redis: `runtime.relayOutbox(id)`. `runtime.tick()` runs it in
  the phases `cut_over`, `soaking` and `cleanup_merged`. For each key, the relay reads the row
  now and writes the hash, or removes the hash when the row is not there.
- The relay changes only the hash fields of the plan. It does not remove other fields.
- The backfill is a SCAN of the prefix. The job row has the cursor of the scan. Each key with
  the prefix must be a hash.
- The backfill does not write back a hash when a delete with a tombstone came after the read.
- The full diff reads the rows in key ranges and compares each row with its hash. Then it
  counts the Redis keys that have no row. It keeps the keys of the rows in memory.
- The two sides are compared as text, because Redis has only strings. NULL is the same as a
  hash field that is not there. An empty string is not the same as NULL.
- The gate `reverse_mismatches` counts each outbox row that the relay did not send. The
  cleanup cannot start while a write is only on the SQL side.
- A retreat from `cut_over` or `soaking` sends the outbox to Redis first.
- A transform is a column mapping, or a hook in each direction. The forward hook gets the key
  and the hash fields. The reverse hook gets the row and gives the hash fields.
- The contract migration drops the outbox table. It does not change Redis. After the contract,
  remove the Redis keys with `benchdog-migrate purge-source <id>` or `runtime.purgeSource(id)`.
  The command refuses in each phase but `contracted` and `closed`.
- A cross-store plan has no SQL invariants and no sync triggers.

The command line reads `REDIS_URL` when a manifest is a cross-store plan. It uses `ioredis` or
`redis`: the one that the app has. You can also set `runtime.config.redis` in the config module.

## Reads

```ts
const name = await runtime.read('split_customer_name', {
  key: customer.id,
  old: () => customer.name,
  new: () => `${customer.first_name} ${customer.last_name}`,
})
```

The phase selects the side. In the shadow mode the app gets the old value, and the runtime
compares it with the new value. In the `reads_ramping` phase, the percent of the ramp selects
the keys that read the new side. The bucket of a key is CRC-32 of `<id>:<key>`, modulo 100, as
in the Ruby runtime: one user gets the same side in each service. `config.onShadow` gets the
counts of each batch of shadow reads.

## Control, backfill and checks

| Call                                      | What it does                                                                                                                                          |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `runtime.control(id)`                     | Moves the phase: `register`, `advance`, `retreat`, `rollback`, `change`, `ramp`, `request`, `withdraw`, `approve`. A refused action throws `Refused`. |
| `runtime.backfillRunner(id).run()`        | Copies the old side in key ranges, with the throttles of the plan.                                                                                    |
| `backfillProcessor(runtime, { enqueue })` | The same backfill as a BullMQ processor. The data of a job is `{ id }`.                                                                               |
| `runBackfill(runtime, id)`                | The backfill in this process, for an app with no queue.                                                                                               |
| `runtime.verifier(id).run()`              | Runs the invariants and the full diff, and records each result.                                                                                       |
| `runtime.mode(id)`                        | The write mode, the authority and the read mode now.                                                                                                  |
| `runtime.tick()`                          | One step of the automation. Run it from a cron or from the queue worker.                                                                              |

`tick` sends the heartbeat, runs the guard of the reads and takes each edge that automation can
take. A contract migration in plain SQL cannot write a ledger event. When the phase is
`cleanup_merged` and the source columns are not in the table, `tick` moves the migration to
`contracted`. The command `benchdog-migrate tick` does the same from a cron, but it adds no
writer row: only a process of the app is a writer (`runtime.tick({ writer: false })`).

The gate `cleanup_deployed` needs to know that the live code does not read the old columns.
Call `runtime.declareCleanup(id)` in the cleanup build, or give `--cleanup-deployed` to the
command line.

```ts
import { Queue, Worker } from 'bullmq'
import { backfillProcessor } from '@benchdog-ts/migrate-node'

const queue = new Queue('benchdog_migrate', { connection })
new Worker(
  'benchdog_migrate',
  backfillProcessor(runtime, { enqueue: id => queue.add('backfill', { id }) }),
  { connection },
)
```

The throttle signals of the database (replication lag, lock waits and load) are for PostgreSQL
only. Give more signals with `config.signals`, for example the Observe guard.

## Command line

```bash
DATABASE_URL=postgres://... npx benchdog-migrate plan
npx benchdog-migrate status split_customer_name
npx benchdog-migrate advance split_customer_name --actor ana
npx benchdog-migrate backfill split_customer_name
npx benchdog-migrate verify split_customer_name
npx benchdog-migrate ramp split_customer_name 10
npx benchdog-migrate advance split_customer_name --actor ana --approved-by ben
npx benchdog-migrate events split_customer_name
npx benchdog-migrate tick
npx benchdog-migrate relay redis_sessions
npx benchdog-migrate purge-source redis_sessions
```

A person moves a migration forward. The cut over and the cleanup need a second person
(`--approved-by`). Automation (`--automation`) takes only the edges that do not change what the
app reads or writes. The exit code is 1 for a refused action and 2 for an error.

The command reads the manifests from `benchdog/migrate` (`--dir`). When the file
`benchdog/migrate/runtime.js` or `runtime.mjs` is there (or `--config FILE`), its default export
gets the runtime. Add the hook functions there:

```js
export default runtime => {
  runtime.hook('Customers::SplitName', splitName)
  runtime.declareDualWrite('split_customer_name')
}
```

### Deploy phases and plain SQL migrations

An app that has no migrator can use the SQL runner. A file is `<version>_<name>.sql` in
`db/migrations`. The line `--> statement-breakpoint` is between two statements.

```bash
npx benchdog-migrate migrate pre    # before the new code is live
npx benchdog-migrate migrate post   # after the new code is live
```

A file is post-deploy when its leading comments have `benchdog:phase post`. The contract
migration of a plan has this comment, and it starts with the ledger guard: it fails when the
phase is not `cleanup_merged`. The runner keeps the versions that ran in the table
`benchdog_sql_migrations`. `runSqlMigrations(executor, dir, { phase })` does the same from code.

## Admin API

`adminApi` gives one function from a request to an answer. Mount it at `<benchdog>/api/migrate`
with the framework of the app. The dashboard uses it.

```ts
import { adminApi } from '@benchdog-ts/migrate-node'

const handle = adminApi({
  runtime,
  authenticate: request => sessionUser(request.headers),
  roleFor: (user, environment) => roles.get(user.id),
  environment: 'production',
  enqueue: id => queue.add('backfill', { id }),
})

app.use('/benchdog/api/migrate', async (req, res) => {
  const answer = await handle({
    method: req.method,
    path: req.path,
    headers: req.headers,
    body: req.body,
  })
  res.status(answer.status).set(answer.headers).send(JSON.stringify(answer.body))
})
```

| Request                        | Role     | Result                                         |
| ------------------------------ | -------- | ---------------------------------------------- |
| `GET /migrations`              | viewer   | The migrations, with phase, status and percent |
| `GET /migrations/:id`          | viewer   | Gates, checks, jobs, events                    |
| `POST /migrations/:id/actions` | editor   | Runs one action                                |
| The action `approve`           | approver | Approves the request of a different person     |

A refused action gives status 409 with the code `REFUSED`, the refusal code and the gates that
are missing. The answers match `spec/schema/migrate/admin.schema.json`.

## Limits of this version

- A process that does not have this package is not in the writer rows. Deploy the package
  before the plan.
- The full diff of an expression transform is exact: the compare rules of the plan apply to
  hook transforms and to shadow reads.
- A time of the ledger has milliseconds from the clock of the process.
- A cross-store plan has no lock on the two stores. Two writes of one key at the same time can
  leave the row different from the hash. The full diff finds the row. Call `dualWrite` for
  the key again to repair it.
- The backfill of a cross-store plan compares the time of a tombstone with the clock of its
  process. Keep the clocks of the processes in sync.
- Rows in the outbox at the time of the contract migration do not go to Redis.
- The tests run on SQLite and PostgreSQL. No test of this package ran on MySQL yet.
- The cross-store tests start `redis-server` on a free port. They do not run when the binary is
  not there.

## Tests

```bash
pnpm exec vitest run packages/migrate-node
BENCHDOG_TEST_POSTGRES_URL=postgresql://... pnpm exec vitest run packages/migrate-node
```

## Licence

MIT.
