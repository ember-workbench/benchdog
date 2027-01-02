import { describe, expect, it } from 'vitest'

export { OBSERVE_FIXTURE, ObserveApiHarness, observeApiContract } from './observe.js'
export { SENT_EMAILS } from './alert-outbox.js'
export type { SentEmail } from './alert-outbox.js'

/**
 * The fixture that a host MUST set up for the contract:
 *
 * - Environments, in this order: `development` (promotes to `production`), `production`, and
 *   `regulated` (protected: a change needs an approval).
 * - Users, sent as `Authorization: Bearer <id>`. No header, or an unknown id, is not signed in.
 *   - `alice`: `admin` in each environment.
 *   - `eve`: `editor` in `development` and `regulated`, `viewer` in `production`.
 *   - `val`: `viewer` in each environment.
 *   - `amy`: `approver` in `regulated` only.
 * - The cron secret is `contract-cron`.
 * - The client actor (for `GET /client`) is the signed-in user: `{ id: "user:<id>" }`.
 * - The `references` option is `CONTRACT_FIXTURE.references` (for `GET /references`).
 * - The `groups` option has one group, `staff`. Its only member is the actor `user:alice`.
 * - The `audience` option has the groups and the actor types of `CONTRACT_FIXTURE.audience`. Its
 *   `lookupActors` searches `CONTRACT_FIXTURE.audience.actors`: `q` matches a part of the id or
 *   of the name, in any letter case, and `ids` matches the full id.
 * - The store is empty, and each `makeHost()` call gives a new host with a new store.
 */
export const CONTRACT_FIXTURE = {
  environments: [
    { name: 'development', protected: false, promotesTo: 'production' },
    { name: 'production', protected: false, promotesTo: null },
    { name: 'regulated', protected: true, promotesTo: null },
  ],
  roles: {
    alice: { development: 'admin', production: 'admin', regulated: 'admin' },
    eve: { development: 'editor', production: 'viewer', regulated: 'editor' },
    val: { development: 'viewer', production: 'viewer', regulated: 'viewer' },
    amy: { regulated: 'approver' },
  },
  cronSecret: 'contract-cron',
  references: {
    root: '/srv/app',
    generatedAt: '2026-12-01T12:00:00.000Z',
    references: {
      'new-checkout': [
        { file: 'app/checkout.ts', line: 12, text: "if (flags.enabled('new-checkout', actor)) {" },
        { file: 'app/views/cart.gts', line: 3, text: '{{#if (enabled "new-checkout")}}' },
      ],
      'old-search': [],
    },
  },
  audience: {
    groups: [
      { key: 'staff', description: 'The employees' },
      { key: 'trial', description: 'Accounts in a trial' },
    ],
    actorTypes: [{ type: 'user', label: 'A person' }, { type: 'org' }],
    actors: [
      { id: 'user:alice', name: 'Alice' },
      { id: 'user:eve', name: 'Eve', note: 'eve@example.com' },
      { id: 'org:1', name: 'Acme' },
    ],
  },
} as const

/** A running host. `baseUrl` is the API root, for example `http://127.0.0.1:4000/benchdog/api`. */
export interface Host {
  baseUrl: string
  close(): Promise<void>
}

type User = 'alice' | 'eve' | 'val' | 'amy' | null

export function adminApiContract(name: string, makeHost: () => Promise<Host>): void {
  const call = async (
    host: Host,
    user: User,
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) => {
    const response = await fetch(`${host.baseUrl}${path}`, {
      method,
      headers: {
        ...(user ? { authorization: `Bearer ${user}` } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    const type = response.headers.get('content-type') ?? ''
    const json = type.includes('json') ? await response.json() : undefined
    return { status: response.status, json, headers: response.headers }
  }

  const withHost = (test: (host: Host) => Promise<void>) => async () => {
    const host = await makeHost()
    try {
      await test(host)
    } finally {
      await host.close()
    }
  }

  const put = (
    host: Host,
    user: User,
    env: string,
    flag: object,
    extra: Record<string, string> = {},
  ) =>
    call(
      host,
      user,
      'PUT',
      `/environments/${env}/flags/${(flag as { key: string }).key}`,
      { flag, reason: 'test' },
      extra,
    )

  describe(`${name}: admin API contract`, () => {
    describe('authentication and roles', () => {
      it(
        'refuses a request that is not signed in',
        withHost(async host => {
          const r = await call(host, null, 'GET', '/environments/development/flags')
          expect(r.status).toBe(401)
          expect(r.headers.get('content-type')).toContain('application/problem+json')
          expect(r.json.code).toBe('UNAUTHENTICATED')
        }),
      )

      it(
        'gives the user and a role for each environment',
        withHost(async host => {
          const r = await call(host, 'eve', 'GET', '/me')
          expect(r.status).toBe(200)
          expect(r.json).toEqual({
            user: { id: 'eve' },
            roles: { development: 'editor', production: 'viewer', regulated: 'editor' },
          })
        }),
      )

      it(
        'lets a viewer read but not write',
        withHost(async host => {
          expect((await call(host, 'val', 'GET', '/environments/development/flags')).status).toBe(
            200,
          )
          const r = await put(host, 'val', 'development', { key: 'a' })
          expect(r.status).toBe(403)
          expect(r.json.code).toBe('FORBIDDEN')
        }),
      )

      it(
        'checks the role in the environment of the request',
        withHost(async host => {
          expect((await put(host, 'eve', 'development', { key: 'a' })).status).toBe(200)
          expect((await put(host, 'eve', 'production', { key: 'a' })).status).toBe(403)
        }),
      )
    })

    describe('meta', () => {
      it(
        'lists the environments in promotion order',
        withHost(async host => {
          const r = await call(host, 'val', 'GET', '/environments')
          expect(r.json).toEqual({ environments: CONTRACT_FIXTURE.environments })
        }),
      )

      it(
        'gives the capabilities',
        withHost(async host => {
          const r = await call(host, 'val', 'GET', '/capabilities')
          expect(r.status).toBe(200)
          expect(typeof r.json.backend).toBe('string')
          expect(r.json.capabilities).toEqual(expect.arrayContaining(['boolean', 'write']))
        }),
      )

      it(
        'gives the code references to each signed-in user',
        withHost(async host => {
          expect((await call(host, null, 'GET', '/references')).status).toBe(401)
          const r = await call(host, 'val', 'GET', '/references')
          expect(r.status).toBe(200)
          expect(r.json).toEqual(CONTRACT_FIXTURE.references)
        }),
      )

      it(
        'gives 404 for an unknown environment',
        withHost(async host => {
          const r = await call(host, 'alice', 'GET', '/environments/qa/flags')
          expect(r.status).toBe(404)
          expect(r.json.code).toBe('NOT_FOUND')
        }),
      )
    })

    describe('flags', () => {
      it(
        'creates, reads, replaces and deletes a flag',
        withHost(async host => {
          const created = await put(host, 'alice', 'development', {
            key: 'new-checkout',
            gates: { actors: ['user:1'] },
          })
          expect(created.status).toBe(200)
          expect(created.json).toEqual({ key: 'new-checkout', gates: { actors: ['user:1'] } })
          expect(created.headers.get('etag')).toBeTruthy()

          const read = await call(
            host,
            'val',
            'GET',
            '/environments/development/flags/new-checkout',
          )
          expect(read.json).toEqual(created.json)

          await put(host, 'alice', 'development', { key: 'new-checkout', gates: { boolean: true } })
          const set = await call(host, 'val', 'GET', '/environments/development/flags')
          expect(set.json.flags).toEqual({
            'new-checkout': { key: 'new-checkout', gates: { boolean: true } },
          })

          const deleted = await call(
            host,
            'alice',
            'DELETE',
            '/environments/development/flags/new-checkout?reason=done',
          )
          expect(deleted.status).toBe(204)
          expect(
            (await call(host, 'val', 'GET', '/environments/development/flags/new-checkout')).status,
          ).toBe(404)
        }),
      )

      it(
        'requires a reason for each write',
        withHost(async host => {
          const r = await call(host, 'alice', 'PUT', '/environments/development/flags/a', {
            flag: { key: 'a' },
          })
          expect(r.status).toBe(422)
          expect(r.json.code).toBe('INVALID')
          expect(
            (await call(host, 'alice', 'DELETE', '/environments/development/flags/a')).status,
          ).toBe(422)
        }),
      )

      it(
        'refuses a flag that the JSON Schema refuses',
        withHost(async host => {
          const r = await put(host, 'alice', 'development', {
            key: 'a',
            gates: { expression: { Eval: [1] } },
          })
          expect(r.status).toBe(422)
          expect(r.json.code).toBe('INVALID')
        }),
      )

      it(
        'refuses a flag that names a variation it does not have',
        withHost(async host => {
          const r = await put(host, 'alice', 'development', {
            key: 'a',
            fallthrough: { variation: 'maybe' },
          })
          expect(r.status).toBe(422)
        }),
      )

      it(
        'refuses a body key that is not the path key',
        withHost(async host => {
          const r = await call(host, 'alice', 'PUT', '/environments/development/flags/a', {
            flag: { key: 'b' },
            reason: 'x',
          })
          expect(r.status).toBe(422)
        }),
      )

      it(
        'refuses a write with an old ETag',
        withHost(async host => {
          const first = await put(host, 'alice', 'development', { key: 'a' })
          const etag = first.headers.get('etag')!
          await put(host, 'eve', 'development', { key: 'a', gates: { boolean: true } })
          const stale = await put(host, 'alice', 'development', { key: 'a' }, { 'if-match': etag })
          expect(stale.status).toBe(412)
          expect(stale.json.code).toBe('PRECONDITION_FAILED')
          const current = (
            await call(host, 'val', 'GET', '/environments/development/flags')
          ).headers.get('etag')!
          expect(
            (await put(host, 'alice', 'development', { key: 'a' }, { 'if-match': current })).status,
          ).toBe(200)
        }),
      )

      it(
        'gives 404 when it deletes a flag that does not exist',
        withHost(async host => {
          const r = await call(
            host,
            'alice',
            'DELETE',
            '/environments/development/flags/nope?reason=x',
          )
          expect(r.status).toBe(404)
        }),
      )
    })

    describe('kill switch and promotion', () => {
      it(
        'kills a flag in one environment',
        withHost(async host => {
          await put(host, 'alice', 'development', { key: 'a', gates: { boolean: true } })
          const r = await call(host, 'eve', 'POST', '/environments/development/flags/a/kill', {
            reason: 'incident',
          })
          expect(r.status).toBe(200)
          expect(r.json.enabled).toBe(false)
          const log = await call(host, 'val', 'GET', '/environments/development/audit')
          expect(log.json.entries[0].action).toBe('flag.kill')
        }),
      )

      it(
        'kills a flag in all environments',
        withHost(async host => {
          await put(host, 'alice', 'development', { key: 'a', gates: { boolean: true } })
          await put(host, 'alice', 'production', { key: 'a', gates: { boolean: true } })
          const r = await call(host, 'alice', 'POST', '/environments/development/flags/a/kill', {
            reason: 'incident',
            allEnvironments: true,
          })
          expect(r.status).toBe(200)
          const prod = await call(host, 'val', 'GET', '/environments/production/flags/a')
          expect(prod.json.enabled).toBe(false)
        }),
      )

      it(
        'promotes a flag to the next environment',
        withHost(async host => {
          await put(host, 'alice', 'development', { key: 'a', gates: { percentageOfActors: 25 } })
          const r = await call(host, 'alice', 'POST', '/environments/development/flags/a/promote', {
            to: 'production',
            reason: 'ship',
          })
          expect(r.status).toBe(200)
          expect(r.json).toEqual({ key: 'a', gates: { percentageOfActors: 25 } })
          const log = await call(host, 'val', 'GET', '/environments/production/audit')
          expect(log.json.entries[0].action).toBe('flag.promote')
        }),
      )

      it(
        'needs a write role in the target environment to promote',
        withHost(async host => {
          await put(host, 'eve', 'development', { key: 'a' })
          const r = await call(host, 'eve', 'POST', '/environments/development/flags/a/promote', {
            to: 'production',
            reason: 'ship',
          })
          expect(r.status).toBe(403)
        }),
      )
    })

    describe('prerequisites', () => {
      it(
        'refuses a prerequisite on a flag that does not exist',
        withHost(async host => {
          const r = await put(host, 'alice', 'development', {
            key: 'a',
            prerequisites: [{ flag: 'nope', variation: 'on' }],
          })
          expect(r.status).toBe(422)
        }),
      )

      it(
        'refuses a prerequisite variation that the other flag does not have',
        withHost(async host => {
          await put(host, 'alice', 'development', { key: 'base' })
          const r = await put(host, 'alice', 'development', {
            key: 'a',
            prerequisites: [{ flag: 'base', variation: 'maybe' }],
          })
          expect(r.status).toBe(422)
          expect(
            (
              await put(host, 'alice', 'development', {
                key: 'a',
                prerequisites: [{ flag: 'base', variation: 'on' }],
              })
            ).status,
          ).toBe(200)
        }),
      )
    })

    describe('approvals', () => {
      const request = async (host: Host) => {
        const r = await put(host, 'eve', 'regulated', { key: 'a', gates: { boolean: true } })
        expect(r.status).toBe(202)
        return r.json as { id: string; state: string; requestedBy: string }
      }

      it(
        'holds a change in a protected environment until an approver approves it',
        withHost(async host => {
          const approval = await request(host)
          expect(approval.state).toBe('pending')
          expect(approval.requestedBy).toBe('eve')
          expect((await call(host, 'val', 'GET', '/environments/regulated/flags/a')).status).toBe(
            404,
          )

          const list = await call(host, 'val', 'GET', '/environments/regulated/approvals')
          expect(list.json.approvals.map((a: { id: string }) => a.id)).toEqual([approval.id])

          const approved = await call(
            host,
            'amy',
            'POST',
            `/environments/regulated/approvals/${approval.id}/approve`,
            { reason: 'looks right' },
          )
          expect(approved.status).toBe(200)
          expect(approved.json.state).toBe('applied')
          expect(approved.json.decidedBy).toBe('amy')

          const flag = await call(host, 'val', 'GET', '/environments/regulated/flags/a')
          expect(flag.json).toEqual({ key: 'a', gates: { boolean: true } })
          const log = await call(host, 'val', 'GET', '/environments/regulated/audit')
          expect(log.json.entries[0]).toMatchObject({
            action: 'approval.approve',
            actor: { id: 'amy' },
          })
          expect(
            (await call(host, 'val', 'GET', '/environments/regulated/approvals')).json.approvals,
          ).toEqual([])
        }),
      )

      it(
        'does not let a user approve their own request',
        withHost(async host => {
          const approval = await request(host)
          const r = await call(
            host,
            'eve',
            'POST',
            `/environments/regulated/approvals/${approval.id}/approve`,
            { reason: 'mine' },
          )
          expect(r.status).toBe(403)
        }),
      )

      it(
        'needs the approver role',
        withHost(async host => {
          const approval = await request(host)
          const r = await call(
            host,
            'val',
            'POST',
            `/environments/regulated/approvals/${approval.id}/approve`,
            { reason: 'x' },
          )
          expect(r.status).toBe(403)
        }),
      )

      it(
        'rejects a request, and a decided request cannot change again',
        withHost(async host => {
          const approval = await request(host)
          const rejected = await call(
            host,
            'amy',
            'POST',
            `/environments/regulated/approvals/${approval.id}/reject`,
            { reason: 'not now' },
          )
          expect(rejected.json.state).toBe('rejected')
          const again = await call(
            host,
            'alice',
            'POST',
            `/environments/regulated/approvals/${approval.id}/approve`,
            { reason: 'x' },
          )
          expect(again.status).toBe(409)
          expect((await call(host, 'val', 'GET', '/environments/regulated/flags/a')).status).toBe(
            404,
          )
        }),
      )

      // Console API data PRD, FR-7 and DEC-7: the decided requests, with the decision time.
      it(
        'lists the decided requests with the decision time',
        withHost(async host => {
          const rejected = await request(host)
          await call(
            host,
            'amy',
            'POST',
            `/environments/regulated/approvals/${rejected.id}/reject`,
            {
              reason: 'not now',
            },
          )
          const r2 = await put(host, 'eve', 'regulated', { key: 'b', gates: { boolean: true } })
          const applied = r2.json as { id: string }
          await call(
            host,
            'amy',
            'POST',
            `/environments/regulated/approvals/${applied.id}/approve`,
            {
              reason: 'ok',
            },
          )
          const r3 = await put(host, 'eve', 'regulated', { key: 'c', gates: { boolean: true } })
          const waiting = r3.json as { id: string }
          const list = async (state: string) =>
            (await call(host, 'val', 'GET', `/environments/regulated/approvals?state=${state}`))
              .json.approvals as Record<string, unknown>[]
          const recent = (at: unknown) =>
            typeof at === 'string' && Math.abs(Date.parse(at) - Date.now()) < 60_000

          const pending = await list('pending')
          expect(pending.map(a => [a.id, a.decidedAt])).toEqual([[waiting.id, null]])
          expect(
            (await call(host, 'val', 'GET', '/environments/regulated/approvals')).json.approvals,
          ).toEqual(pending)

          const [no] = await list('rejected')
          expect(no).toMatchObject({
            id: rejected.id,
            state: 'rejected',
            decidedBy: 'amy',
            decisionReason: 'not now',
          })
          expect(recent(no!.decidedAt)).toBe(true)

          const [yes] = await list('applied')
          expect(yes).toMatchObject({ id: applied.id, state: 'applied', decidedBy: 'amy' })
          expect(recent(yes!.decidedAt)).toBe(true)

          // Two decisions can have the same millisecond, so the order is not checked here.
          const decided = await list('decided')
          expect(decided.map(a => a.id).sort()).toEqual([rejected.id, applied.id].sort())
        }),
      )

      it(
        'refuses an unknown approval state',
        withHost(async host => {
          for (const state of ['nope', 'approved']) {
            const r = await call(
              host,
              'val',
              'GET',
              `/environments/regulated/approvals?state=${state}`,
            )
            expect(r.status).toBe(422)
            expect(r.json.code).toBe('INVALID')
          }
        }),
      )

      it(
        'does not hold the kill switch',
        withHost(async host => {
          const approval = await request(host)
          await call(
            host,
            'amy',
            'POST',
            `/environments/regulated/approvals/${approval.id}/approve`,
            { reason: 'ok' },
          )
          const r = await call(host, 'eve', 'POST', '/environments/regulated/flags/a/kill', {
            reason: 'incident',
          })
          expect(r.status).toBe(200)
          expect(r.json.enabled).toBe(false)
        }),
      )
    })

    describe('usage', () => {
      it(
        'gives a new flag a count, and does not call it stale',
        withHost(async host => {
          await put(host, 'alice', 'development', { key: 'a', gates: { percentageOfActors: 10 } })
          const r = await call(host, 'val', 'GET', '/environments/development/usage')
          expect(r.status).toBe(200)
          expect(r.json.flags.a).toMatchObject({ stale: false, count: expect.any(Number) })
        }),
      )
    })

    describe('cron', () => {
      it(
        'applies the due schedule steps with the cron secret',
        withHost(async host => {
          await put(host, 'alice', 'development', {
            key: 'ramp',
            schedule: [{ at: '2020-01-01T00:00:00Z', set: { gates: { percentageOfActors: 50 } } }],
          })
          expect((await call(host, null, 'POST', '/cron/schedules')).status).toBe(401)
          const r = await call(host, null, 'POST', '/cron/schedules', undefined, {
            authorization: 'Bearer contract-cron',
          })
          expect(r.status).toBe(200)
          expect(r.json.applied).toEqual({ development: ['ramp'], production: [], regulated: [] })
          const flag = await call(host, 'val', 'GET', '/environments/development/flags/ramp')
          expect(flag.json).toEqual({ key: 'ramp', gates: { percentageOfActors: 50 } })
        }),
      )
    })

    describe('segments', () => {
      it(
        'saves a segment, and refuses to delete one that a flag uses',
        withHost(async host => {
          const expression = { Equal: [{ Property: 'plan' }, 'pro'] }
          const saved = await call(host, 'alice', 'PUT', '/environments/development/segments/pro', {
            expression,
            reason: 'x',
          })
          expect(saved.status).toBe(200)
          await put(host, 'alice', 'development', {
            key: 'a',
            gates: { expression: { Segment: 'pro' } },
          })
          const blocked = await call(
            host,
            'alice',
            'DELETE',
            '/environments/development/segments/pro?reason=x',
          )
          expect(blocked.status).toBe(409)
          expect(blocked.json.code).toBe('CONFLICT')
          await call(host, 'alice', 'DELETE', '/environments/development/flags/a?reason=x')
          expect(
            (await call(host, 'alice', 'DELETE', '/environments/development/segments/pro?reason=x'))
              .status,
          ).toBe(204)
        }),
      )
    })

    describe('audit', () => {
      it(
        'lists entries newest first, with filters and pages',
        withHost(async host => {
          for (const key of ['a', 'b', 'c']) await put(host, 'alice', 'development', { key })
          await put(host, 'eve', 'development', { key: 'a', gates: { boolean: true } })

          const all = await call(host, 'val', 'GET', '/environments/development/audit')
          expect(all.json.entries.map((e: { seq: number }) => e.seq)).toEqual([4, 3, 2, 1])
          expect(all.json.entries[0].actor.id).toBe('eve')
          expect(all.json.entries[0].reason).toBe('test')

          const byFlag = await call(host, 'val', 'GET', '/environments/development/audit?flag=a')
          expect(byFlag.json.entries.map((e: { seq: number }) => e.seq)).toEqual([4, 1])

          const byActor = await call(
            host,
            'val',
            'GET',
            '/environments/development/audit?actor=eve',
          )
          expect(byActor.json.entries.map((e: { seq: number }) => e.seq)).toEqual([4])

          const page = await call(host, 'val', 'GET', '/environments/development/audit?limit=3')
          expect(page.json.entries).toHaveLength(3)
          expect(page.json.next).toBe(2)
          const rest = await call(
            host,
            'val',
            'GET',
            '/environments/development/audit?limit=3&before=2',
          )
          expect(rest.json.entries.map((e: { seq: number }) => e.seq)).toEqual([1])
          expect(rest.json.next).toBeNull()
        }),
      )

      it(
        'says that the chain is valid after the writes of the API',
        withHost(async host => {
          await put(host, 'alice', 'development', { key: 'a' })
          await put(host, 'alice', 'development', { key: 'b' })
          const r = await call(host, 'val', 'GET', '/environments/development/audit/verify')
          expect(r.json).toEqual({ valid: true })
        }),
      )
    })

    describe('audit export', () => {
      it(
        'exports the log as CSV and as JSON, oldest first',
        withHost(async host => {
          await put(host, 'alice', 'development', { key: 'a' })
          await put(host, 'alice', 'development', { key: 'b' })
          const csv = await fetch(
            `${host.baseUrl}/environments/development/audit/export?format=csv`,
            {
              headers: { authorization: 'Bearer val' },
            },
          )
          expect(csv.status).toBe(200)
          expect(csv.headers.get('content-type')).toContain('text/csv')
          expect(csv.headers.get('content-disposition')).toContain('benchdog-audit-development.csv')
          const lines = (await csv.text()).split('\r\n')
          expect(lines[0]).toBe('seq,at,environment,flag,segment,action,actor,source,reason,hash')
          expect(lines.slice(1).map(l => l.split(',')[0])).toEqual(['1', '2'])

          const json = await call(
            host,
            'val',
            'GET',
            '/environments/development/audit/export?format=json',
          )
          expect(json.json.map((e: { seq: number }) => e.seq)).toEqual([1, 2])
        }),
      )

      it(
        'escapes a reason that a spreadsheet reads as a formula in the CSV, not in the JSON',
        withHost(async host => {
          const reason = '=HYPERLINK("https://evil.example","Open")'
          const path = '/environments/development'
          await call(host, 'alice', 'PUT', `${path}/flags/a`, { flag: { key: 'a' }, reason })
          const csv = await fetch(`${host.baseUrl}${path}/audit/export?format=csv`, {
            headers: { authorization: 'Bearer val' },
          })
          expect(await csv.text()).toContain(`,"'=HYPERLINK(""https://evil.example"",""Open"")",`)
          const json = await call(host, 'val', 'GET', `${path}/audit/export?format=json`)
          expect(json.json[0].reason).toBe(reason)
        }),
      )
    })

    describe('audience', () => {
      it(
        'gives the groups, the actor types and the flags that use each group',
        withHost(async host => {
          await put(host, 'alice', 'development', { key: 'b', gates: { groups: ['staff', 'old'] } })
          await put(host, 'alice', 'development', { key: 'a', gates: { groups: ['staff'] } })
          const r = await call(host, 'val', 'GET', '/audience?environment=development')
          expect(r.status).toBe(200)
          expect(r.json).toEqual({
            groups: [
              { key: 'old', registered: false, flags: ['b'] },
              { key: 'staff', description: 'The employees', registered: true, flags: ['a', 'b'] },
              { key: 'trial', description: 'Accounts in a trial', registered: false, flags: [] },
            ],
            actorTypes: [
              { type: 'user', label: 'A person', lookup: true },
              { type: 'org', lookup: true },
            ],
            actorLookup: true,
          })
          const other = await call(host, 'val', 'GET', '/audience?environment=production')
          expect(other.json.groups.map((g: { flags: string[] }) => g.flags)).toEqual([[], []])
        }),
      )

      it(
        'needs a role in the environment to read the audience',
        withHost(async host => {
          const path = '/audience?environment=development'
          expect((await call(host, null, 'GET', path)).status).toBe(401)
          expect((await call(host, 'amy', 'GET', path)).status).toBe(403)
          expect((await call(host, 'val', 'GET', '/audience?environment=qa')).status).toBe(404)
          expect((await call(host, 'val', 'GET', '/audience')).status).toBe(422)
        }),
      )

      it(
        'finds actors by text and by ids',
        withHost(async host => {
          const byText = await call(host, 'val', 'GET', '/actors?q=E&limit=2')
          expect(byText.status).toBe(200)
          expect(byText.json).toEqual({
            actors: [
              { id: 'user:alice', name: 'Alice' },
              { id: 'user:eve', name: 'Eve', note: 'eve@example.com' },
            ],
          })
          const byIds = await call(host, 'val', 'GET', '/actors?ids=org:1,user:nobody')
          expect(byIds.json).toEqual({ actors: [{ id: 'org:1', name: 'Acme' }] })
          expect((await call(host, 'val', 'GET', '/actors')).status).toBe(422)
          expect((await call(host, null, 'GET', '/actors?q=a')).status).toBe(401)
        }),
      )

      it(
        'says if a flag is on for an actor',
        withHost(async host => {
          await put(host, 'alice', 'development', { key: 'a', gates: { groups: ['staff'] } })
          const check = (actor: string) =>
            call(host, 'val', 'GET', `/flags/a/check?environment=development&actor=${actor}`)
          expect((await check('user:alice')).json).toEqual({
            enabled: true,
            reason: 'The actor is in the group "staff"',
          })
          expect((await check('user:eve')).json).toEqual({
            enabled: false,
            reason: 'No gate matches',
          })
          expect((await check('')).status).toBe(422)
          const none = '/flags/nope/check?environment=development&actor=user:eve'
          expect((await call(host, 'val', 'GET', none)).status).toBe(404)
        }),
      )
    })

    describe('client payload', () => {
      it(
        'evaluates the client flags for the signed-in user',
        withHost(async host => {
          await put(host, 'alice', 'production', {
            key: 'shown',
            gates: { actors: ['user:eve'] },
            tags: ['client'],
          })
          await put(host, 'alice', 'production', { key: 'hidden', gates: { boolean: true } })
          const r = await call(host, 'eve', 'GET', '/client?env=production')
          expect(r.status).toBe(200)
          expect(r.json.flags).toEqual({ shown: { value: true, variation: 'on' } })
          expect(r.json.environment).toBe('production')
        }),
      )
    })

    describe('stream', () => {
      it(
        'sends a change event after a write',
        withHost(async host => {
          const controller = new AbortController()
          const response = await fetch(`${host.baseUrl}/stream?env=development`, {
            headers: { authorization: 'Bearer val' },
            signal: controller.signal,
          })
          expect(response.headers.get('content-type')).toContain('text/event-stream')
          const reader = response.body!.getReader()
          const decoder = new TextDecoder()
          let text = ''
          const read = (async () => {
            while (!text.includes('event: change')) {
              const { value, done } = await reader.read()
              if (done) break
              text += decoder.decode(value)
            }
          })()
          await put(host, 'alice', 'development', { key: 'a' })
          await read
          controller.abort()
          expect(text).toContain('event: change')
          expect(text).toContain('"environment":"development"')
        }),
      )
    })
  })
}
