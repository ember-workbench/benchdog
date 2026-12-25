import { ALL_CAPABILITIES, metricMinute, nextAuditEntry } from '@benchdog-ts/core'
import type {
  AuditEntry,
  AuditInput,
  Change,
  FlagSet,
  FlagStore,
  Guard,
  MetricSample,
  MetricStore,
  MetricTotal,
} from '@benchdog-ts/core'
import { sql } from 'kysely'
import type { ColumnType, Kysely } from 'kysely'
import type { Migration } from 'kysely/migration'

/**
 * The Benchdog tables. They are the tables of `@benchdog-ts/prisma` (`benchdog.prisma`), with
 * the same names and types, so one database serves both stores.
 */
export interface BenchdogTables {
  benchdog_flags: { environment: string; key: string; data: string }
  benchdog_segments: { environment: string; name: string; data: string }
  benchdog_audit_entries: {
    environment: string
    seq: number
    hash: string
    // Written as an ISO string: node-postgres writes a Date in the local zone, Prisma in UTC.
    at: ColumnType<Date, string, string>
    flag: string | null
    data: string
  }
}

/**
 * The migrations of the Benchdog tables, for a Kysely `Migrator` or for the migrations of the
 * host. The `Migrator` takes a session advisory lock: run it on a direct connection (on Neon,
 * the host without `-pooler`), not through a pooler in transaction mode.
 */
export const benchdogMigrations: Record<string, Migration> = {
  '2026_12_06_benchdog_tables': {
    async up(db) {
      // The constraint and index names are the names that Prisma gives.
      await db.schema
        .createTable('benchdog_flags')
        .ifNotExists()
        .addColumn('environment', 'text', c => c.notNull())
        .addColumn('key', 'text', c => c.notNull())
        .addColumn('data', 'text', c => c.notNull())
        .addPrimaryKeyConstraint('benchdog_flags_pkey', ['environment', 'key'])
        .execute()
      await db.schema
        .createTable('benchdog_segments')
        .ifNotExists()
        .addColumn('environment', 'text', c => c.notNull())
        .addColumn('name', 'text', c => c.notNull())
        .addColumn('data', 'text', c => c.notNull())
        .addPrimaryKeyConstraint('benchdog_segments_pkey', ['environment', 'name'])
        .execute()
      await db.schema
        .createTable('benchdog_audit_entries')
        .ifNotExists()
        .addColumn('environment', 'text', c => c.notNull())
        .addColumn('seq', 'integer', c => c.notNull())
        .addColumn('hash', 'text', c => c.notNull())
        .addColumn('at', sql`timestamp(3)`, c => c.notNull())
        .addColumn('flag', 'text')
        .addColumn('data', 'text', c => c.notNull())
        .addPrimaryKeyConstraint('benchdog_audit_entries_pkey', ['environment', 'seq'])
        .execute()
      await db.schema
        .createIndex('benchdog_audit_entries_environment_flag_idx')
        .ifNotExists()
        .on('benchdog_audit_entries')
        .columns(['environment', 'flag'])
        .execute()
    },
    async down(db) {
      await db.schema.dropTable('benchdog_audit_entries').ifExists().execute()
      await db.schema.dropTable('benchdog_segments').ifExists().execute()
      await db.schema.dropTable('benchdog_flags').ifExists().execute()
    },
  },
}

/** Options for {@link KyselyStore}. */
export interface KyselyStoreOptions {
  clock?: () => number
  /** How many times to try a write again after a conflict with another writer. */
  maxRetries?: number
}

// 23505: unique key (two writers took the same seq). 40001: serialization. 40P01: deadlock.
const RETRY_CODES = new Set(['23505', '40001', '40P01'])
const isConflict = (e: unknown): boolean =>
  !!e && typeof e === 'object' && 'code' in e && RETRY_CODES.has(String(e.code))

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

async function readSet(db: Kysely<BenchdogTables>, environment: string): Promise<FlagSet> {
  const [flags, segments] = await Promise.all([
    db
      .selectFrom('benchdog_flags')
      .select(['key', 'data'])
      .where('environment', '=', environment)
      .execute(),
    db
      .selectFrom('benchdog_segments')
      .select(['name', 'data'])
      .where('environment', '=', environment)
      .execute(),
  ])
  return {
    environment,
    flags: Object.fromEntries(flags.map(row => [row.key, JSON.parse(row.data)])),
    segments: Object.fromEntries(segments.map(row => [row.name, JSON.parse(row.data)])),
  }
}

const lastEntry = (db: Kysely<BenchdogTables>, environment: string) =>
  db
    .selectFrom('benchdog_audit_entries')
    .select(['seq', 'data'])
    .where('environment', '=', environment)
    .orderBy('seq', 'desc')
    .limit(1)
    .executeTakeFirst()

const insertEntry = (tx: Kysely<BenchdogTables>, environment: string, entry: AuditEntry) =>
  tx
    .insertInto('benchdog_audit_entries')
    .values({
      environment,
      seq: entry.seq,
      hash: entry.hash,
      at: new Date(entry.at).toISOString(),
      flag: entry.flag ?? null,
      data: JSON.stringify(entry),
    })
    .execute()

const putFlag = (tx: Kysely<BenchdogTables>, environment: string, key: string, data: string) =>
  tx
    .insertInto('benchdog_flags')
    .values({ environment, key, data })
    .onConflict(oc => oc.columns(['environment', 'key']).doUpdateSet({ data }))
    .execute()

const putSegment = (tx: Kysely<BenchdogTables>, environment: string, name: string, data: string) =>
  tx
    .insertInto('benchdog_segments')
    .values({ environment, name, data })
    .onConflict(oc => oc.columns(['environment', 'name']).doUpdateSet({ data }))
    .execute()

async function applyChange(
  tx: Kysely<BenchdogTables>,
  environment: string,
  change: Change,
): Promise<void> {
  switch (change.kind) {
    case 'putFlag':
      await putFlag(tx, environment, change.flag.key, JSON.stringify(change.flag))
      break
    case 'deleteFlag':
      await tx
        .deleteFrom('benchdog_flags')
        .where('environment', '=', environment)
        .where('key', '=', change.key)
        .execute()
      break
    case 'putSegment':
      await putSegment(tx, environment, change.name, JSON.stringify(change.expression))
      break
    case 'deleteSegment':
      await tx
        .deleteFrom('benchdog_segments')
        .where('environment', '=', environment)
        .where('name', '=', change.name)
        .execute()
      break
  }
}

/**
 * A Benchdog flag store on Kysely and PostgreSQL. Each write is one transaction: it reads the
 * last audit entry, applies the change and appends the next entry. The primary key
 * `(environment, seq)` stops two writers from taking the same seq; the loser tries again.
 *
 * The store keeps no session state outside a transaction (no `SET`, `LISTEN` or session lock),
 * so it runs through a pooler in transaction mode: Neon (`-pooler`) or Supavisor (port 6543).
 */
export class KyselyStore implements FlagStore {
  readonly capabilities = ALL_CAPABILITIES
  readonly #db: Kysely<BenchdogTables>
  readonly #clock: () => number
  readonly #maxRetries: number

  constructor(db: Kysely<BenchdogTables>, options: KyselyStoreOptions = {}) {
    this.#db = db
    this.#clock = options.clock ?? Date.now
    this.#maxRetries = options.maxRetries ?? 20
  }

  load(environment: string): Promise<FlagSet> {
    return readSet(this.#db, environment)
  }

  async version(environment: string): Promise<string> {
    return String((await lastEntry(this.#db, environment))?.seq ?? 0)
  }

  async write(environment: string, change: Change, audit: AuditInput): Promise<AuditEntry> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.#db
          .transaction()
          .execute(tx => this.#writeIn(tx, environment, change, audit))
      } catch (e) {
        if (attempt >= this.#maxRetries || !isConflict(e)) throw e
        await pause(Math.random() * 10 * (attempt + 1))
      }
    }
  }

  async #writeIn(
    tx: Kysely<BenchdogTables>,
    environment: string,
    change: Change,
    audit: AuditInput,
  ): Promise<AuditEntry> {
    const lastRow = await lastEntry(tx, environment)
    const set = await readSet(tx, environment)
    const last = lastRow ? (JSON.parse(lastRow.data) as AuditEntry) : undefined
    const entry = await nextAuditEntry(environment, last, set, change, audit, this.#clock())
    // The entry goes in first: if another writer took this seq, the write stops here.
    await insertEntry(tx, environment, entry)
    await applyChange(tx, environment, change)
    return entry
  }

  async auditLog(environment: string): Promise<AuditEntry[]> {
    const rows = await this.#db
      .selectFrom('benchdog_audit_entries')
      .select('data')
      .where('environment', '=', environment)
      .orderBy('seq', 'asc')
      .execute()
    return rows.map(row => JSON.parse(row.data) as AuditEntry)
  }
}

/**
 * The tables of {@link KyselyMetricStore}: one total for each environment, flag, metric,
 * variation and minute, and the guards. They are not in the Prisma store.
 */
export interface MetricTables {
  benchdog_metrics: {
    environment: string
    flag: string
    metric: string
    variation: string
    // An ISO string, as `at` of the audit entries.
    minute: ColumnType<Date, string, string>
    count: ColumnType<number, number, number>
    sum: ColumnType<number, number, number>
  }
  benchdog_guards: { environment: string; id: string; data: string }
}

/** The migrations of the metric tables. Run them with {@link benchdogMigrations}, or alone. */
export const metricMigrations: Record<string, Migration> = {
  '2026_12_07_benchdog_metrics': {
    async up(db) {
      await db.schema
        .createTable('benchdog_metrics')
        .ifNotExists()
        .addColumn('environment', 'text', c => c.notNull())
        .addColumn('flag', 'text', c => c.notNull())
        .addColumn('metric', 'text', c => c.notNull())
        .addColumn('variation', 'text', c => c.notNull())
        .addColumn('minute', sql`timestamp(3)`, c => c.notNull())
        .addColumn('count', 'bigint', c => c.notNull())
        .addColumn('sum', 'double precision', c => c.notNull())
        .addPrimaryKeyConstraint('benchdog_metrics_pkey', [
          'environment',
          'flag',
          'metric',
          'minute',
          'variation',
        ])
        .execute()
      await db.schema
        .createTable('benchdog_guards')
        .ifNotExists()
        .addColumn('environment', 'text', c => c.notNull())
        .addColumn('id', 'text', c => c.notNull())
        .addColumn('data', 'text', c => c.notNull())
        .addPrimaryKeyConstraint('benchdog_guards_pkey', ['environment', 'id'])
        .execute()
    },
    async down(db) {
      await db.schema.dropTable('benchdog_guards').ifExists().execute()
      await db.schema.dropTable('benchdog_metrics').ifExists().execute()
    },
  },
}

/**
 * Metric samples and guards on Kysely and PostgreSQL. Each sample adds to the row of its minute
 * with one upsert, so writers do not lock each other. It keeps no session state, so it runs
 * through a pooler in transaction mode.
 */
export class KyselyMetricStore implements MetricStore {
  // shortcut: no retention, one row per minute and series; add a delete of old rows when the table grows.
  readonly #db: Kysely<MetricTables>

  constructor(db: Kysely<MetricTables>) {
    this.#db = db
  }

  async record(environment: string, samples: MetricSample[]): Promise<void> {
    for (const s of samples) {
      await this.#db
        .insertInto('benchdog_metrics')
        .values({
          environment,
          flag: s.flag,
          metric: s.metric,
          variation: s.variation,
          minute: metricMinute(s.at),
          count: s.count,
          sum: s.sum,
        })
        .onConflict(oc =>
          oc.columns(['environment', 'flag', 'metric', 'minute', 'variation']).doUpdateSet({
            count: eb => eb('benchdog_metrics.count', '+', eb.ref('excluded.count')),
            sum: eb => eb('benchdog_metrics.sum', '+', eb.ref('excluded.sum')),
          }),
        )
        .execute()
    }
  }

  async totals(
    environment: string,
    query: { flag: string; metric: string; from: string; to: string },
  ): Promise<Record<string, MetricTotal>> {
    const from = new Date(Date.parse(query.from) || 0).toISOString()
    const rows = await this.#db
      .selectFrom('benchdog_metrics')
      .select(eb => [
        'variation',
        eb.fn.sum<string>('count').as('count'),
        eb.fn.sum<string>('sum').as('sum'),
      ])
      .where('environment', '=', environment)
      .where('flag', '=', query.flag)
      .where('metric', '=', query.metric)
      .where('minute', '>=', sql<Date>`${from}`)
      .where('minute', '<', sql<Date>`${new Date(query.to).toISOString()}`)
      .groupBy('variation')
      .execute()
    return Object.fromEntries(
      rows.map(r => [r.variation, { count: Number(r.count), sum: Number(r.sum) }]),
    )
  }

  async guards(environment: string): Promise<Guard[]> {
    const rows = await this.#db
      .selectFrom('benchdog_guards')
      .select('data')
      .where('environment', '=', environment)
      .orderBy('id')
      .execute()
    return rows.map(r => JSON.parse(r.data) as Guard)
  }

  async putGuard(environment: string, guard: Guard): Promise<void> {
    const data = JSON.stringify(guard)
    await this.#db
      .insertInto('benchdog_guards')
      .values({ environment, id: guard.id, data })
      .onConflict(oc => oc.columns(['environment', 'id']).doUpdateSet({ data }))
      .execute()
  }

  async deleteGuard(environment: string, id: string): Promise<boolean> {
    const result = await this.#db
      .deleteFrom('benchdog_guards')
      .where('environment', '=', environment)
      .where('id', '=', id)
      .executeTakeFirst()
    return result.numDeletedRows > 0n
  }
}
