import { module, test } from 'qunit'
import { setupApplicationTest } from 'ember-qunit'
import { visit } from '@ember/test-helpers'

import { demoTraceOtlp } from 'benchdog-dashboard/demo-trace'
import { auditA11y, setupBackend } from '../helpers.ts'
import type { Backend } from '../helpers.ts'
import { DashboardPageHarness } from '../harnesses/observe.ts'
import { DashboardShellHarness } from '../harnesses/shell.ts'
import { HourBarsHarness } from '../harnesses/hour-bars.ts'
import { WorkspaceHarness } from '../harnesses/workspace.ts'
import { ember } from '@harnessed-ts/ember'

const shell = () => new DashboardShellHarness()
const page = () => new WorkspaceHarness()
const chart = () => new HourBarsHarness()
const observePage = () => new DashboardPageHarness(ember())

const HOUR = 3_600_000
const attribute = (key: string, value: string) => ({ key, value: { stringValue: value } })
const ns = (ms: number) => `${BigInt(ms) * 1_000_000n}`

/** Analytics events of the shop in an environment: `[ms ago, name, attributes]`. */
function seedEvents(
  backend: Backend,
  environment: string,
  events: [number, string, Record<string, string>][],
) {
  backend.observe.ingestLogs({
    resourceLogs: [
      {
        resource: {
          attributes: [
            attribute('deployment.environment.name', environment),
            attribute('service.name', 'shop-web'),
          ],
        },
        scopeLogs: [
          {
            logRecords: events.map(([ago, eventName, attributes]) => ({
              timeUnixNano: ns(Date.now() - ago),
              eventName,
              attributes: Object.entries(attributes).map(([key, value]) => attribute(key, value)),
            })),
          },
        ],
      },
    ],
  })
}

const exposure = (
  ago: number,
  flag: string,
  actor: string,
): [number, string, Record<string, string>] => [
  ago,
  'feature_flag.evaluation',
  { 'feature_flag.key': flag, 'feature_flag.result.variant': 'on', 'user.id': actor },
]

// The console API data PRD (2026-12-09), WI-1: FR-1 and FR-2, with NFR-1.
module('Acceptance | console API data: exposures on Flags', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)

  hooks.beforeEach(async function () {
    for (const env of ['development', 'production']) {
      await backend().seed(env, { key: 'new-checkout' })
      await backend().seed(env, { key: 'search-v2' })
    }
  })

  test('FR-1: the Exposures 24 h column counts the exposures, and 0 for a known zero', async function (assert) {
    seedEvents(backend(), 'development', [
      exposure(3 * HOUR, 'new-checkout', 'user:1'),
      exposure(2 * HOUR, 'new-checkout', 'user:2'),
      exposure(HOUR, 'new-checkout', 'user:3'),
      // Older than 24 hours: not in the column.
      exposure(30 * HOUR, 'new-checkout', 'user:4'),
    ])
    await visit('/')
    await page().columns().should.contain('Exposures, 24 h')
    await page().texts('exposures').should.eql(['3', '0'])
    await auditA11y(assert)
  })

  test('FR-1: an environment with no exposure events shows — with a title', async function () {
    await visit('/')
    await shell().selectEnvironment('production')
    await page().texts('exposures').should.eql(['—', '—'])
    await page()
      .titles('exposures')
      .should.eql([
        'This environment has no exposure events in the last 24 hours',
        'This environment has no exposure events in the last 24 hours',
      ])
  })

  test('NFR-1: a host with no Observe store has no Exposures 24 h column', async function () {
    backend().noObserve = true
    await visit('/')
    await page().columns().should.not.contain('Exposures, 24 h')
    await page().texts('exposures').should.eql([])
  })

  test('FR-2: the Usage tab shows 24 hour bars and a marker for each change', async function (assert) {
    seedEvents(backend(), 'development', [
      exposure(3 * HOUR, 'new-checkout', 'user:1'),
      exposure(3 * HOUR, 'new-checkout', 'user:2'),
      exposure(HOUR, 'new-checkout', 'user:3'),
    ])
    await visit('/?sel=new-checkout&tab=usage')
    const bars = await chart().bars('exposures')
    assert.strictEqual(bars.length, 24, 'one bar for each hour')
    assert.strictEqual(
      bars.reduce((a, b) => a + b, 0),
      3,
      'the bars hold the 3 exposures',
    )
    // The seed of the flag is its one change in the audit log: now, in the last bar.
    await chart().markers('exposures').should.eql(['23 flag.create'])
    await chart()
      .label('exposures')
      .should.equal('Exposures of new-checkout by hour, 3 in 24 hours')
    await auditA11y(assert)
  })

  test('FR-2: the flag page has the same Usage tab, for the flag only', async function (assert) {
    seedEvents(backend(), 'development', [
      exposure(2 * HOUR, 'new-checkout', 'user:1'),
      exposure(2 * HOUR, 'search-v2', 'user:2'),
    ])
    await visit('/flags/new-checkout?tab=usage')
    await page().pageTabs().should.contain('[Usage]')
    const bars = await chart().bars('exposures')
    assert.strictEqual(bars.length, 24, 'one bar for each hour')
    assert.strictEqual(bars[21], 1, 'the exposure of new-checkout, 2 hours ago')
    await chart()
      .label('exposures')
      .should.equal('Exposures of new-checkout by hour, 1 in 24 hours')
    await auditA11y(assert)
  })

  test('NFR-1: the flag page has no Usage tab with no Observe store', async function () {
    backend().noObserve = true
    await visit('/flags/new-checkout?tab=usage')
    await page()
      .pageTabs()
      .should.eql(['[Targeting]', 'Variations', 'Schedule', 'Code references', 'History'])
    await chart().bars('exposures').should.eql([])
  })
})

// The console API data PRD (2026-12-09), WI-2: FR-3, with NFR-1.
module('Acceptance | console API data: users on Events', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)

  test('FR-3: the Users column counts the identities of each event name', async function (assert) {
    seedEvents(backend(), 'development', [
      [HOUR, 'checkout_started', { 'user.id': 'user:1' }],
      [HOUR, 'checkout_started', { 'user.id': 'user:1' }],
      [HOUR, 'checkout_started', { 'user.id': 'user:2' }],
      [HOUR, 'checkout_started', { 'benchdog.anonymous_id': 'anon-3' }],
      [HOUR, 'checkout_started', { 'benchdog.anonymous_id': 'anon-3' }],
      // Cookieless mode: no identity, so the count of users is not known.
      [2 * HOUR, 'page_view', {}],
    ])
    await visit('/events')
    await observePage().events().users().should.eql(['3', '—'])
    await observePage()
      .events()
      .unknownUsers()
      .should.eql(['No event of this name has a user id or an anonymous id'])
    await auditA11y(assert)
  })

  test('NFR-1: with no users in the response, the Events list has no Users column', async function () {
    seedEvents(backend(), 'development', [[HOUR, 'checkout_started', { 'user.id': 'user:1' }]])
    backend().noEventUsers = true
    await visit('/events')
    await observePage().events().events().should.eql(['checkout_started 1 No events file'])
    await observePage().events().users().should.eql([])
  })
})

/** A one-span trace of shop-api, `ago` ms ago, as OTLP of the development environment. */
const oneSpanTrace = (traceId: string, ago: number, error = false) =>
  demoTraceOtlp(
    [
      {
        timestamp: new Date(Date.now() - ago).toISOString(),
        traceId,
        spanId: '00000000000000a1',
        parentSpanId: '',
        name: 'GET /cart',
        kind: 'Server',
        serviceName: 'shop-api',
        durationNs: 50_000_000,
        statusCode: error ? 'Error' : 'Unset',
        statusMessage: '',
        attributes: {},
        resource: { 'service.name': 'shop-api' },
      },
    ],
    [],
    'development',
  ).traces

// The console API data PRD (2026-12-09), WI-3: FR-4.
module('Acceptance | console API data: traces per hour', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)

  hooks.beforeEach(function () {
    // 4 traces in the hour of 2 hours ago, and 1 of them with an error span.
    for (const [i, error] of [false, false, false, true].entries()) {
      backend().observe.ingestTraces(oneSpanTrace(`${i + 1}`.padStart(32, 'a'), 2 * HOUR, error))
    }
  })

  test('FR-4: the chart has one bar for each hour of 24 h, with the errors', async function (assert) {
    await visit('/traces?range=24h')
    const bars = await chart().bars('traces')
    assert.strictEqual(bars.length, 24, 'one bar for each hour')
    assert.strictEqual(bars[21], 4, 'the 4 traces of 2 hours ago')
    assert.strictEqual((await chart().errors('traces'))[21], 1, 'the trace with an error span')
    await chart().label('traces').should.equal('Traces by hour: 4 traces, 1 with an error')
    await auditA11y(assert)
  })

  test('FR-4: the 7 d range has at most 168 bars, and the 1 h range has no chart', async function (assert) {
    await visit('/traces?range=7d')
    assert.strictEqual(
      (await chart().bars('traces')).length,
      168,
      'one bar for each hour of 7 days',
    )
    await visit('/traces?range=1h')
    await chart().bars('traces').should.eql([])
  })

  test('FR-4: the chart uses the search of the list', async function (assert) {
    await visit('/traces?range=24h&q=status%3Aerror')
    const bars = await chart().bars('traces')
    assert.strictEqual(bars[21], 1, 'only the trace with an error span')
    await chart().label('traces').should.equal('Traces by hour: 1 trace, 1 with an error')
  })
})

const ISSUE_A = 'a'.repeat(64)
const ISSUE_B = 'b'.repeat(64)

/** An error record of an issue, `ago` ms ago, with the identity attributes of a RUM record. */
const errorRecord = (ago: number, fingerprint: string, ids: Record<string, string>) => ({
  timeUnixNano: ns(Date.now() - ago),
  severityText: 'ERROR',
  severityNumber: 17,
  attributes: [
    attribute('exception.type', 'TypeError'),
    attribute('exception.message', 'No user'),
    attribute('benchdog.fingerprint', fingerprint),
    ...Object.entries(ids).map(([key, value]) => attribute(key, value)),
  ],
})

/**
 * Issue A: 3 RUM error records of user:1, user:1 and anon-2. Issue B: 1 backend error record
 * with no identity.
 */
function seedIssues(backend: Backend) {
  backend.observe.ingestLogs({
    resourceLogs: [
      {
        resource: {
          attributes: [
            attribute('deployment.environment.name', 'development'),
            attribute('service.name', 'shop-web'),
          ],
        },
        scopeLogs: [
          {
            logRecords: [
              errorRecord(2 * HOUR, ISSUE_A, { 'user.id': 'user:1' }),
              errorRecord(1.5 * HOUR, ISSUE_A, { 'user.id': 'user:1' }),
              errorRecord(HOUR, ISSUE_A, { 'benchdog.anonymous_id': 'anon-2' }),
              errorRecord(3 * HOUR, ISSUE_B, {}),
            ],
          },
        ],
      },
    ],
  })
}

/** The 24 hour counts of the sparkline for records `agos` ms ago, as the label of the chart. */
function dayLabel(agos: number[]) {
  const now = Date.now()
  const counts = Array.from({ length: 24 }, () => 0)
  for (const ago of agos) {
    counts[Math.floor((now - ago) / HOUR) - Math.floor(now / HOUR) + 23]! += 1
  }
  return `Events · 24 h: ${counts.join(', ')}`
}

// The console API data PRD (2026-12-09), WI-4: FR-5, with NFR-1.
module('Acceptance | console API data: users of an issue', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)

  test('FR-5: Issues has a Users column and an Events · 24 h sparkline', async function (assert) {
    seedIssues(backend())
    await visit('/issues')
    // The newest issue first: A, then B.
    await observePage().columnOf('Issues', 'users').should.eql(['2', '—'])
    await observePage()
      .titlesOf('issue-users-unknown')
      .should.eql(['The error records of this issue have no user id'])
    await observePage()
      .labelsOf('issue-day')
      .should.eql([dayLabel([2 * HOUR, 1.5 * HOUR, HOUR]), dayLabel([3 * HOUR])])
    await auditA11y(assert)
  })

  test('FR-5: the issue page says "N events · M users", and the user of each event', async function (assert) {
    seedIssues(backend())
    await visit(`/issues/${ISSUE_A}`)
    await observePage().textOf('issue-summary').should.contain('3 events · 2 users')
    // Newest first. anon-2 has no user.id.
    await observePage().columnOf('Events', 'user').should.eql(['—', 'user:1', 'user:1'])
    await auditA11y(assert)
  })

  test('FR-5: an issue with no identity says the event count only', async function () {
    seedIssues(backend())
    await visit(`/issues/${ISSUE_B}`)
    await observePage().textOf('issue-summary').should.contain('1 events ·')
    await observePage().textOf('issue-summary').should.not.contain('users')
    await observePage().columnOf('Events', 'user').should.eql(['—'])
  })
})

/**
 * Issue A: 3 RUM error records, 2 in Safari 18 and 1 in Chrome 131, and 1 record from before
 * OBSERVE.md 0.7 with no browser.
 */
function seedBrowsers(backend: Backend) {
  const safari = { 'user_agent.name': 'Safari', 'user_agent.version': '18' }
  backend.observe.ingestLogs({
    resourceLogs: [
      {
        resource: {
          attributes: [
            attribute('deployment.environment.name', 'development'),
            attribute('service.name', 'shop-web'),
          ],
        },
        scopeLogs: [
          {
            logRecords: [
              errorRecord(4 * HOUR, ISSUE_A, {}),
              errorRecord(3 * HOUR, ISSUE_A, safari),
              errorRecord(2 * HOUR, ISSUE_A, {
                'user_agent.name': 'Chrome',
                'user_agent.version': '131',
              }),
              errorRecord(HOUR, ISSUE_A, safari),
            ],
          },
        ],
      },
    ],
  })
}

// The console API data PRD (2026-12-09), WI-5: FR-6, with NFR-1.
module('Acceptance | console API data: browser of an issue event', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)

  test('FR-6: the Browser cell of each event, and — for a record with no browser', async function (assert) {
    seedBrowsers(backend())
    await visit(`/issues/${ISSUE_A}`)
    // Newest first. The oldest record is from before OBSERVE.md 0.7.
    await observePage()
      .columnOf('Events', 'browser')
      .should.eql(['Safari 18', 'Chrome 131', 'Safari 18', '—'])
    await auditA11y(assert)
  })

  test('FR-6: the browser shares count only the records with a browser', async function () {
    seedBrowsers(backend())
    await visit(`/issues/${ISSUE_A}`)
    await observePage()
      .textOf('issue-browsers')
      .should.equal('Browsers: Safari 18 67% · Chrome 131 33%')
  })

  test('FR-6: an issue with no browser shows no browser shares', async function () {
    seedIssues(backend())
    await visit(`/issues/${ISSUE_B}`)
    await observePage().hasText('issue-browsers').should.equal(false)
    await observePage().columnOf('Events', 'browser').should.eql(['—'])
  })
})
