import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { Runtime, eventHash, ledgerTime } from '../src/index.js'
import { hashTime, timeText } from '../src/ledger.js'
import { ENGINES, ana, compile, makeRuntime, openDb } from './support.js'
import type { TestDb } from './support.js'

// The values are from the Ruby runtime: Digest::SHA256 of the hash before, a newline, and
// JSON.generate of the sorted fields (ruby/benchdog-migrate/lib/.../runtime/ledger.rb).
const CREATE = {
  migration_id: 'normalize_email',
  action: 'create',
  from_phase: null,
  to_phase: 'planned',
  from_status: null,
  to_status: 'active',
  actor_kind: 'person',
  actor_id: 'ana',
  approved_by: null,
  reason: null,
}
const RUBY_FIRST = '90a220748abadd4589c37700ef4688b7c42b1d462493dbb4ffaa05a90180936f'
const RUBY_SECOND = '655d4935b6a793c99fde65e97576e1921a16bc51e3afa670d803ecbdf4d7008f'

describe('the hash chain of the events', () => {
  it('gives the bytes of the Ruby runtime', () => {
    const first = eventHash(null, { ...CREATE, at: '2026-12-12T07:00:00.123456Z' })
    expect(first).toBe(RUBY_FIRST)
    const second = eventHash(first, {
      ...CREATE,
      action: 'advance',
      from_phase: 'planned',
      to_phase: 'expanded',
      from_status: 'active',
      reason: 'é "quoted" \n line / <tag>   \u0001',
      approved_by: 'ben',
      at: '2026-12-12T07:00:01.000000Z',
    })
    expect(second).toBe(RUBY_SECOND)
  })

  it('keeps the six digits of a time from a different runtime', () => {
    expect(hashTime('2026-12-12 07:00:00.123456')).toBe('2026-12-12T07:00:00.123456Z')
    expect(hashTime('2026-12-12 07:00:00')).toBe('2026-12-12T07:00:00.000000Z')
    expect(timeText(new Date('2026-12-12T07:00:00.120Z'))).toBe('2026-12-12 07:00:00.120000')
    expect(ledgerTime('2026-12-12 07:00:00.123456').toISOString()).toBe('2026-12-12T07:00:00.123Z')
    expect(ledgerTime('2026-12-12T07:00:00Z').toISOString()).toBe('2026-12-12T07:00:00.000Z')
  })
})

describe.each(ENGINES)('the ledger on $engine', ({ engine, skip }) => {
  let db: TestDb
  let runtime: Runtime
  const id = 'ledger_email'

  beforeEach(async context => {
    if (skip) return context.skip()
    db = await openDb(engine, 'ledger')
    runtime = makeRuntime(db, compile(db, 'sql_normalize_email', { id }).manifest)
  })
  afterEach(async () => {
    await db?.close()
  })

  it('verifies an event that the Ruby runtime wrote, with microseconds', async () => {
    const at =
      engine === 'postgres'
        ? "timestamp '2026-12-12 07:00:00.123456'"
        : "'2026-12-12 07:00:00.123456'"
    await db.executor.query(
      'INSERT INTO benchdog_migration_events (migration_id, action, from_phase, to_phase, from_status, ' +
        'to_status, actor_kind, actor_id, approved_by, reason, hash, at) VALUES ' +
        `('normalize_email', 'create', NULL, 'planned', NULL, 'active', 'person', 'ana', NULL, NULL, '${RUBY_FIRST}', ${at})`,
    )
    expect(await runtime.ledger.eventsValid('normalize_email')).toBe(true)
    expect((await runtime.ledger.events('normalize_email'))[0]!.at).toBe(
      '2026-12-12 07:00:00.123456',
    )
  })

  it('adds a migration one time, and takes a new plan only in the planned phase', async () => {
    const control = runtime.control(id)
    const row = await control.register(ana)
    expect(row).toMatchObject({
      phase: 'planned',
      status: 'active',
      read_percent: 0,
      sync_mode: 'trigger',
      owner: "it's-a-team",
      deadline: null,
      spec_version: 1,
    })
    expect(row.last_audit_hash).toMatch(/^[0-9a-f]{64}$/)
    expect((await control.register(ana)).created_at).toBe(row.created_at)
    expect(await runtime.ledger.events(id)).toHaveLength(1)

    const changed = { ...runtime.manifest(id), planHash: 'f'.repeat(64), deadline: '2027-02-01' }
    const next = new Runtime({ executor: db.executor, manifests: [changed] })
    expect((await next.control(id).register(ana)).plan_hash).toBe('f'.repeat(64))
    await db.executor.query("UPDATE benchdog_migrations SET phase = 'expanded'")
    await expect(runtime.control(id).register(ana)).rejects.toThrow(
      /changed after the migration started/,
    )
  })

  it('keeps a deadline as a date', async () => {
    const manifest = { ...runtime.manifest(id), id: 'dated', deadline: '2027-02-01' }
    const dated = new Runtime({ executor: db.executor, manifests: [manifest] })
    expect((await dated.control('dated').register(ana)).deadline).toBe('2027-02-01')
  })

  it('counts the shadow reads by the hour, and a concurrent bump does not lose a count', async () => {
    const bump = (): Promise<void> =>
      runtime.ledger.bump(id, { kind: 'shadow', direction: 'forward', compared: 2, mismatches: 1 })
    await Promise.all([bump(), bump(), bump()])
    const since = new Date(Date.now() - 60_000)
    expect(await runtime.ledger.counter(id, 'shadow', 'forward', since)).toEqual({
      compared: 6,
      mismatches: 3,
    })
    await runtime.ledger.resetCounters(id, 'shadow')
    expect(await runtime.ledger.counter(id, 'shadow', 'forward', since)).toEqual({
      compared: 0,
      mismatches: 0,
    })
  })

  it('refuses an action when a different process moved the migration first', async () => {
    await runtime.control(id).register(ana)
    const applied = await runtime.ledger.apply(id, {
      action: 'pause',
      from: { phase: 'expanded', status: 'active' },
      to: { phase: 'expanded', status: 'paused' },
      actor: ana,
    })
    expect(applied).toBe(false)
    expect(await runtime.ledger.events(id)).toHaveLength(1)
  })

  it('says that a migration is not in the ledger', async () => {
    await expect(runtime.control(id).row()).rejects.toThrow(/is not in the ledger/)
    expect(await runtime.state(id)).toEqual({ phase: 'planned', status: 'active', readPercent: 0 })
  })
})
