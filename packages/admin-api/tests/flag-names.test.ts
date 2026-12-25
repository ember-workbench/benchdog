import { observeContractOptions } from '@benchdog-ts/api-tests/fixture'
import { MemoryMetricStore, MemoryStore } from '@benchdog-ts/core'
import type { Experiment, Guard, MemoryObserveConfigStore, ObserveStore } from '@benchdog-ts/core'
import { describe, expect, it } from 'vitest'

import { createAdminApi } from '../src/index.js'
import { readExperiment } from '../src/observe-input.js'

// Each object has these names from Object.prototype. They are not flags of the set.
const NAMES = ['constructor', 'toString', 'valueOf', '__proto__']
const CRON = 'cron-secret'
const seed = { actor: { id: 'seed' }, source: 'api' as const, reason: 'seed' }

/** The options of the contract tests, with the stores of Observe. */
const observeOptions = () =>
  observeContractOptions(true) as ReturnType<typeof observeContractOptions> & {
    observe: ObserveStore
    observeConfig: MemoryObserveConfigStore
  }

const setup = () => {
  const store = new MemoryStore()
  const metrics = new MemoryMetricStore()
  const handle = createAdminApi({
    store,
    metrics,
    environments: [{ name: 'production' }, { name: 'development' }],
    authenticate: () => ({ id: 'alice' }),
    roleFor: () => 'admin',
    cronSecret: CRON,
  })
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await handle(
      new Request(`http://x${path}`, {
        method,
        headers: { authorization: `Bearer ${CRON}`, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    )
    const text = await r.text()
    return { status: r.status, body: text ? (JSON.parse(text) as unknown) : null }
  }
  return { store, metrics, call }
}

const guardOf = (flag: string): Guard => ({
  id: 'errors',
  flag,
  metric: 'client.errors',
  control: 'off',
  maxIncrease: 0.2,
  minCount: 100,
  windowMinutes: 60,
  action: 'halt',
})

/** Each request that names a flag: its method, its path and its body. */
const REQUESTS: Record<string, (flag: string) => [string, string, unknown?]> = {
  read: flag => ['GET', `/environments/production/flags/${flag}`],
  delete: flag => ['DELETE', `/environments/production/flags/${flag}?reason=r`],
  kill: flag => ['POST', `/environments/production/flags/${flag}/kill`, { reason: 'r' }],
  'kill in each environment': flag => [
    'POST',
    `/environments/production/flags/${flag}/kill`,
    { reason: 'r', allEnvironments: true },
  ],
  promote: flag => [
    'POST',
    `/environments/production/flags/${flag}/promote`,
    { reason: 'r', to: 'development' },
  ],
  check: flag => ['GET', `/flags/${flag}/check?environment=production&actor=user:1`],
  'write a prerequisite': flag => [
    'PUT',
    '/environments/production/flags/a',
    { reason: 'r', flag: { key: 'a', prerequisites: [{ flag, variation: 'on' }] } },
  ],
  'record a sample': flag => [
    'POST',
    '/metrics',
    {
      environment: 'production',
      samples: [{ flag, variation: 'on', metric: 'errors', count: 1, sum: 1 }],
    },
  ],
  'write a guard': flag => ['PUT', '/environments/production/guards/errors', guardOf(flag)],
}

describe.each(NAMES)('a flag with the name %s that is not there', name => {
  it.each(Object.entries(REQUESTS))(
    'gives the answer of each other missing flag: %s',
    async (_, request) => {
      const { store, metrics, call } = setup()
      // The schema of a flag refuses a key in upper case. So the other key has the same form.
      const other = name === 'constructor' ? 'missing' : 'misSing'
      const missing = await call(...request(other))
      expect([404, 422]).toContain(missing.status)
      const answer = await call(...request(name))
      expect(JSON.stringify(answer).replaceAll(name, other)).toBe(JSON.stringify(missing))
      for (const env of ['production', 'development']) {
        expect(await store.auditLog(env)).toEqual([])
        expect(Object.keys((await store.load(env)).flags)).toEqual([])
      }
      expect(await metrics.guards('production')).toEqual([])
    },
  )

  it('is not killed in an environment that does not have it', async () => {
    const { store, call } = setup()
    // An own key, as JSON.parse of a stored flag set gives it.
    const flags = JSON.parse(`{"${name}": {"key": "${name}"}}`) as Record<string, { key: string }>
    const load = store.load.bind(store)
    store.load = async env => (env === 'production' ? { flags } : load(env))
    const path = `/environments/production/flags/${name}`
    expect(await call('GET', path)).toEqual({ status: 200, body: { key: name } })
    await call('POST', `${path}/kill`, { reason: 'r', allEnvironments: true })
    expect(await store.auditLog('development')).toEqual([])
  })

  it('is not halted by a guard', async () => {
    const { store, metrics, call } = setup()
    await metrics.putGuard('production', guardOf(name))
    const at = new Date().toISOString()
    const sample = { flag: name, metric: 'client.errors', count: 200, at }
    await metrics.record('production', [
      { ...sample, variation: 'on', sum: 100 },
      { ...sample, variation: 'off', sum: 1 },
    ])
    const to = new Date(Date.now() + 60_000).toISOString()
    const r = await call('POST', `/cron/rollouts?to=${to}`)
    expect(r).toMatchObject({ status: 200, body: { halted: [] } })
    expect(await store.auditLog('production')).toEqual([])
  })

  it('is not the flag of a new experiment', () => {
    const experiment = { key: 'a', flag: name, control: 'off', treatments: ['on'] }
    expect(() => readExperiment(experiment, 'a', { flags: {} })).toThrow(
      `The flag "${name}" does not exist`,
    )
  })

  it('is not changed by the check of an experiment', async () => {
    const options = observeOptions()
    const experiment: Experiment = {
      key: 'checkout-test',
      flag: name,
      control: 'control',
      treatments: ['blue'],
      primary: {
        id: 'revenue',
        event: 'purchase',
        windowDays: 1,
        aggregate: 'count',
        direction: 'increase',
      },
      guardrails: [
        {
          id: 'errors',
          event: 'error.shown',
          windowDays: 1,
          aggregate: 'count',
          direction: 'decrease',
        },
      ],
      minimumEffect: 1,
      status: 'running',
      startedAt: '2026-12-05T00:00:00.000Z',
    }
    // The exposures of the fixture are of the flag `checkout`.
    const { observe } = options
    const units = observe.experimentUnits.bind(observe)
    observe.experimentUnits = (env, query) => units(env, { ...query, flag: 'checkout' })
    await options.observeConfig.write('production', { kind: 'experiment', experiment }, seed)
    const before = await options.store.auditLog('production')
    const r = await createAdminApi(options)(
      new Request('http://x/observe/experiments/check?to=2026-12-06T00:00:00Z', {
        method: 'POST',
        headers: { authorization: 'Bearer contract-cron' },
      }),
    )
    expect(await r.json()).toMatchObject({ stopped: [{ metric: 'errors', approval: false }] })
    expect(await options.store.auditLog('production')).toEqual(before)
  })
})

describe('GET /observe/exposures', () => {
  it.each(NAMES)('counts the exposures of a flag with the name %s', async name => {
    const options = observeOptions()
    options.observe.exposureCounts = async () => [
      { flag: name, bucket: 1, count: 2 },
      { flag: name, bucket: 2, count: 3 },
    ]
    const r = await createAdminApi(options)(
      new Request(
        'http://x/observe/exposures?environment=production&from=2026-12-05T00:00:00Z&to=2026-12-06T00:00:00Z',
        { headers: { authorization: 'Bearer alice' } },
      ),
    )
    expect(r.status).toBe(200)
    const hours = '[{"bucket":1,"count":2},{"bucket":2,"count":3}]'
    expect(await r.text()).toBe(`{"any":true,"flags":{"${name}":{"total":5,"hours":${hours}}}}`)
    expect('total' in {}).toBe(false)
  })
})
