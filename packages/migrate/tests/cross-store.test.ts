import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { STATEMENT_BREAK, compilePlan } from '../src/compiler/index.js'

const dir = join(
  fileURLToPath(new URL('../../../spec', import.meta.url)),
  'vectors/migrate/compile',
)
const NOW = new Date('2026-12-12T07:00:00Z')
const plan = (name: string): string => readFileSync(join(dir, name, 'plan.yaml'), 'utf8')

type Row = Record<string, unknown>

describe('a cross-store plan from Redis to SQLite', () => {
  const app = () => {
    const result = compilePlan(plan('redis_sqlite_sessions'), { now: NOW })
    if (!result.ok) throw new Error(JSON.stringify(result.problems))
    const db = new DatabaseSync(':memory:')
    const expand = result.files.find(file => file.path.endsWith('expand.sql'))!.content
    for (const sql of expand.split(STATEMENT_BREAK)) db.exec(sql)
    const run = (name: string, binds: Record<string, unknown> = {}): Row[] => {
      const { sql, binds: names } = result.manifest.statements[name]!
      const values = names.map(bind => binds[bind] as string | number | null)
      const prepared = db.prepare(sql)
      if (/^\s*SELECT/i.test(sql)) return prepared.all(...values) as Row[]
      prepared.run(...values)
      return []
    }
    return { manifest: result.manifest, run }
  }

  it('has the prefix of the keys, the outbox and the column mapping', () => {
    expect(app().manifest.crossStore).toEqual({
      sourceStore: 'redis',
      prefix: 'session',
      outbox: 'bdm_outbox_redis_sqlite_sessions',
      forward: { user_id: 'user_id', data: 'data', seen_at: 'seen_at' },
      reverse: { user_id: 'user_id', data: 'data', seen_at: 'seen_at' },
    })
  })

  it('writes, reads and removes a target row by its key', () => {
    const { run } = app()
    run('writeTarget', { key: 'b', user_id: 'u2', data: '{}', seen_at: null })
    run('writeTarget', { key: 'a', user_id: 'u1', data: '{}', seen_at: 't1' })
    run('writeTarget', { key: 'a', user_id: 'u1', data: '{"x":1}', seen_at: 't2' })
    expect(run('selectTarget', { key: 'a' })).toEqual([
      { id: 'a', user_id: 'u1', data: '{"x":1}', seen_at: 't2' },
    ])
    expect(run('targetTotal')[0]!.n).toBe(2)
    expect(run('targetRangeFirst', { limit: 1 }).map(row => row.id)).toEqual(['a'])
    expect(run('targetRange', { lo: 'a', limit: 5 }).map(row => row.id)).toEqual(['b'])
    run('deleteTarget', { key: 'a' })
    expect(run('selectTarget', { key: 'a' })).toEqual([])
  })

  it('keeps the writes after the cut over in the outbox, in order', () => {
    const { run } = app()
    run('outboxAdd', { key: 'a', op: 'upsert', at: '2026-12-12 07:00:00' })
    run('outboxAdd', { key: 'b', op: 'delete', at: '2026-12-12 07:00:01' })
    const pending = run('outboxPending', { limit: 10 })
    expect(pending.map(row => [row.key, row.op])).toEqual([
      ['a', 'upsert'],
      ['b', 'delete'],
    ])
    run('outboxDone', { id: pending[0]!.id, at: '2026-12-12 07:00:02' })
    expect(run('outboxCount')[0]!.n).toBe(1)
    expect(run('outboxPending', { limit: 10 }).map(row => row.key)).toEqual(['b'])
  })
})

describe('the limits of a cross-store plan', () => {
  const problems = (text: string): unknown => compilePlan(text, { now: NOW })

  it('refuses a transform that is not a hook or one column', () => {
    const text = plan('redis_sessions').replace(
      'user_id: user_id, data',
      'user_id: lower(user_id), data',
    )
    expect(problems(text)).toMatchObject({ ok: false, problems: [{ code: 'expr_unsupported' }] })
  })

  it('takes a hook in each direction', () => {
    const text = plan('redis_sessions')
      .replace(/forward: .*/, 'forward: { hook: Sessions.toRow }')
      .replace(/reverse: .*/, 'reverse: { hook: Sessions.toHash }')
    const result = compilePlan(text, { now: NOW })
    expect(result.ok && result.manifest.crossStore).toMatchObject({ forward: null, reverse: null })
  })

  it('refuses a migrator that does not take SQL, and SQL invariants', () => {
    expect(
      problems(plan('redis_sessions').replace('migrator: sql', 'migrator: rails')),
    ).toMatchObject({
      ok: false,
      problems: [{ code: 'unsupported' }],
    })
    const text = plan('redis_sessions').replace(
      'fullDiff: true',
      'fullDiff: true\n  invariants: ["user_id <> \'\'"]',
    )
    expect(problems(text)).toMatchObject({ ok: false, problems: [{ code: 'unsupported' }] })
  })
})
