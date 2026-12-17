import { contractOptions, observeContractOptions } from '@benchdog-ts/api-tests/fixture'
import type { Experiment, MemoryObserveConfigStore, Metric } from '@benchdog-ts/core'
import { describe, expect, it } from 'vitest'

import { createAdminApi } from '../src/index.js'

// The cron routes that the contract suites reach only for the plain case: the experiment check
// in a protected environment, the alert check with a channel that fails, and the end of an alert.
const CRON = 'contract-cron'
const seed = { actor: { id: 'seed' }, source: 'api' as const, reason: 'seed' }

const FLAG = {
  key: 'checkout',
  type: 'string' as const,
  enabled: true,
  offVariation: 'control',
  onVariation: 'control',
  variations: [
    { key: 'control', value: 'control' },
    { key: 'blue', value: 'blue' },
  ],
  fallthrough: {
    rollout: [
      { variation: 'control', weight: 50 },
      { variation: 'blue', weight: 50 },
    ],
  },
}
const metric = (id: string, event: string, extra: Partial<Metric>): Metric => ({
  id,
  event,
  windowDays: 1,
  aggregate: 'count',
  direction: 'increase',
  ...extra,
})
const EXPERIMENT: Experiment = {
  key: 'checkout-test',
  flag: 'checkout',
  control: 'control',
  treatments: ['blue'],
  primary: metric('revenue', 'purchase', {
    aggregate: 'sum',
    property: 'total',
    direction: 'increase',
  }),
  guardrails: [metric('errors', 'error.shown', { aggregate: 'count', direction: 'decrease' })],
  minimumEffect: 1,
  status: 'running',
  startedAt: '2026-12-05T00:00:00.000Z',
}

const setup = (extra: Record<string, unknown> = {}) => {
  const options = { ...observeContractOptions(true), ...extra } as ReturnType<
    typeof observeContractOptions
  > & { observeConfig: MemoryObserveConfigStore }
  const handle = createAdminApi(options)
  const call = async (method: string, path: string, user?: string, body?: unknown) => {
    const r = await handle(
      new Request(`http://x${path}`, {
        method,
        headers: {
          authorization: `Bearer ${user ?? CRON}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    )
    const text = await r.text()
    return { status: r.status, body: (text ? JSON.parse(text) : null) as Record<string, never> }
  }
  return { options, call }
}

describe('POST /observe/experiments/check in a protected environment', () => {
  it('keeps the fallthrough change as an approval request and stops the experiment', async () => {
    const environments = observeContractOptions(true).environments.map(e =>
      e.name === 'production' ? { ...e, protected: true } : e,
    )
    const { options, call } = setup({ environments })
    const base = options
    await options.store.write('production', { kind: 'putFlag', flag: FLAG }, seed)
    await base.observeConfig.write(
      'production',
      { kind: 'experiment', experiment: EXPERIMENT },
      seed,
    )
    const check = await call('POST', '/observe/experiments/check?to=2026-12-06T00:00:00Z')
    expect(check.status).toBe(200)
    expect(check.body).toEqual({
      stopped: [
        {
          environment: 'production',
          experiment: 'checkout-test',
          metric: 'errors',
          approval: true,
        },
      ],
    })
    const pending = await call('GET', '/environments/production/approvals?state=pending', 'alice')
    const [approval] = (pending.body as unknown as { approvals: Record<string, unknown>[] })
      .approvals
    expect(approval).toMatchObject({
      environment: 'production',
      state: 'pending',
      requestedBy: 'benchdog:experiments',
      reason: 'The guardrail "errors" of the experiment "checkout-test" is harmful',
      decidedBy: null,
      change: { kind: 'putFlag', flag: { key: 'checkout', fallthrough: { variation: 'control' } } },
    })
    const stored = await options.store.load('production')
    expect(stored.flags.checkout!.fallthrough).toEqual(FLAG.fallthrough)
    const config = await base.observeConfig.load('production')
    expect(config.experiments[0]).toMatchObject({
      status: 'stopped',
      stoppedReason: 'The guardrail "errors" is harmful for "blue"',
    })
  })

  it('stops an experiment whose flag is gone, with no change to the flag', async () => {
    const { options, call } = setup()
    await options.observeConfig.write(
      'production',
      { kind: 'experiment', experiment: EXPERIMENT },
      seed,
    )
    const check = await call('POST', '/observe/experiments/check?to=2026-12-06T00:00:00Z')
    expect(check.body).toEqual({
      stopped: [
        {
          environment: 'production',
          experiment: 'checkout-test',
          metric: 'errors',
          approval: false,
        },
      ],
    })
  })

  it('skips an experiment that is not running, and needs the cron secret and a valid time', async () => {
    const { options, call } = setup()
    await options.observeConfig.write(
      'production',
      { kind: 'experiment', experiment: { ...EXPERIMENT, status: 'draft' } },
      seed,
    )
    const check = await call('POST', '/observe/experiments/check?to=2026-12-06T00:00:00Z')
    expect(check.body).toEqual({ stopped: [] })
    expect((await call('POST', '/observe/experiments/check', 'wrong')).status).toBe(401)
    const bare = createAdminApi(contractOptions())
    const r = await bare(
      new Request('http://x/observe/experiments/check', {
        method: 'POST',
        headers: { authorization: `Bearer ${CRON}` },
      }),
    )
    expect(r.status).toBe(404)
  })
})

describe('POST /observe/alerts/check', () => {
  const rule = {
    name: 'Errors',
    conditions: [{ kind: 'errors', threshold: 1 }],
    windowMinutes: 1440,
    channels: ['ops'],
    enabled: true,
  }
  const prepare = async (fetchImpl: (url: string) => Promise<Response>) => {
    const { call } = setup({ alertFetch: fetchImpl })
    const env = 'production'
    await call('PUT', '/observe/alerts/channels/ops', 'alice', {
      environment: env,
      channel: { name: 'Ops', kind: 'webhook', target: 'https://hook.example/private/path' },
      reason: 'x',
    })
    await call('PUT', '/observe/alerts/rules/errors', 'alice', {
      environment: env,
      rule,
      reason: 'x',
    })
    return call
  }

  it('lists a channel that fails, with a masked target', async () => {
    const call = await prepare(async () => new Response('no', { status: 500 }))
    const r = await call('POST', '/observe/alerts/check?to=2026-12-02T12:00:00Z')
    expect(r.status).toBe(200)
    const [fired] = (r.body as unknown as { fired: Record<string, unknown>[] }).fired
    expect(fired).toMatchObject({ environment: 'production', rule: 'errors', signals: ['errors'] })
    const failed = fired!.failed as string[]
    expect(failed).toHaveLength(1)
    expect(failed[0]).toMatch(/^ops: .* answered 500$/)
    expect(failed[0]).not.toContain('private/path')
  })

  it('writes an entry when an alert stops, and does not list it', async () => {
    const call = await prepare(async () => new Response('ok'))
    await call('POST', '/observe/alerts/check?to=2026-12-02T12:00:00Z')
    const later = await call('POST', '/observe/alerts/check?to=2026-12-20T12:00:00Z')
    expect(later.body).toEqual({ fired: [] })
    const audit = await call('GET', '/observe/config/audit?environment=production', 'val')
    const entries = (audit.body as unknown as { entries: { action: string; reason: string }[] })
      .entries
    expect(entries.slice(-2).map(e => e.reason)).toEqual([
      'The alert "Errors" fired: errors',
      'The alert "Errors" stopped firing',
    ])
    const again = await call('POST', '/observe/alerts/check?to=2026-12-20T13:00:00Z')
    expect(again.body).toEqual({ fired: [] })
    const after = await call('GET', '/observe/config/audit?environment=production', 'val')
    expect((after.body as unknown as { entries: unknown[] }).entries).toHaveLength(entries.length)
  })

  it('skips a rule that is off, and refuses a bad time', async () => {
    const { call } = setup()
    await call('PUT', '/observe/alerts/channels/ops', 'alice', {
      environment: 'production',
      channel: { name: 'Ops', kind: 'webhook', target: 'https://hook.example/p' },
      reason: 'x',
    })
    await call('PUT', '/observe/alerts/rules/errors', 'alice', {
      environment: 'production',
      rule: { ...rule, enabled: false },
      reason: 'x',
    })
    expect((await call('POST', '/observe/alerts/check?to=2026-12-02T12:00:00Z')).body).toEqual({
      fired: [],
    })
    const bad = await call('POST', '/observe/alerts/check?to=nope')
    expect(bad.status).toBe(422)
    expect((await call('POST', '/observe/alerts/check', 'wrong')).status).toBe(401)
  })
})
