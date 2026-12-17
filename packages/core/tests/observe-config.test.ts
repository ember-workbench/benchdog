import '@harnessed-ts/should/register'

import { ComponentHarness, Harness, testId } from '@harnessed-ts/core'
import type { EnvConfig, Selector } from '@harnessed-ts/core'
import { describe, it } from 'vitest'

import {
  MemoryObserveConfigStore,
  alertTransition,
  checkPattern,
  isUnmaskSelector,
  issueState,
} from '../src/index.js'
import type {
  AlertChannel,
  AlertRule,
  IssueGroup,
  IssueStatus,
  ObserveConfigChange,
  ObserveConfigStore,
} from '../src/index.js'

/** An Observe config store, as a harness. */
class ObserveConfigHarness extends ComponentHarness {
  static create(store: ObserveConfigStore = new MemoryObserveConfigStore()): ObserveConfigHarness {
    const harness = new ObserveConfigHarness({ driver: 'none' })
    harness.store = store
    return harness
  }

  store!: ObserveConfigStore

  async load(environment: string) {
    return this.store.load(environment)
  }

  async write(environment: string, change: ObserveConfigChange, reason = 'test'): Promise<string> {
    const entry = await this.store.write(environment, change, {
      actor: { id: 'alice' },
      source: 'dashboard',
      reason,
    })
    return `${entry.seq} ${entry.action}`
  }

  /** Each entry as `<seq> <action> <actor> <reason> <before JSON> -> <after JSON>`. */
  async audit(environment: string): Promise<string[]> {
    return (await this.store.auditLog(environment)).map(
      e =>
        `${e.seq} ${e.action} ${e.actor.id} ${e.reason} ${JSON.stringify(e.before)} -> ${JSON.stringify(e.after)}`,
    )
  }

  async checkPattern(pattern: string): Promise<string[]> {
    return checkPattern(pattern)
  }

  async transition(active: string[], signals: string[]) {
    return alertTransition(active, signals)
  }

  /** The selectors that are not in the unmask subset. */
  async refusedSelectors(selectors: string[]): Promise<string[]> {
    return selectors.filter(s => !isUnmaskSelector(s))
  }

  async issueState(group: IssueGroup, status: IssueStatus | undefined): Promise<string> {
    return issueState(group, status)
  }
}
Harness({ host: testId('benchdog-observe-config') as Selector })(
  ObserveConfigHarness as abstract new (
    env: EnvConfig,
    parentScope?: readonly Selector[],
  ) => unknown,
  undefined as never,
)

describe('MemoryObserveConfigStore', () => {
  it('starts with no rules and no events file', async () => {
    await ObserveConfigHarness.create()
      .load('production')
      .should.eql({
        rules: {},
        events: null,
        experiments: [],
        issues: [],
        alerts: { rules: [], channels: [], active: {} },
        releases: [],
      })
  })

  it('keeps the rules and the events file of each environment, with an audit entry', async () => {
    const config = ObserveConfigHarness.create()
    const rules = { redact: [{ id: 'k', keys: ['password'], action: 'drop' as const }] }
    const events = { events: { 'page.opened': {} } }
    await config.write('production', { kind: 'rules', rules }).should.equal('1 observe.rules')
    await config
      .write('production', { kind: 'events', events }, 'v2')
      .should.equal('2 observe.events')
    await config.load('production').should.eql({
      rules,
      events,
      experiments: [],
      issues: [],
      alerts: { rules: [], channels: [], active: {} },
      releases: [],
    })
    await config.load('development').should.eql({
      rules: {},
      events: null,
      experiments: [],
      issues: [],
      alerts: { rules: [], channels: [], active: {} },
      releases: [],
    })
    await config
      .audit('production')
      .should.eql([
        `1 observe.rules alice test {} -> ${JSON.stringify(rules)}`,
        `2 observe.events alice v2 null -> ${JSON.stringify(events)}`,
      ])
  })
})

describe('checkPattern (OBSERVE.md section 4.4)', () => {
  const config = ObserveConfigHarness.create()

  it('accepts the portable subset', async () => {
    await config.checkPattern('ORD-[0-9]{6}').should.eql([])
    await config.checkPattern('ID\\([0-9]+\\)').should.eql([])
    await config.checkPattern('(?:ab|cd)+?[^,\\n\\-]*x').should.eql([])
  })

  it('refuses each thing outside the subset, with what to do', async () => {
    await config.checkPattern('a.b').should.eql(['Do not use ".". Use a class such as [^\\n].'])
    await config.checkPattern('^ab$').should.eql(['Do not use the anchors ^ and $.'])
    await config
      .checkPattern('\\d+')
      .should.eql(['Do not use \\d. Use an explicit class such as [0-9].'])
    await config.checkPattern('(?<n>a)').should.eql(['Use only the groups (...) and (?:...).'])
    await config.checkPattern('a\\-b').should.eql(['Use \\- only in a class.'])
    await config.checkPattern('a*').should.eql(['The pattern must not match the empty text.'])
    await config.checkPattern('(a').should.eql(['The pattern is not a valid regular expression.'])
    await config.checkPattern('').should.eql(['The pattern must not match the empty text.'])
  })

  it('refuses an unknown escape, and allows a dot and an anchor inside a class', async () => {
    await config.checkPattern('a\\qb').should.eql(['Do not use the escape \\q.'])
    await config.checkPattern('a\\').should.eql(['Do not use the escape \\.'])
    await config.checkPattern('[.^$]x').should.eql([])
    await config.checkPattern('[^a.]x').should.eql([])
    await config
      .checkPattern('[\\d]')
      .should.eql(['Do not use \\d. Use an explicit class such as [0-9].'])
  })

  it('gives each problem one time', async () => {
    await config
      .checkPattern('a.b.c^d$')
      .should.eql([
        'Do not use ".". Use a class such as [^\\n].',
        'Do not use the anchors ^ and $.',
      ])
  })
})

describe('issue states', () => {
  const group = (releases: [string, string, string][], lastSeen: string): IssueGroup => ({
    fingerprint: 'f1',
    users: null,
    type: 'TypeError',
    message: 'boom',
    count: 3,
    firstSeen: '2026-12-01T00:00:00.000000000Z',
    lastSeen,
    releases: releases.map(([release, firstSeen, last]) => ({
      release,
      firstSeen,
      lastSeen: last,
    })),
  })
  const resolved = (at: string, release?: string): IssueStatus => ({
    fingerprint: 'f1',
    state: 'resolved',
    at,
    ...(release ? { release } : {}),
  })
  const config = ObserveConfigHarness.create()

  it('is open with no status, and ignored when a user ignores it', async () => {
    const g = group([], '2026-12-02T00:00:00.000000000Z')
    await config.issueState(g, undefined).should.equal('open')
    await config
      .issueState(g, { fingerprint: 'f1', state: 'ignored', at: '2026-12-01T12:00:00.000Z' })
      .should.equal('ignored')
  })

  it('is regressed when an error comes after the resolve, with no release', async () => {
    await config
      .issueState(group([], '2026-12-02T00:00:00.000000000Z'), resolved('2026-12-03T00:00:00.000Z'))
      .should.equal('resolved')
    await config
      .issueState(group([], '2026-12-04T00:00:00.000000000Z'), resolved('2026-12-03T00:00:00.000Z'))
      .should.equal('regressed')
  })

  it('with a release, is regressed only by that release or a newer one', async () => {
    const at = '2026-12-03T00:00:00.000Z'
    // 1.0 still runs after the resolve: the fix is in 1.1, so this is not a regression.
    const old = group(
      [['1.0', '2026-12-01T00:00:00.000000000Z', '2026-12-04T00:00:00.000000000Z']],
      '2026-12-04T00:00:00.000000000Z',
    )
    await config.issueState(old, resolved(at, '1.1')).should.equal('resolved')
    const fixed = group(
      [
        ['1.0', '2026-12-01T00:00:00.000000000Z', '2026-12-04T00:00:00.000000000Z'],
        ['1.1', '2026-12-05T00:00:00.000000000Z', '2026-12-05T00:00:00.000000000Z'],
      ],
      '2026-12-05T00:00:00.000000000Z',
    )
    await config.issueState(fixed, resolved(at, '1.1')).should.equal('regressed')
    const newer = group(
      [
        ['1.0', '2026-12-01T00:00:00.000000000Z', '2026-12-02T00:00:00.000000000Z'],
        ['1.2', '2026-12-06T00:00:00.000000000Z', '2026-12-06T00:00:00.000000000Z'],
      ],
      '2026-12-06T00:00:00.000000000Z',
    )
    await config.issueState(newer, resolved(at, '1.1')).should.equal('regressed')
  })

  it('keeps the status of each issue, with an audit entry, and audits a source map upload', async () => {
    const store = ObserveConfigHarness.create()
    const ignored: IssueStatus = {
      fingerprint: 'f1',
      state: 'ignored',
      at: '2026-12-03T00:00:00.000Z',
    }
    await store
      .write('production', { kind: 'issue', issue: ignored })
      .should.equal('1 observe.issue')
    const open: IssueStatus = { fingerprint: 'f1', state: 'open', at: '2026-12-04T00:00:00.000Z' }
    await store.write('production', { kind: 'issue', issue: open }).should.equal('2 observe.issue')
    await store
      .write('production', { kind: 'sourceMap', release: '1.1', file: 'assets/app.js' })
      .should.equal('3 observe.sourcemap')
    await store.load('production').should.eql({
      rules: {},
      events: null,
      experiments: [],
      issues: [open],
      alerts: { rules: [], channels: [], active: {} },
      releases: [],
    })
    await store
      .audit('production')
      .should.eql([
        `1 observe.issue alice test null -> ${JSON.stringify(ignored)}`,
        `2 observe.issue alice test ${JSON.stringify(ignored)} -> ${JSON.stringify(open)}`,
        '3 observe.sourcemap alice test null -> {"release":"1.1","file":"assets/app.js"}',
      ])
  })
})

it('knows the unmask selectors of the subset (OBSERVE.md section 5.1)', async () => {
  await ObserveConfigHarness.create()
    .refusedSelectors([
      '[data-test-price]',
      '#cart-total',
      'nav.main',
      'span[data-test-row="2"]',
      'nav > a',
      'div p',
      ':hover',
      "[a='b']",
      '',
    ])
    .should.eql(['nav > a', 'div p', ':hover', "[a='b']", ''])
})

describe('alerts', () => {
  const rule: AlertRule = {
    id: 'errors',
    name: 'Errors in checkout',
    conditions: [{ kind: 'errors', threshold: 10 }],
    windowMinutes: 15,
    channels: ['ops'],
    enabled: true,
  }
  const channel: AlertChannel = {
    id: 'ops',
    name: 'Ops',
    kind: 'webhook',
    target: 'https://hooks.example/benchdog?token=x',
    secret: 'k'.repeat(64),
  }

  it('sends a signal once, until it stops firing', async () => {
    const config = ObserveConfigHarness.create()
    await config.transition([], ['errors', 'issue.new:a']).should.eql({
      fired: ['errors', 'issue.new:a'],
      active: ['errors', 'issue.new:a'],
    })
    await config
      .transition(['errors', 'issue.new:a'], ['issue.new:a', 'issue.new:b'])
      .should.eql({ fired: ['issue.new:b'], active: ['issue.new:a', 'issue.new:b'] })
    await config.transition(['errors'], []).should.eql({ fired: [], active: [] })
  })

  it('keeps the rules, the channels and the state, and the audit log hides the secrets', async () => {
    const config = ObserveConfigHarness.create()
    await config
      .write('production', { kind: 'alertRule', rule })
      .should.equal('1 observe.alert.rule')
    await config
      .write('production', { kind: 'alertChannel', channel })
      .should.equal('2 observe.alert.channel')
    await config
      .write('production', {
        kind: 'alertState',
        rule: 'errors',
        active: ['errors'],
        fired: ['errors'],
      })
      .should.equal('3 observe.alert.fired')
    const loaded = await config.load('production')
    await config.transition([], loaded.alerts.active.errors ?? []).should.eql({
      fired: ['errors'],
      active: ['errors'],
    })
    await config
      .audit('production')
      .should.eql([
        `1 observe.alert.rule alice test null -> ${JSON.stringify(rule)}`,
        '2 observe.alert.channel alice test null -> {"id":"ops","name":"Ops","kind":"webhook","target":"hooks.example/****"}',
        '3 observe.alert.fired alice test [] -> {"rule":"errors","active":["errors"],"fired":["errors"]}',
      ])
  })
})
