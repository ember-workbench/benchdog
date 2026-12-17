/**
 * More calls for the golden test: the plan rules, the compare rules, the phase behaviour and the
 * backfill rules, over grids of inputs. Each call gives one value for the digest.
 */
import { nextBatch } from '../../src/backfill.js'
import { behaviour } from '../../src/behaviour.js'
import { compareValues } from '../../src/compare.js'
import { backfillConfig, validatePlan, verifyPolicy } from '../../src/plan.js'
import type { BackfillConfig, Plan, StoreName } from '../../src/types.js'
import { PHASES } from '../../src/types.js'

type Call = [string, () => unknown]

export const MISC_CASES: Call[] = []

// compareValues
const VALUES: unknown[] = [
  null,
  undefined,
  0,
  1,
  1.004,
  1.006,
  -1,
  '',
  ' ',
  ' a ',
  'A',
  'a',
  '1',
  ' 1 ',
  '1.50',
  '1.5',
  '-2',
  'x1',
  '2026-01-02T03:04:05Z',
  '2026-01-02 03:04:05.1',
  '2026-01-02T03:04:05.123456789+00:00',
  '2026-01-02T03:04:05.123Z',
  true,
  false,
  [],
  [1],
  [1, 2],
  ['a', ' a '],
  [[1], [2]],
  {},
  { a: 1 },
  { a: 1, b: 2 },
  { b: 2, a: 1 },
  { a: ' 1 ' },
  { a: { b: null } },
  { a: undefined },
]
const RULES = [
  {},
  { trim: true },
  { emptyIsNull: true },
  { trim: true, emptyIsNull: true },
  { caseInsensitive: true },
  { numericStrings: true },
  { numericStrings: true, numericScale: 2 },
  { numericScale: 0 },
  { numericScale: 2 },
  { timestampPrecision: 's' as const },
  { timestampPrecision: 'ms' as const },
  { timestampPrecision: 'us' as const },
  { trim: true, caseInsensitive: true, numericStrings: true, timestampPrecision: 'ms' as const },
]
RULES.forEach((rules, r) => {
  MISC_CASES.push([
    `compare:${r}`,
    () => VALUES.map(a => VALUES.map(b => compareValues(a, b, rules))),
  ])
})
MISC_CASES.push(['compare:default', () => VALUES.map(a => VALUES.map(b => compareValues(a, b)))])

// behaviour
const VARIANTS = [null, 'old', 'shadow', 'new', 'other']
MISC_CASES.push([
  'behaviour',
  () =>
    [...PHASES, 'rolled_back', 'bogus'].map(phase =>
      ['active', 'paused', 'failed'].map(status =>
        VARIANTS.map(variant => behaviour(phase as never, status as never, variant)),
      ),
    ),
])

// nextBatch
const CONFIG: BackfillConfig = {
  batch: 1000,
  minBatch: 100,
  maxBatch: 10000,
  targetBatchMs: 1000,
  sleepMs: 100,
  backoffMs: 5000,
  throttle: ['replication_lag', 'lock_waits', 'load', 'observe_guard', 'api_allocation', 'fixed'],
  limits: { replicationLagMs: 5000, lockWaits: 0, load: 0.8, apiRemaining: 0.2 },
}
const THROTTLES = [
  CONFIG.throttle,
  ['fixed' as const],
  [],
  ['observe_guard' as const],
  ['replication_lag' as const, 'load' as const],
  ['lock_waits' as const, 'api_allocation' as const],
]
const SIGNALS = [
  {},
  { observeGuard: 'harm' as const },
  { observeGuard: 'ok' as const },
  { observeGuard: null },
  { replicationLagMs: 5001 },
  { replicationLagMs: 5000 },
  { replicationLagMs: null },
  { lockWaits: 1 },
  { lockWaits: 0 },
  { load: 0.9 },
  { load: 0.8 },
  { apiRemaining: 0.1 },
  { apiRemaining: 0.2 },
  { lastBatchMs: 2000 },
  { lastBatchMs: 1000 },
  { lastBatchMs: 600 },
  { lastBatchMs: 500 },
  { lastBatchMs: 10 },
  { lastBatchMs: null },
  { replicationLagMs: 9999, load: 0.99, lockWaits: 3, apiRemaining: 0, lastBatchMs: 1 },
]
const SIZES = [1, 150, 1000, 9000, 20000]
THROTTLES.forEach((throttle, t) => {
  MISC_CASES.push([
    `batch:${t}`,
    () =>
      SIGNALS.map(signals =>
        SIZES.map(batchSize => nextBatch({ batchSize }, { ...CONFIG, throttle }, signals)),
      ),
  ])
})

// plans
const base = (): Plan => ({
  id: 'p',
  spec: 1,
  shape: 'same_table',
  adapter: { migrator: 'sql', store: 'postgres' },
  source: { table: 'users', columns: ['name'], key: 'id' },
  target: { table: 'users', columns: [{ name: 'full', type: 'text' }] },
  transform: {
    forward: { columns: { full: 'name' } },
    reverse: { columns: { name: 'full' } },
  },
  flag: 'f',
  owner: 'o',
})

const variants: [string, (plan: Plan) => void][] = [
  ['base', () => undefined],
  ['move', p => Object.assign(p, { shape: 'move_field' })],
  ['move-table', p => Object.assign(p, { shape: 'move_field' }) && (p.target.table = 'profiles')],
  [
    'move-join',
    p => {
      p.shape = 'move_field'
      p.target.table = 'profiles'
      p.target.joinKey = 'user_id'
    },
  ],
  ['rewrite', p => Object.assign(p, { shape: 'table_rewrite' })],
  [
    'rewrite-table',
    p => {
      p.shape = 'table_rewrite'
      p.target.table = 'users2'
    },
  ],
  ['same-diff-table', p => (p.target.table = 'other')],
  [
    'cross',
    p => {
      p.shape = 'cross_store'
      p.source.store = 'redis'
      p.target.store = 'postgres'
    },
  ],
  ['cross-same', p => (p.shape = 'cross_store')],
  ['stores-differ', p => (p.target.store = 'mysql')],
  ['collision', p => (p.target.columns = [{ name: 'name', type: 'text' }])],
  [
    'duplicate',
    p => {
      p.target.columns = [
        { name: 'full', type: 'text' },
        { name: 'full', type: 'text' },
      ]
    },
  ],
  ['forward-hook', p => (p.transform.forward = { hook: 'f' })],
  ['reverse-hook', p => (p.transform.reverse = { hook: 'r' })],
  [
    'both-hooks',
    p => {
      p.transform.forward = { hook: 'f' }
      p.transform.reverse = { hook: 'r' }
    },
  ],
  ['forward-extra', p => (p.transform.forward = { columns: { full: 'name', more: 'name' } })],
  ['forward-missing', p => (p.transform.forward = { columns: {} })],
  ['reverse-extra', p => (p.transform.reverse = { columns: { name: 'full', x: 'full' } })],
  ['reverse-missing', p => (p.transform.reverse = { columns: {} })],
  ['trigger', p => (p.sync = { mode: 'trigger' })],
  ['trigger-net', p => (p.sync = { triggerNet: true })],
  ['app', p => (p.sync = { mode: 'app' })],
  [
    'trigger-hook',
    p => {
      p.sync = { mode: 'trigger' }
      p.transform.forward = { hook: 'f' }
    },
  ],
  [
    'trigger-redis',
    p => {
      p.sync = { mode: 'trigger' }
      p.adapter.store = 'redis'
    },
  ],
  [
    'trigger-cross',
    p => {
      p.sync = { mode: 'trigger' }
      p.shape = 'cross_store'
      p.source.store = 'redis'
    },
  ],
  ['ramp-ok', p => (p.verify = { shadowReads: { ramp: [1, 10, 100] } })],
  ['ramp-single', p => (p.verify = { shadowReads: { ramp: [100] } })],
  ['ramp-desc', p => (p.verify = { shadowReads: { ramp: [10, 5, 100] } })],
  ['ramp-equal', p => (p.verify = { shadowReads: { ramp: [10, 10, 100] } })],
  ['ramp-no-100', p => (p.verify = { shadowReads: { ramp: [1, 10] } })],
  ['ramp-empty', p => (p.verify = { shadowReads: { ramp: [] } })],
  ['ramp-none', p => (p.verify = { shadowReads: {} })],
  ['batch-min', p => (p.backfill = { minBatch: 5000 })],
  ['batch-max', p => (p.backfill = { batch: 50000 })],
  ['batch-small', p => (p.backfill = { batch: 10 })],
  ['batch-ok', p => (p.backfill = { batch: 500, minBatch: 10, maxBatch: 600 })],
  ['throttle-ok', p => (p.backfill = { throttle: ['load', 'fixed'] })],
  ['throttle-api', p => (p.backfill = { throttle: ['api_allocation'] })],
  [
    'throttle-sqlite',
    p => {
      p.adapter.store = 'sqlite'
      p.backfill = { throttle: ['load'] }
    },
  ],
  [
    'throttle-redis',
    p => {
      p.shape = 'cross_store'
      p.source.store = 'redis'
      p.backfill = { throttle: ['replication_lag', 'fixed'] }
    },
  ],
  [
    'full',
    p => {
      p.verify = {
        fullDiff: true,
        invariants: ['a'],
        shadowReads: { ramp: [1, 100], minSamples: 5 },
        mismatchBudget: { offline: 2, shadowRate: 0.5 },
        soakHours: 3,
      }
      p.backfill = {
        batch: 10,
        minBatch: 1,
        maxBatch: 20,
        targetBatchMs: 5,
        sleepMs: 1,
        backoffMs: 2,
        throttle: ['fixed'],
        limits: { replicationLagMs: 1, lockWaits: 2, load: 0.1, apiRemaining: 0.9 },
      }
    },
  ],
  ['limits-partial', p => (p.backfill = { limits: { load: 0.3 } })],
  ['verify-empty', p => (p.verify = {})],
  ['verify-diff', p => (p.verify = { fullDiff: false })],
  ['verify-budget', p => (p.verify = { mismatchBudget: {} })],
]

const STORES: StoreName[] = ['postgres', 'mysql', 'sqlite', 'redis', 'salesforce']

variants.forEach(([name, change]) => {
  STORES.forEach(store => {
    const make = (): Plan => {
      const plan = base()
      plan.adapter.store = store
      change(plan)
      return plan
    }
    MISC_CASES.push([`plan:${name}:${store}`, () => validatePlan(make())])
    MISC_CASES.push([
      `config:${name}:${store}`,
      () => [backfillConfig(make()), verifyPolicy(make())],
    ])
  })
})
