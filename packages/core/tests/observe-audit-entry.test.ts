import '@harnessed-ts/should/register'

import { ComponentHarness, Harness, testId } from '@harnessed-ts/core'
import type { EnvConfig, Selector } from '@harnessed-ts/core'
import { describe, it } from 'vitest'

import { observeAuditEntry } from '../src/index.js'
import type {
  AlertChannel,
  AlertRule,
  Experiment,
  ObserveConfig,
  ObserveConfigChange,
  ReleaseCodeRecord,
} from '../src/index.js'

const metric = {
  id: 'm',
  event: 'buy',
  aggregate: 'count' as const,
  windowDays: 7,
  direction: 'increase' as const,
}
const experiment = (status: Experiment['status']): Experiment => ({
  key: 'x1',
  flag: 'f',
  control: 'off',
  treatments: ['on'],
  primary: metric,
  guardrails: [],
  minimumEffect: 0.1,
  status,
})
const rule = (name: string): AlertRule => ({
  id: 'r1',
  name,
  conditions: [{ kind: 'issue.new' }],
  windowMinutes: 5,
  channels: ['c1'],
  enabled: true,
})
const channel = (name: string): AlertChannel => ({
  id: 'c1',
  name,
  kind: 'webhook',
  target: 'https://hooks.example.com/path',
  secret: 'secret-value',
})
const release = (updatedAt: string): ReleaseCodeRecord => ({
  release: '1.0',
  service: 'web',
  pathMaps: [],
  updatedAt,
})

const CONFIG: ObserveConfig = {
  rules: { redact: [{ id: 'k', keys: ['password'], action: 'drop' }] },
  events: { events: { old: {} } },
  experiments: [experiment('draft')],
  issues: [{ fingerprint: 'fp1', state: 'open', at: '2026-01-01T00:00:00.000Z' }],
  alerts: { rules: [rule('old')], channels: [channel('old')], active: { r1: ['errors'] } },
  releases: [release('2026-01-01T00:00:00.000Z')],
}

const EMPTY: ObserveConfig = {
  rules: {},
  events: null,
  experiments: [],
  issues: [],
  alerts: { rules: [], channels: [], active: {} },
  releases: [],
}

/** The audit entry of a change, as a harness. */
class AuditEntryHarness extends ComponentHarness {
  static create(): AuditEntryHarness {
    return new AuditEntryHarness({ driver: 'none' })
  }

  /** `<action> <before JSON> -> <after JSON>` of a change. */
  async line(config: ObserveConfig, change: ObserveConfigChange): Promise<string> {
    const e = observeAuditEntry(
      'production',
      config,
      change,
      { actor: { id: 'a' }, source: 'api' },
      3,
      0,
    )
    return `${e.action} ${JSON.stringify(e.before)} -> ${JSON.stringify(e.after)}`
  }

  async fields(): Promise<string> {
    const e = observeAuditEntry(
      'production',
      CONFIG,
      { kind: 'subjectDeleted', subject: 's' },
      { actor: { id: 'a', name: 'A' }, source: 'api', reason: 'why' },
      7,
      86_400_000,
    )
    return JSON.stringify(e)
  }

  async withoutReason(): Promise<boolean> {
    const e = observeAuditEntry(
      'production',
      CONFIG,
      { kind: 'subjectExported', subject: 's' },
      { actor: { id: 'a' }, source: 'api' },
      1,
      0,
    )
    return 'reason' in e
  }
}
Harness({ host: testId('benchdog-audit-entry') as Selector })(
  AuditEntryHarness as abstract new (env: EnvConfig, parentScope?: readonly Selector[]) => unknown,
  undefined as never,
)

const j = (value: unknown) => JSON.stringify(value)

describe('observeAuditEntry', () => {
  it('gives the fields of the entry', async () => {
    await AuditEntryHarness.create()
      .fields()
      .should.equal(
        j({
          seq: 7,
          at: '1970-01-02T00:00:00.000Z',
          environment: 'production',
          action: 'observe.subject.delete',
          actor: { id: 'a', name: 'A' },
          source: 'api',
          reason: 'why',
          before: null,
          after: { subject: 's' },
        }),
      )
    await AuditEntryHarness.create().withoutReason().should.equal(false)
  })

  it('records rules and events', async () => {
    const h = AuditEntryHarness.create()
    const rules = { redact: [] }
    await h
      .line(CONFIG, { kind: 'rules', rules })
      .should.equal(`observe.rules ${j(CONFIG.rules)} -> ${j(rules)}`)
    const events = { events: { new: {} } }
    await h
      .line(CONFIG, { kind: 'events', events })
      .should.equal(`observe.events ${j(CONFIG.events)} -> ${j(events)}`)
    await h
      .line(EMPTY, { kind: 'events', events })
      .should.equal(`observe.events null -> ${j(events)}`)
  })

  it('records an experiment, new or replaced', async () => {
    const h = AuditEntryHarness.create()
    const next = experiment('running')
    await h
      .line(CONFIG, { kind: 'experiment', experiment: next })
      .should.equal(`observe.experiment ${j(experiment('draft'))} -> ${j(next)}`)
    await h
      .line(EMPTY, { kind: 'experiment', experiment: next })
      .should.equal(`observe.experiment null -> ${j(next)}`)
  })

  it('records an issue, new or replaced', async () => {
    const h = AuditEntryHarness.create()
    const next = { fingerprint: 'fp1', state: 'ignored' as const, at: '2026-02-01T00:00:00.000Z' }
    await h
      .line(CONFIG, { kind: 'issue', issue: next })
      .should.equal(`observe.issue ${j(CONFIG.issues[0])} -> ${j(next)}`)
    await h
      .line(EMPTY, { kind: 'issue', issue: next })
      .should.equal(`observe.issue null -> ${j(next)}`)
  })

  it('records a source map upload', async () => {
    await AuditEntryHarness.create()
      .line(CONFIG, { kind: 'sourceMap', release: '1.0', file: 'a.js.map' })
      .should.equal(`observe.sourcemap null -> ${j({ release: '1.0', file: 'a.js.map' })}`)
  })

  it('records an alert rule, new or replaced', async () => {
    const h = AuditEntryHarness.create()
    await h
      .line(CONFIG, { kind: 'alertRule', rule: rule('new') })
      .should.equal(`observe.alert.rule ${j(rule('old'))} -> ${j(rule('new'))}`)
    await h
      .line(EMPTY, { kind: 'alertRule', rule: rule('new') })
      .should.equal(`observe.alert.rule null -> ${j(rule('new'))}`)
  })

  it('records an alert channel with no secret and a masked target', async () => {
    const h = AuditEntryHarness.create()
    const masked = (name: string) =>
      j({ id: 'c1', name, kind: 'webhook', target: 'hooks.example.com/****' })
    await h
      .line(CONFIG, { kind: 'alertChannel', channel: channel('new') })
      .should.equal(`observe.alert.channel ${masked('old')} -> ${masked('new')}`)
    await h
      .line(EMPTY, { kind: 'alertChannel', channel: channel('new') })
      .should.equal(`observe.alert.channel null -> ${masked('new')}`)
  })

  it('records the state of an alert rule', async () => {
    const h = AuditEntryHarness.create()
    const change = { kind: 'alertState' as const, rule: 'r1', active: ['a'], fired: ['b'] }
    await h
      .line(CONFIG, change)
      .should.equal(
        `observe.alert.fired ["errors"] -> ${j({ rule: 'r1', active: ['a'], fired: ['b'] })}`,
      )
    await h
      .line(EMPTY, change)
      .should.equal(`observe.alert.fired [] -> ${j({ rule: 'r1', active: ['a'], fired: ['b'] })}`)
  })

  it('records a release, new or replaced', async () => {
    const h = AuditEntryHarness.create()
    const next = release('2026-02-01T00:00:00.000Z')
    await h
      .line(CONFIG, { kind: 'release', release: next })
      .should.equal(`observe.release ${j(CONFIG.releases[0])} -> ${j(next)}`)
    await h
      .line(EMPTY, { kind: 'release', release: next })
      .should.equal(`observe.release null -> ${j(next)}`)
  })

  it('records a subject delete and a subject export', async () => {
    const h = AuditEntryHarness.create()
    await h
      .line(CONFIG, { kind: 'subjectDeleted', subject: 's' })
      .should.equal(`observe.subject.delete null -> ${j({ subject: 's' })}`)
    await h
      .line(CONFIG, { kind: 'subjectExported', subject: 's' })
      .should.equal(`observe.subject.export null -> ${j({ subject: 's' })}`)
  })
})
