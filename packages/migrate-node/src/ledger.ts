import { createHash } from 'node:crypto'

import type { Actor, MigrationState, Phase, Status } from '@benchdog-ts/migrate'
import { LEDGER_TABLES, quoteName } from '@benchdog-ts/migrate/compiler'
import type { Manifest } from '@benchdog-ts/migrate/compiler'

import { num, numOrNull } from './db.js'
import type { Db } from './db.js'
import type { Row } from './executor.js'

/** A row of `benchdog_migrations`. A time is text: `YYYY-MM-DD HH:MM:SS.ffffff`, in UTC. */
export interface MigrationRow {
  id: string
  plan_hash: string
  spec_version: number
  shape: string
  phase: Phase
  status: Status
  phase_entered_at: string
  sync_mode: string
  flag_key: string
  owner: string
  deadline: string | null
  finalized_by: string | null
  blocked_by: string | null
  last_audit_hash: string | null
  read_percent: number
  created_at: string
  updated_at: string
}

export interface JobRow {
  id: number
  migration_id: string
  kind: string
  status: string
  cursor: string | null
  batch_size: number
  rows_total: number | null
  rows_done: number
  attempts: number
  throttle_reason: string | null
  last_error: string | null
  started_at: string | null
  finished_at: string | null
  updated_at: string
}

export interface CheckRow {
  id: number
  migration_id: string
  kind: 'invariant' | 'full_diff'
  direction: 'forward' | 'reverse'
  name: string | null
  rows_compared: number
  mismatches: number
  sample_keys: string | null
  ran_at: string
}

export interface WriterRow {
  id: number
  migration_id: string
  service: string
  build: string
  dual_write_ready: boolean
  last_seen_at: string
}

export interface EventRow {
  id: number
  migration_id: string
  action: string
  from_phase: Phase | null
  to_phase: Phase
  from_status: Status | null
  to_status: Status
  actor_kind: Actor['kind']
  actor_id: string
  approved_by: string | null
  reason: string | null
  hash: string
  at: string
}

export interface CheckInput {
  kind: CheckRow['kind']
  direction: CheckRow['direction']
  rowsCompared: number
  mismatches: number
  name?: string | null
  sampleKeys?: readonly unknown[]
}

const MIGRATIONS = 'benchdog_migrations'
const JOBS = 'benchdog_migration_jobs'
const CHECKS = 'benchdog_migration_checks'
const COUNTERS = 'benchdog_migration_counters'
const WRITERS = 'benchdog_migration_writers'
const EVENTS = 'benchdog_migration_events'
const TOMBSTONES = 'benchdog_migration_tombstones'

const JOB_TIMES: readonly string[] = ['started_at', 'finished_at', 'updated_at']

const TIME = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?/

const pad = (value: number, size = 2): string => String(value).padStart(size, '0')

/** The text of a time for the database: `YYYY-MM-DD HH:MM:SS.ffffff`, in UTC. */
export function timeText(date: Date): string {
  return (
    `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ` +
    `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}` +
    `.${pad(date.getUTCMilliseconds(), 3)}000`
  )
}

/** The time of a ledger value. The text of the database is in UTC. */
export function ledgerTime(value: string | Date): Date {
  if (value instanceof Date) return value
  const match = TIME.exec(value)
  if (!match) return new Date(value)
  const [, year, month, day, hour, minute, second, fraction = ''] = match
  return new Date(
    Date.UTC(
      Number(year),
      Number(month) - 1,
      Number(day),
      Number(hour),
      Number(minute),
      Number(second),
      Number(fraction.padEnd(3, '0').slice(0, 3)),
    ),
  )
}

/** A time of the ledger with six digits, so that two of them compare as text. */
export const sortTime = (value: string): string => hashTime(value)

/** The form of a time in the hash of an event: ISO 8601 with six digits, as in each runtime. */
export function hashTime(value: string): string {
  const match = TIME.exec(value)
  if (!match) return value
  const [, year, month, day, hour, minute, second, fraction = ''] = match
  return `${year}-${month}-${day}T${hour}:${minute}:${second}.${fraction.padEnd(6, '0').slice(0, 6)}Z`
}

const truthy = (value: unknown): boolean =>
  value === true ||
  value === 1 ||
  value === 1n ||
  value === 't' ||
  value === 'true' ||
  value === '1'

const text = (value: unknown): string | null => (value == null ? null : String(value))

/**
 * The ledger: the tables in the app database that hold the state of each migration.
 * `benchdog migrate init` writes the migration that makes them.
 */
export class Ledger {
  readonly db: Db
  readonly #clock: () => Date
  readonly #columns = new Map<string, string>()
  #lastMs = Number.NaN
  #micro = 0

  constructor(db: Db, clock: () => Date = () => new Date()) {
    this.db = db
    this.#clock = clock
  }

  now(): Date {
    return this.#clock()
  }

  /**
   * The text of the time now, for a ledger column. A JavaScript clock has milliseconds, and
   * the ledger has microseconds. Two stamps of one process in one millisecond get different
   * microseconds, so that the order of a check and a phase change stays clear.
   */
  stamp(): string {
    const ms = this.now().getTime()
    this.#micro = ms === this.#lastMs ? Math.min(this.#micro + 1, 999) : 0
    this.#lastMs = ms
    return `${timeText(new Date(ms)).slice(0, -3)}${pad(this.#micro, 3)}`
  }

  installed(): Promise<boolean> {
    return this.db.tableExists(MIGRATIONS)
  }

  async find(id: string): Promise<MigrationRow | undefined> {
    const row = await this.db.first(
      `SELECT ${this.#select(MIGRATIONS)} FROM ${MIGRATIONS} WHERE id = ?`,
      [id],
    )
    return row && migrationRow(row)
  }

  async all(): Promise<MigrationRow[]> {
    const rows = await this.db.select(
      `SELECT ${this.#select(MIGRATIONS)} FROM ${MIGRATIONS} ORDER BY created_at, id`,
    )
    return rows.map(migrationRow)
  }

  /** Adds a migration in the planned phase. */
  async create(manifest: Manifest, actor: Actor): Promise<MigrationRow> {
    const at = this.stamp()
    const t = this.#time
    await this.db.transaction(async () => {
      await this.db.exec(
        `INSERT INTO ${MIGRATIONS} (id, plan_hash, spec_version, shape, phase, status, phase_entered_at, ` +
          'sync_mode, flag_key, owner, deadline, read_percent, created_at, updated_at) ' +
          `VALUES (?, ?, ?, ?, 'planned', 'active', ${t}, ?, ?, ?, ${this.#date}, 0, ${t}, ${t})`,
        [
          manifest.id,
          manifest.planHash,
          1,
          manifest.shape,
          at,
          manifest.sync.mode,
          manifest.flag,
          manifest.owner,
          manifest.deadline,
          at,
          at,
        ],
      )
      await this.#event({
        id: manifest.id,
        action: 'create',
        phases: [null, 'planned'],
        statuses: [null, 'active'],
        actor,
        at,
      })
    })
    return (await this.find(manifest.id))!
  }

  /**
   * Moves a migration from one state to the next state, with an event. It changes nothing and
   * gives false when a different process moved the migration first.
   */
  apply(
    id: string,
    change: {
      action: string
      from: MigrationState
      to: MigrationState
      actor: Actor
      approvedBy?: string | null
      reason?: string | null
      readPercent?: number | null
    },
  ): Promise<boolean> {
    const at = this.stamp()
    const { from, to } = change
    return this.db.transaction(async () => {
      const sets = ['phase = ?', 'status = ?', `updated_at = ${this.#time}`]
      const binds: unknown[] = [to.phase, to.status, at]
      if (to.phase !== from.phase) {
        sets.push(`phase_entered_at = ${this.#time}`)
        binds.push(at)
      }
      if (change.readPercent != null) {
        sets.push('read_percent = ?')
        binds.push(change.readPercent)
      }
      const changed = await this.db.exec(
        `UPDATE ${MIGRATIONS} SET ${sets.join(', ')} WHERE id = ? AND phase = ? AND status = ?`,
        [...binds, id, from.phase, from.status],
      )
      if (changed === 0) return false
      await this.#event({
        id,
        action: change.action,
        phases: [from.phase, to.phase],
        statuses: [from.status, to.status],
        actor: change.actor,
        approvedBy: change.approvedBy,
        reason: change.reason,
        at,
      })
      return true
    })
  }

  async ramp(id: string, percent: number, actor: Actor, reason?: string | null): Promise<void> {
    const row = (await this.find(id))!
    await this.db.transaction(async () => {
      await this.db.exec(
        `UPDATE ${MIGRATIONS} SET read_percent = ?, updated_at = ${this.#time} WHERE id = ?`,
        [percent, this.stamp(), id],
      )
      await this.#event({
        id,
        action: 'ramp',
        phases: [row.phase, row.phase],
        statuses: [row.status, row.status],
        actor,
        reason: reason ?? `read_percent ${row.read_percent} to ${percent}`,
      })
    })
  }

  /** An event that does not change the phase or the status: a request or its withdrawal. */
  // skillsaw-exempt CQ-PARAM: Public API. A change of the parameters breaks the callers.
  note(
    id: string,
    action: string,
    row: MigrationRow,
    toPhase: Phase,
    actor: Actor,
    reason?: string | null,
  ): Promise<void> {
    return this.db.transaction(() =>
      this.#event({
        id,
        action,
        phases: [row.phase, toPhase],
        statuses: [row.status, row.status],
        actor,
        reason,
      }),
    )
  }

  async finalizedBy(id: string, who: string | null): Promise<void> {
    await this.db.exec(
      `UPDATE ${MIGRATIONS} SET finalized_by = ?, updated_at = ${this.#time} WHERE id = ?`,
      [who, this.stamp(), id],
    )
  }

  async setPlanHash(id: string, planHash: string): Promise<void> {
    await this.db.exec(
      `UPDATE ${MIGRATIONS} SET plan_hash = ?, updated_at = ${this.#time} WHERE id = ?`,
      [planHash, this.stamp(), id],
    )
  }

  async events(id: string): Promise<EventRow[]> {
    const rows = await this.db.select(
      `SELECT ${this.#select(EVENTS)} FROM ${EVENTS} WHERE migration_id = ? ORDER BY id`,
      [id],
    )
    return rows.map(eventRow)
  }

  /** True when the hash of each event follows from the event before it. */
  async eventsValid(id: string): Promise<boolean> {
    let prev: string | null = null
    let valid = true
    for (const row of await this.events(id)) {
      const { id: _id, hash, ...fields } = row
      if (hash !== eventHash(prev, { ...fields, at: hashTime(row.at) })) valid = false
      prev = hash
    }
    return valid
  }

  // --- Writers ---

  heartbeat(id: string, service: string, build: string, ready: boolean): Promise<void> {
    const at = this.stamp()
    // SQLite has no boolean. Its drivers do not all bind `true`.
    const flag = this.db.dialect === 'sqlite' ? Number(ready) : ready
    return this.#upsert(
      [
        `UPDATE ${WRITERS} SET dual_write_ready = ?, last_seen_at = ${this.#time} WHERE migration_id = ? AND service = ? AND build = ?`,
        [flag, at, id, service, build],
      ],
      [
        `INSERT INTO ${WRITERS} (migration_id, service, build, dual_write_ready, last_seen_at) VALUES (?, ?, ?, ?, ${this.#time})`,
        [id, service, build, flag, at],
      ],
    )
  }

  async writers(id: string, since: Date): Promise<WriterRow[]> {
    const rows = await this.db.select(
      `SELECT ${this.#select(WRITERS)} FROM ${WRITERS} WHERE migration_id = ? AND last_seen_at >= ${this.#time} ORDER BY service, build`,
      [id, timeText(since)],
    )
    return rows.map(row => ({
      id: num(row.id),
      migration_id: String(row.migration_id),
      service: String(row.service),
      build: String(row.build),
      dual_write_ready: truthy(row.dual_write_ready),
      last_seen_at: String(row.last_seen_at),
    }))
  }

  // --- Jobs ---

  async job(id: string, kind: string): Promise<JobRow | undefined> {
    const row = await this.db.first(
      `SELECT ${this.#select(JOBS)} FROM ${JOBS} WHERE migration_id = ? AND kind = ? ORDER BY id DESC LIMIT 1`,
      [id, kind],
    )
    return row && jobRow(row)
  }

  async jobs(id: string, kind: string): Promise<JobRow[]> {
    const rows = await this.db.select(
      `SELECT ${this.#select(JOBS)} FROM ${JOBS} WHERE migration_id = ? AND kind = ? ORDER BY id`,
      [id, kind],
    )
    return rows.map(jobRow)
  }

  async createJob(id: string, kind: string, batchSize: number): Promise<JobRow> {
    await this.db.exec(
      `INSERT INTO ${JOBS} (migration_id, kind, status, batch_size, rows_done, attempts, updated_at) ` +
        `VALUES (?, ?, 'pending', ?, 0, 0, ${this.#time})`,
      [id, kind, batchSize, this.stamp()],
    )
    return (await this.job(id, kind))!
  }

  /** Changes columns of a job. The value of `started_at` or `finished_at` is a stamp. */
  async updateJob(jobId: number, attrs: Partial<Record<keyof JobRow, unknown>>): Promise<void> {
    const all: Record<string, unknown> = { ...attrs, updated_at: this.stamp() }
    const names = Object.keys(all)
    const q = (name: string): string => quoteName(name, this.db.dialect)
    const sets = names.map(name => `${q(name)} = ${JOB_TIMES.includes(name) ? this.#time : '?'}`)
    await this.db.exec(`UPDATE ${JOBS} SET ${sets.join(', ')} WHERE id = ?`, [
      ...names.map(name => all[name]),
      jobId,
    ])
  }

  /** Stops each job of a migration that did not end. A retreat to backfilling uses it. */
  async cancelJobs(id: string, kind: string): Promise<void> {
    await this.db.exec(
      `UPDATE ${JOBS} SET status = 'cancelled', updated_at = ${this.#time} WHERE migration_id = ? AND kind = ? ` +
        "AND status NOT IN ('cancelled')",
      [this.stamp(), id, kind],
    )
  }

  /** Makes each failed job of a migration pending again. A retry uses it. */
  async retryJobs(id: string): Promise<void> {
    await this.db.exec(
      `UPDATE ${JOBS} SET status = 'pending', attempts = 0, updated_at = ${this.#time} ` +
        "WHERE migration_id = ? AND status = 'failed'",
      [this.stamp(), id],
    )
  }

  // --- Checks and counters ---

  async addCheck(id: string, check: CheckInput): Promise<void> {
    const q = (name: string): string => quoteName(name, this.db.dialect)
    const keys = (check.sampleKeys ?? []).slice(0, 20).map(key => String(key))
    await this.db.exec(
      `INSERT INTO ${CHECKS} (migration_id, kind, direction, ${q('name')}, rows_compared, mismatches, sample_keys, ran_at) ` +
        `VALUES (?, ?, ?, ?, ?, ?, ?, ${this.#time})`,
      [
        id,
        check.kind,
        check.direction,
        check.name ?? null,
        check.rowsCompared,
        check.mismatches,
        JSON.stringify(keys),
        this.stamp(),
      ],
    )
  }

  /** The newest checks of a migration. */
  async checks(id: string, limit: number): Promise<CheckRow[]> {
    const rows = await this.db.select(
      `SELECT ${this.#select(CHECKS)} FROM ${CHECKS} WHERE migration_id = ? ORDER BY id DESC LIMIT ${Math.trunc(limit)}`,
      [id],
    )
    return rows.map(checkRow)
  }

  /**
   * The last check of each name, for a kind and a direction, that ran at or after `since`.
   * `since` is a time of the ledger, as text: the compare keeps the microseconds.
   */
  async latestChecks(
    id: string,
    kind: CheckRow['kind'],
    direction: CheckRow['direction'],
    since?: string | null,
  ): Promise<CheckRow[]> {
    const rows = await this.db.select(
      `SELECT ${this.#select(CHECKS)} FROM ${CHECKS} WHERE migration_id = ? AND kind = ? AND direction = ? ORDER BY id`,
      [id, kind, direction],
    )
    const last = new Map<string | null, CheckRow>()
    for (const row of rows.map(checkRow)) {
      if (since && sortTime(row.ran_at) < sortTime(since)) continue
      last.set(row.name, row)
    }
    return [...last.values()]
  }

  /** Adds to the counter of the current hour. */
  bump(
    id: string,
    count: { kind: string; direction: string; compared: number; mismatches: number },
  ): Promise<void> {
    const keys = [id, count.kind, count.direction, timeText(hour(this.now()))]
    return this.#upsert(
      [
        `UPDATE ${COUNTERS} SET compared = compared + ?, mismatches = mismatches + ? ` +
          `WHERE migration_id = ? AND kind = ? AND direction = ? AND bucket_at = ${this.#time}`,
        [count.compared, count.mismatches, ...keys],
      ],
      [
        `INSERT INTO ${COUNTERS} (migration_id, kind, direction, bucket_at, compared, mismatches) ` +
          `VALUES (?, ?, ?, ${this.#time}, ?, ?)`,
        [...keys, count.compared, count.mismatches],
      ],
    )
  }

  // --- Tombstones ---

  /** Records that a row went away while the migration ran. */
  tombstone(id: string, key: unknown): Promise<void> {
    const at = this.stamp()
    const column = this.#keyColumn
    return this.#upsert(
      [
        `UPDATE ${TOMBSTONES} SET deleted_at = ${this.#time} WHERE migration_id = ? AND ${column} = ?`,
        [at, id, String(key)],
      ],
      [
        `INSERT INTO ${TOMBSTONES} (migration_id, ${column}, deleted_at) VALUES (?, ?, ${this.#time})`,
        [id, String(key), at],
      ],
    )
  }

  /** The keys of the rows that went away, in the sequence of the first delete of each key. */
  async tombstones(id: string): Promise<string[]> {
    const rows = await this.db.select(
      `SELECT ${this.#keyColumn} AS k FROM ${TOMBSTONES} WHERE migration_id = ? ORDER BY id`,
      [id],
    )
    return rows.map(row => String(row.k))
  }

  /** The time of the delete of a key, as the ledger text, or null when the key has no tombstone. */
  async tombstoneAt(id: string, key: unknown): Promise<string | null> {
    const row = await this.db.first(
      `SELECT ${this.#select(TOMBSTONES)} FROM ${TOMBSTONES} WHERE migration_id = ? AND ${this.#keyColumn} = ?`,
      [id, String(key)],
    )
    return row ? String(row.deleted_at) : null
  }

  /** Removes the tombstone of a key: the row is there again. */
  async clearTombstone(id: string, key: unknown): Promise<void> {
    await this.db.exec(
      `DELETE FROM ${TOMBSTONES} WHERE migration_id = ? AND ${this.#keyColumn} = ?`,
      [id, String(key)],
    )
  }

  async resetCounters(id: string, kind: string): Promise<void> {
    await this.db.exec(`DELETE FROM ${COUNTERS} WHERE migration_id = ? AND kind = ?`, [id, kind])
  }

  /** The sum of the counters from the hour of `since`. */
  async counter(
    id: string,
    kind: string,
    direction: string,
    since: Date,
  ): Promise<{ compared: number; mismatches: number }> {
    const row = await this.db.first(
      'SELECT COALESCE(SUM(compared), 0) AS compared, COALESCE(SUM(mismatches), 0) AS mismatches ' +
        `FROM ${COUNTERS} WHERE migration_id = ? AND kind = ? AND direction = ? AND bucket_at >= ${this.#time}`,
      [id, kind, direction, timeText(hour(since))],
    )
    return { compared: num(row?.compared), mismatches: num(row?.mismatches) }
  }

  /** The placeholder of a time. PostgreSQL gets the type, for a driver that sends text. */
  get #time(): string {
    return this.db.dialect === 'postgres' ? 'CAST(? AS timestamp)' : '?'
  }

  /** `key` is a reserved word of MySQL. */
  get #keyColumn(): string {
    return quoteName('key', this.db.dialect)
  }

  get #date(): string {
    return this.db.dialect === 'postgres' ? 'CAST(? AS date)' : '?'
  }

  /**
   * The columns of a table for a SELECT. A time comes back as text with six digits, so that
   * the time zone of the process and the precision of a JavaScript Date do not change it.
   */
  #select(table: string): string {
    const known = this.#columns.get(table)
    if (known !== undefined) return known
    const dialect = this.db.dialect
    const q = (name: string): string => quoteName(name, dialect)
    const columns = LEDGER_TABLES.find(item => item.name === table)!.columns.map(column => {
      const name = q(column.name)
      if (column.type !== 'datetime' && column.type !== 'date') return name
      const time = column.type === 'datetime'
      if (dialect === 'postgres') {
        return `to_char(${name}, '${time ? 'YYYY-MM-DD HH24:MI:SS.US' : 'YYYY-MM-DD'}') AS ${name}`
      }
      if (dialect === 'mysql') {
        return `DATE_FORMAT(${name}, '${time ? '%Y-%m-%d %H:%i:%s.%f' : '%Y-%m-%d'}') AS ${name}`
      }
      return name
    })
    const list = [q('id'), ...columns].join(', ')
    this.#columns.set(table, list)
    return list
  }

  /**
   * Updates the row, or inserts it when there is none. Each try is in a savepoint: a unique
   * violation from a concurrent insert does not abort the transaction of the caller.
   */
  async #upsert(
    update: [string, unknown[]],
    insert: [string, unknown[]],
    tries = 0,
  ): Promise<void> {
    try {
      await this.db.transaction(async () => {
        if ((await this.db.exec(...update)) === 0) await this.db.exec(...insert)
      })
    } catch (error) {
      if (tries >= 3 || !uniqueViolation(error)) throw error
      await this.#upsert(update, insert, tries + 1)
    }
  }

  async #event(entry: EventEntry): Promise<void> {
    const { id, action, phases, statuses, actor } = entry
    const more = entry
    const at = more.at ?? this.stamp()
    const fields = {
      migration_id: id,
      action,
      from_phase: phases[0],
      to_phase: phases[1],
      from_status: statuses[0],
      to_status: statuses[1],
      actor_kind: actor.kind,
      actor_id: actor.id,
      approved_by: more.approvedBy ?? null,
      reason: more.reason ?? null,
    }
    const prev = await this.db.value(
      `SELECT hash FROM ${EVENTS} WHERE migration_id = ? ORDER BY id DESC LIMIT 1`,
      [id],
    )
    const hash = eventHash(text(prev), { ...fields, at: hashTime(at) })
    const q = (name: string): string => quoteName(name, this.db.dialect)
    const columns = [...Object.keys(fields), 'hash', 'at']
    await this.db.exec(
      `INSERT INTO ${EVENTS} (${columns.map(q).join(', ')}) VALUES (${columns.map(name => (name === 'at' ? this.#time : '?')).join(', ')})`,
      [...Object.values(fields), hash, at],
    )
    await this.db.exec(`UPDATE ${MIGRATIONS} SET last_audit_hash = ? WHERE id = ?`, [hash, id])
  }
}

/** An event to write: the move of the phase and the status, and who did it. */
interface EventEntry {
  id: string
  action: string
  phases: [Phase | null, Phase]
  statuses: [Status | null, Status]
  actor: Actor
  approvedBy?: string | null
  reason?: string | null
  at?: string
}

/** The start of the hour of a time. The counters have one row for each hour. */
function hour(date: Date): Date {
  return new Date(Math.floor(date.getTime() / 3_600_000) * 3_600_000)
}

/**
 * The hash of an event: SHA-256 of the hash before it, a newline, and the fields as JSON with
 * the keys in order. Each runtime writes the same bytes, so one ledger serves them all.
 */
export function eventHash(prev: string | null, fields: Record<string, unknown>): string {
  const sorted = Object.fromEntries(
    Object.keys(fields)
      .sort()
      .map(name => [name, fields[name]]),
  )
  return createHash('sha256')
    .update(`${prev ?? ''}\n${JSON.stringify(sorted)}`)
    .digest('hex')
}

function uniqueViolation(error: unknown): boolean {
  const { code, errno, message } = (error ?? {}) as {
    code?: unknown
    errno?: unknown
    message?: unknown
  }
  return (
    code === '23505' ||
    code === 'ER_DUP_ENTRY' ||
    errno === 1062 ||
    (typeof code === 'string' && code.startsWith('SQLITE_CONSTRAINT')) ||
    /unique constraint/i.test(String(message))
  )
}

function migrationRow(row: Row): MigrationRow {
  return {
    id: String(row.id),
    plan_hash: String(row.plan_hash),
    spec_version: num(row.spec_version),
    shape: String(row.shape),
    phase: row.phase as Phase,
    status: row.status as Status,
    phase_entered_at: String(row.phase_entered_at),
    sync_mode: String(row.sync_mode),
    flag_key: String(row.flag_key),
    owner: String(row.owner),
    deadline: text(row.deadline),
    finalized_by: text(row.finalized_by),
    blocked_by: text(row.blocked_by),
    last_audit_hash: text(row.last_audit_hash),
    read_percent: num(row.read_percent),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  }
}

function jobRow(row: Row): JobRow {
  return {
    id: num(row.id),
    migration_id: String(row.migration_id),
    kind: String(row.kind),
    status: String(row.status),
    cursor: text(row.cursor),
    batch_size: num(row.batch_size),
    rows_total: numOrNull(row.rows_total),
    rows_done: num(row.rows_done),
    attempts: num(row.attempts),
    throttle_reason: text(row.throttle_reason),
    last_error: text(row.last_error),
    started_at: text(row.started_at),
    finished_at: text(row.finished_at),
    updated_at: String(row.updated_at),
  }
}

function checkRow(row: Row): CheckRow {
  return {
    id: num(row.id),
    migration_id: String(row.migration_id),
    kind: row.kind as CheckRow['kind'],
    direction: row.direction as CheckRow['direction'],
    name: text(row.name),
    rows_compared: num(row.rows_compared),
    mismatches: num(row.mismatches),
    sample_keys: text(row.sample_keys),
    ran_at: String(row.ran_at),
  }
}

function eventRow(row: Row): EventRow {
  return {
    id: num(row.id),
    migration_id: String(row.migration_id),
    action: String(row.action),
    from_phase: text(row.from_phase) as Phase | null,
    to_phase: row.to_phase as Phase,
    from_status: text(row.from_status) as Status | null,
    to_status: row.to_status as Status,
    actor_kind: row.actor_kind as Actor['kind'],
    actor_id: String(row.actor_id),
    approved_by: text(row.approved_by),
    reason: text(row.reason),
    hash: String(row.hash),
    at: String(row.at),
  }
}
