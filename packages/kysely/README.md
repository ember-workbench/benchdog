# @benchdog-ts/kysely

A [Benchdog](https://ember-workbench.dev/benchdog/) flag store on Kysely and PostgreSQL: Neon, Supabase
or any Postgres. It uses the tables of `@benchdog-ts/prisma`, so one database serves both stores.

```ts
import { KyselyStore } from '@benchdog-ts/kysely'

const store = new KyselyStore(db) // db: a Kysely database on PostgreSQL
```

- Run `benchdogMigrations` once, with the Kysely `Migrator` or your own migrations. The
  `Migrator` takes a session lock: run it on a direct connection, not through a pooler.
- The store keeps no session state outside a transaction. It runs through a pooler in
  transaction mode: Neon (the host with `-pooler`) or Supavisor (port 6543).

The guide: https://ember-workbench.dev/benchdog/guide/servers/kysely
