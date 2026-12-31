import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import Ajv2020 from 'ajv/dist/2020.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { Control, adminApi, runSqlMigrations } from '../src/index.js'
import type { AdminApiOptions, AdminResponse, Runtime } from '../src/index.js'
import { ENGINES, SCHEMA_DIR, ana, compile, makeRuntime, noSleep, openDb } from './support.js'
import type { Compiled, TestDb } from './support.js'

const schema = JSON.parse(readFileSync(join(SCHEMA_DIR, 'admin.schema.json'), 'utf8')) as {
  $id: string
}
const ajv = new Ajv2020({ allErrors: true, strict: false })
ajv.addSchema(schema)

type Body = Record<string, unknown>

/** Each answer must match spec/schema/migrate/admin.schema.json. */
function checkShape(method: string, path: string, answer: AdminResponse): void {
  let name: string
  if (answer.status === 409) name = 'refusal'
  else if (answer.status !== 200) return
  else if (method === 'GET' && path === '/migrations') name = 'list'
  else name = 'detail'
  const validate = ajv.getSchema(`${schema.$id}#/$defs/${name}`)!
  // The answer goes to JSON and back, as on the wire.
  validate(JSON.parse(JSON.stringify(answer.body)))
  expect(validate.errors ?? []).toEqual([])
}

describe.each(ENGINES)('the admin API on $engine', ({ engine, skip }) => {
  const id = 'api_email'
  let db: TestDb
  let compiled: Compiled
  let runtime: Runtime
  let control: Control
  let roles: Record<string, string>
  let api: ReturnType<typeof adminApi>

  const make = (options: Partial<AdminApiOptions> = {}): ReturnType<typeof adminApi> =>
    adminApi({
      runtime,
      authenticate: request => {
        const user = request.headers?.['x-user']
        return typeof user === 'string' ? { id: user } : null
      },
      roleFor: user => roles[String(user.id)],
      ...options,
    })

  const call = async (
    method: string,
    path: string,
    options: { user?: string | null; body?: unknown } = {},
  ): Promise<[number, Body]> => {
    const user = options.user === undefined ? 'ana' : options.user
    const answer = await api({
      method,
      path,
      headers: user === null ? {} : { 'x-user': user },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    })
    checkShape(method, path, answer)
    return [answer.status, answer.body as Body]
  }

  const act = (action: string, more: { user?: string } & Body = {}): Promise<[number, Body]> => {
    const { user, ...extra } = more
    return call('POST', `/migrations/${id}/actions`, {
      user,
      body: { action, reason: 'spec', ...extra },
    })
  }

  const bump = (compared: number, mismatches: number): Promise<void> =>
    runtime.ledger.bump(id, { kind: 'shadow', direction: 'forward', compared, mismatches })

  /** From planned to verifying, with the checks that the next gate needs. */
  const toVerifying = async (): Promise<void> => {
    await runSqlMigrations(db.executor, db.dir, { phase: 'pre' })
    await runtime.heartbeat()
    for (let n = 0; n < 3; n++) await control.advance({ actor: ana })
    await runtime.backfillRunner(id, noSleep).run()
    await control.advance({ actor: ana })
    await runtime.verifier(id).run()
    await bump(4, 0)
  }

  beforeEach(async context => {
    if (skip) return context.skip()
    db = await openDb(engine, 'admin')
    compiled = compile(db, 'sql_normalize_email', {
      id,
      manifest: { policy: { shadowReads: true, minSamples: 4, shadowRate: 0.25 } as never },
    })
    runtime = makeRuntime(db, compiled.manifest)
    control = runtime.control(id)
    roles = { ana: 'editor', ben: 'approver', vic: 'viewer' }
    api = make()
    await db.executor.query("INSERT INTO users (email) VALUES ('A@b.c'), ('d@e.f')")
    await control.register(ana)
  })
  afterEach(async () => {
    await db?.close()
  })

  it('lists the migrations with the gates of the next phase', async () => {
    const [status, body] = await call('GET', '/migrations', { user: 'vic' })
    expect(status).toBe(200)
    expect((body.migrations as Body[])[0]).toMatchObject({
      id,
      phase: 'planned',
      status: 'active',
      next: 'expanded',
      table: 'users',
      gates: [{ name: 'expand_applied', open: false }],
      needsApproval: false,
      pendingRequest: null,
      backfill: null,
    })
  })

  it('gives the detail of one migration', async () => {
    const [status, body] = await call('GET', `/migrations/${id}/`, { user: 'vic' })
    expect(status).toBe(200)
    expect(body).toMatchObject({
      planHash: compiled.manifest.planHash,
      auditValid: true,
      canRollback: true,
      permissions: { operate: false, approve: false },
    })
    expect(body.facts).toMatchObject({ expandApplied: false })
    expect((body.events as Body[]).map(event => event.action)).toEqual(['create'])
    expect(body.behaviour).toMatchObject({ write: 'old', read: 'old' })
  })

  it('says that the audit trail is not valid after a change of an event', async () => {
    const auditValid = async () => (await call('GET', `/migrations/${id}`))[1].auditValid
    expect(await auditValid()).toBe(true)
    await db.executor.query("UPDATE benchdog_migration_events SET actor_id = 'eve'")
    expect(await auditValid()).toBe(false)
  })

  it('refuses a person with no session, with no role, or with a role that is too low', async () => {
    const [status, body] = await call('GET', '/migrations', { user: null })
    expect([status, body.code]).toEqual([401, 'UNAUTHENTICATED'])
    expect((await call('GET', '/migrations', { user: 'zed' }))[0]).toBe(403)
    expect((await act('advance', { user: 'vic' }))[0]).toBe(403)
    expect((await act('approve', { user: 'ana' }))[0]).toBe(403)
  })

  it('gives the refusal of the phase machine with the closed gates', async () => {
    const answer = await api({
      method: 'POST',
      path: `/migrations/${id}/actions`,
      headers: { 'x-user': 'ana' },
      // A framework can give the body as a value.
      body: { action: 'advance', reason: 'spec' },
    })
    expect(answer.status).toBe(409)
    expect(answer.headers).toEqual({ 'content-type': 'application/problem+json' })
    expect(answer.body).toMatchObject({
      type: 'about:blank',
      status: 409,
      code: 'REFUSED',
      refusal: 'gate_failed',
      missing: ['expand_applied'],
    })
  })

  it('needs a reason and a known action', async () => {
    const path = `/migrations/${id}/actions`
    const [status, body] = await call('POST', path, { body: { action: 'advance' } })
    expect([status, body.code]).toEqual([422, 'INVALID'])
    expect((await act('explode'))[0]).toBe(422)
    expect((await call('POST', path, { body: [] }))[0]).toBe(422)
    const text = await api({ method: 'POST', path, headers: { 'x-user': 'ana' }, body: '{' })
    expect(text.body).toMatchObject({ status: 422, title: 'The body is not JSON' })
    expect((await call('GET', '/migrations/none'))[0]).toBe(404)
    expect((await call('GET', '/nothing'))[0]).toBe(404)
    expect((await act('ramp', { percent: 1.5 }))[0]).toBe(409)
  })

  it('moves a migration, and cuts over with the approval of a second person', async () => {
    await toVerifying()
    expect((await act('verify'))[0]).toBe(200)
    const [status, body] = await act('advance')
    expect([status, body.phase]).toEqual([200, 'reads_ramping'])
    expect((await act('ramp', { percent: 'all' }))[0]).toBe(422)
    expect((await act('ramp', { percent: 100 }))[1]).toMatchObject({
      readPercent: 100,
      needsApproval: true,
    })

    // The cut over: ana asks, and ana cannot approve. Ben approves.
    expect((await act('advance'))[1]).toMatchObject({ refusal: 'approval_required' })
    expect((await act('request'))[1].pendingRequest).toMatchObject({ by: 'ana', to: 'cut_over' })
    roles.ana = 'approver'
    expect((await act('approve', { user: 'ana' }))[1]).toMatchObject({ refusal: 'self_approval' })
    const [code, cut] = await act('approve', { user: 'ben' })
    expect([code, cut.phase, cut.pendingRequest]).toEqual([200, 'cut_over', null])
    expect((cut.events as Body[]).at(-1)).toMatchObject({
      action: 'advance',
      actorId: 'ana',
      approvedBy: 'ben',
    })
    expect(cut.auditValid).toBe(true)
    expect((await act('retreat', { to: 'verifying' }))[1]).toMatchObject({
      phase: 'verifying',
      readPercent: 0,
    })
    expect((await act('retreat', { to: 'nowhere' }))[1]).toMatchObject({ refusal: 'unknown_phase' })
    expect((await act('pause'))[1]).toMatchObject({ status: 'paused' })
    expect((await act('resume'))[1]).toMatchObject({ status: 'active' })
  })

  it('withdraws a request, and a request does not stay after a phase change', async () => {
    await toVerifying()
    await control.advance({ actor: ana })
    expect((await act('approve', { user: 'ben' }))[1]).toMatchObject({ refusal: 'no_request' })
    await act('request')
    expect((await act('withdraw'))[1].pendingRequest).toBeNull()
    await act('request')
    await control.retreat({ to: 'verifying', actor: ana })
    expect(await control.pendingRequest()).toBeNull()
    expect((await act('request'))[1]).toMatchObject({ refusal: 'no_approval_needed' })
  })

  it('starts the backfill on the job system of the host', async () => {
    const [status, body] = await act('backfill')
    expect(status).toBe(422)
    expect(body.title).toMatch(/no job system/)
    const started: string[] = []
    api = make({
      authenticate: () => ({ id: 'ana' }),
      roleFor: () => 'admin',
      enqueue: migration => started.push(migration),
    })
    expect(
      (
        await call('POST', `/migrations/${id}/actions`, {
          body: { action: 'backfill', reason: 'go' },
        })
      )[0],
    ).toBe(200)
    expect(started).toEqual([id])
  })

  it('gives the attest values that have the right type to the control', async () => {
    const advance = vi.spyOn(Control.prototype, 'advance').mockResolvedValue({
      phase: 'planned',
      status: 'active',
    } as never)
    const attest = { referenceCount: 2, flagArchived: true, scaffoldingRemoved: false, extra: 1 }
    expect((await act('advance', { attest }))[0]).toBe(200)
    expect(advance).toHaveBeenLastCalledWith({
      actor: { kind: 'person', id: 'ana' },
      attest: { referenceCount: 2, flagArchived: true, scaffoldingRemoved: false },
      reason: 'spec',
    })
    const wrong = { referenceCount: '2', flagArchived: 'yes', scaffoldingRemoved: 1 }
    for (const given of [wrong, [], null, 'text']) {
      await act('advance', { attest: given })
      expect(advance.mock.lastCall![0]!.attest).toEqual({})
    }
    advance.mockRestore()
  })

  it('needs a reason of 1 to 1000 characters that is not blank', async () => {
    for (const reason of ['', '   ', 'x'.repeat(1001), 5, null]) {
      const [status, body] = await act('advance', { reason })
      expect([status, body.code]).toEqual([422, 'INVALID'])
    }
    // A reason at the limit passes the check: the phase machine then refuses the gate.
    expect((await act('advance', { reason: 'x'.repeat(1000) }))[0]).toBe(409)
  })

  it('gives the rollback, the verify direction and the other actions to the control', async () => {
    const rollback = vi.spyOn(Control.prototype, 'rollback').mockResolvedValue({
      phase: 'rolled_back',
      status: 'active',
    } as never)
    expect((await act('rollback'))[0]).toBe(200)
    expect(rollback).toHaveBeenCalledWith({ actor: { kind: 'person', id: 'ana' }, reason: 'spec' })
    rollback.mockRestore()

    const run = vi.fn().mockResolvedValue([])
    const verifier = vi.spyOn(runtime, 'verifier').mockReturnValue({ run } as never)
    await act('verify', { direction: 'reverse' })
    await act('verify', { direction: 'sideways' })
    await act('verify')
    expect(run.mock.calls).toEqual([['reverse'], ['forward'], ['forward']])
    verifier.mockRestore()

    const change = vi.spyOn(Control.prototype, 'change')
    await act('pause')
    expect(change).toHaveBeenCalledWith('pause', {
      actor: { kind: 'person', id: 'ana' },
      reason: 'spec',
    })
    change.mockRestore()
  })

  describe('the guard of the reads', () => {
    beforeEach(async context => {
      if (skip) return context.skip()
      await toVerifying()
      await control.advance({ actor: ana })
      await control.ramp(50, { actor: ana })
    })

    it('moves the reads back when the shadow mismatch rate is over the budget', async () => {
      await bump(3, 3)
      expect(await control.guardReads()).toBeNull()
      await bump(5, 0)
      await runtime.heartbeat()
      expect(await runtime.ledger.find(id)).toMatchObject({ phase: 'verifying', read_percent: 0 })
      expect((await runtime.ledger.events(id)).at(-1)).toMatchObject({
        action: 'retreat',
        actor_kind: 'automation',
        reason: 'read guard: shadow mismatch rate 0.375',
      })
    })

    it('does not move the reads when the rate is in the budget', async () => {
      await bump(8, 2)
      expect(await control.guardReads()).toBeNull()
      expect((await runtime.ledger.find(id))!.phase).toBe('reads_ramping')
    })

    it('moves the reads back on harm from the Observe guard, also after the cut over', async () => {
      await control.ramp(100, { actor: ana })
      await control.advance({ actor: ana, approval: 'ben' })
      runtime.config.signals = () => ({ observeGuard: 'harm' })
      expect(await control.guardReads()).toMatchObject({ phase: 'verifying' })
    })
  })

  it('gives each batch of shadow reads to the onShadow setting', async () => {
    const seen: unknown[][] = []
    runtime.config.onShadow = (...args) => seen.push(args)
    await toVerifying()
    for (let n = 0; n < 2; n++) await runtime.read(id, { old: () => 'a', new: () => 'b' })
    await runtime.flushShadow()
    expect(seen).toEqual([[id, 2, 2]])
  })
})
