// The Observe config of the demo: the rules, the events file, the experiment, the code links of
// the releases, the status of an issue and the alerts.
import { MemoryObserveConfigStore } from '@benchdog-ts/core'
import type {
  AlertChannel,
  AuditInput,
  EventsFile,
  Experiment,
  ObserveConfigChange,
  ObserveRules,
} from '@benchdog-ts/core'

import { REGRESSED, RESOLVED_AGO, experimentStart } from './demo-events.ts'
import { DEPLOY_AGO, ENV } from './demo-shop.ts'
import type { Service } from './demo-shop.ts'

/** The repository of the demo shop, and the commit of each release. */
const REPOSITORY = 'https://github.com/alder/shop'
const COMMITS: Record<string, string> = {
  '1.2': '3f9a2c1d8e7b6a5c4d3e2f1a0b9c8d7e6f5a4b3c',
  '1.1': '9b1e4d7a2c5f8b0e3a6d9c2f5b8e1a4d7c0f3b6e',
  '1.0': '5d8a1c4f7b0e3d6a9c2f5e8b1d4a7c0f3e6b9d2a',
}
/** Where the code of each service is in the repository (the path maps of FR-15). */
const PATH_MAPS: Record<Service, { from: string; to: string }[]> = {
  'shop-web': [{ from: 'app/', to: 'web/src/' }],
  'shop-api': [{ from: 'app/', to: 'api/app/' }],
  'shop-worker': [{ from: 'app/', to: 'api/app/' }],
  'shop-recs': [{ from: 'recs/', to: 'recs/src/recs/' }],
  'shop-notify': [{ from: 'src/', to: 'notify/src/' }],
}

const RELEASES: [Service, string][] = [
  ['shop-web', '1.1'],
  ['shop-web', '1.2'],
  ['shop-api', '1.1'],
  ['shop-api', '1.2'],
  ['shop-worker', '1.0'],
  ['shop-recs', '1.0'],
  ['shop-notify', '1.0'],
]

const RULES: ObserveRules = {
  redact: [
    { id: 'secrets', action: 'drop', keys: ['password', 'card_number', 'cvc'] },
    { id: 'contact', action: 'mask', detect: ['email', 'phone', 'card'] },
    { id: 'order-ref', action: 'hash', pattern: 'ORD-[0-9]{6}' },
  ],
  salt: 'demo-salt-0f3c9a7e2b5d4f1a8c6e0b9d3a7f5c2e',
  unmask: ['header', 'h1', 'button', '[data-test-price]'],
  consent: { mode: 'opt-in', version: '2026-11', policyUrl: 'https://shop.example/privacy' },
}

const EVENTS: EventsFile = {
  events: {
    page_view: {
      description: 'A page opens',
      type: 'object',
      properties: { path: { type: 'string' } },
      required: ['path'],
    },
    checkout_started: {
      description: 'The user opens the checkout',
      type: 'object',
      properties: { cart_value: { type: 'number' }, items: { type: 'integer' } },
      required: ['cart_value', 'items'],
    },
    order_placed: {
      description: 'The API saves an order',
      type: 'object',
      properties: {
        order_id: { type: 'string' },
        total: { type: 'number' },
        currency: { enum: ['USD', 'EUR', 'CAD'] },
        items: { type: 'integer' },
      },
      required: ['order_id', 'total', 'currency'],
      additionalProperties: false,
    },
    payment_failed: {
      description: 'The card is declined or the payment provider fails',
      type: 'object',
      properties: { reason: { enum: ['card_declined', 'timeout', 'fraud'] } },
      required: ['reason'],
    },
    'feature_flag.evaluation': {
      description: 'An exposure of a variant flag (OBSERVE.md section 2)',
      type: 'object',
    },
    signup_completed: {
      description: 'A new account is made',
      type: 'object',
      properties: { plan: { enum: ['free', 'pro'] } },
    },
  },
}

const EXPERIMENT: Omit<Experiment, 'startedAt'> = {
  key: 'new-checkout-revenue',
  flag: 'new-checkout',
  control: 'off',
  treatments: ['on'],
  primary: {
    id: 'revenue',
    event: 'order_placed',
    aggregate: 'sum',
    property: 'total',
    windowDays: 7,
    direction: 'increase',
  },
  guardrails: [
    {
      id: 'payment-failures',
      event: 'payment_failed',
      aggregate: 'count',
      windowDays: 7,
      direction: 'decrease',
    },
  ],
  minimumEffect: 2,
  status: 'running',
}

const CHANNELS: { channel: AlertChannel; reason: string }[] = [
  {
    channel: {
      id: 'payments-slack',
      name: '#payments-alerts',
      kind: 'slack',
      target: 'https://hooks.slack.com/services/T000/B000/demo',
    },
    reason: 'Alerts for the payments team',
  },
  {
    channel: {
      id: 'pagerduty',
      name: 'PagerDuty',
      kind: 'webhook',
      target: 'https://events.pagerduty.com/benchdog/demo',
      secret: '5e1f0c3a9b7d2e4f6a8c0b1d3e5f7a9c2b4d6e8f0a1c3e5b7d9f1a3c5e7b9d0f',
    },
    reason: 'Page the on-call engineer',
  },
]

const ALERT_RULES = [
  {
    id: 'new-issues',
    name: 'New and regressed issues',
    conditions: [{ kind: 'issue.new' }, { kind: 'issue.regressed' }],
    windowMinutes: 15,
    channels: ['payments-slack'],
    enabled: true,
  },
  {
    id: 'checkout-latency',
    name: 'Slow checkout',
    conditions: [{ kind: 'latency', span: 'OrdersController#create', thresholdMs: 1500 }],
    windowMinutes: 30,
    channels: ['payments-slack', 'pagerduty'],
    enabled: true,
  },
  {
    id: 'web-vitals',
    name: 'Slow pages',
    conditions: [
      { kind: 'vital', name: 'LCP', threshold: 2500 },
      { kind: 'errors', threshold: 50 },
      { kind: 'guardrail' },
    ],
    windowMinutes: 60,
    channels: ['pagerduty'],
    enabled: false,
  },
] as const

type Write = (change: ObserveConfigChange, reason: string) => Promise<unknown>

/** Builds the Observe config store of the demo. */
export async function seedObserveConfig(now: number): Promise<MemoryObserveConfigStore> {
  const config = new MemoryObserveConfigStore()
  const audit = (reason: string): AuditInput => ({
    actor: { id: 'demo', name: 'Demo' },
    source: 'code',
    reason,
  })
  const write: Write = (change, reason) => config.write(ENV, change, audit(reason))

  await write({ kind: 'rules', rules: RULES }, 'Mask contact data, drop secrets')
  await writeReleases(write, now)
  await write({ kind: 'events', events: EVENTS }, 'The first events file')
  const startedAt = new Date(experimentStart(now)).toISOString()
  await write(
    { kind: 'experiment', experiment: { ...EXPERIMENT, startedAt } },
    'Test the new checkout',
  )
  await write({ kind: 'issue', issue: resolvedIssue(now) }, 'Fixed the currency of the cart total')
  await writeAlerts(write)
  return config
}

/** The code links of each service and release (FR-11): the repository, the commit, the paths. */
async function writeReleases(write: Write, now: number): Promise<void> {
  for (const [service, release] of RELEASES) {
    await write(
      {
        kind: 'release',
        release: {
          release,
          service,
          repositoryUrl: REPOSITORY,
          commit: COMMITS[release]!,
          pathMaps: PATH_MAPS[service],
          updatedAt: new Date(now - DEPLOY_AGO).toISOString(),
        },
      },
      `Code links of ${service} ${release}`,
    )
  }
}

const resolvedIssue = (now: number) => ({
  fingerprint: REGRESSED.fingerprint,
  state: 'resolved' as const,
  at: new Date(now - RESOLVED_AGO).toISOString(),
  release: '1.2',
})

async function writeAlerts(write: Write): Promise<void> {
  for (const { channel, reason } of CHANNELS) await write({ kind: 'alertChannel', channel }, reason)
  for (const rule of ALERT_RULES) {
    await write(
      {
        kind: 'alertRule',
        rule: { ...rule, conditions: [...rule.conditions], channels: [...rule.channels] },
      },
      `Add the rule ${rule.name}`,
    )
  }
}
