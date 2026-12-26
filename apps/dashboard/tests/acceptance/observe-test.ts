import { module, test } from 'qunit'
import { setupApplicationTest } from 'ember-qunit'
import { visit } from '@ember/test-helpers'
import { ember } from '@harnessed-ts/ember'

import { ComponentHarness, Harness, testId } from '@harnessed-ts/core'
import type { EnvConfig, Selector } from '@harnessed-ts/core'

import { auditA11y, setupBackend } from '../helpers.ts'
import type { Backend } from '../helpers.ts'
import { DashboardPageHarness } from '../harnesses/observe.ts'
import { LogsPageHarness, TracesListHarness } from '../harnesses/trace.ts'
import { TrustHarness } from '../harnesses/trust.ts'
import { replayEvents } from '../replay-events.ts'

/** What the test backend stored, as a harness. No method uses the DOM. */
class StoredHarness extends ComponentHarness {
  static of(backend: Backend): StoredHarness {
    const harness = new StoredHarness({ driver: 'none' })
    harness.backend = backend
    return harness
  }

  backend!: Backend

  /** Each audit entry of the Observe config as `<action> <reason>`, with `—` for no reason. */
  async audit(): Promise<string[]> {
    return (await this.backend.observeConfig.auditLog('development')).map(
      e => `${e.action} ${e.reason ?? '—'}`,
    )
  }

  async rules() {
    return (await this.backend.observeConfig.load('development')).rules
  }

  /** The alerts that the API sent, with the time of a webhook body taken out. */
  async alertsSent(): Promise<string[]> {
    return this.backend.alertsSent.map(a => a.replace(/,"at":"[^"]+"/, ''))
  }

  /** `64 hex` when the stored salt is one that the server made. */
  async saltShape(): Promise<string> {
    const { salt = '' } = (await this.backend.observeConfig.load('development')).rules
    return /^[0-9a-f]{64}$/.test(salt) ? '64 hex' : salt
  }
}
Harness({ host: testId('observe-stored') as Selector })(
  StoredHarness as abstract new (env: EnvConfig, parentScope?: readonly Selector[]) => unknown,
  undefined as never,
)

const now = () => `${BigInt(Date.now() - 3_600_000) * 1_000_000n}`
const page = () => new DashboardPageHarness(ember())
const traces = () => new TracesListHarness(ember())
const logs = () => new LogsPageHarness(ember())
const resource = {
  attributes: [{ key: 'deployment.environment.name', value: { stringValue: 'development' } }],
}

module('Acceptance | Observe', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)

  test('the events page counts the events and the rejects of the last 7 days', async function () {
    backend().observe.ingestLogs({
      resourceLogs: [
        {
          resource,
          scopeLogs: [
            {
              logRecords: [
                { timeUnixNano: now(), eventName: 'checkout.completed' },
                { timeUnixNano: now(), eventName: 'checkout.completed' },
                { timeUnixNano: now(), eventName: 'cart.viewed' },
                {
                  timeUnixNano: now(),
                  eventName: 'checkout.completed',
                  attributes: [
                    { key: 'benchdog.reject', value: { stringValue: 'REQUIRED /total' } },
                  ],
                },
              ],
            },
          ],
        },
      ],
    })
    await backend().observeConfig.write(
      'development',
      { kind: 'events', events: { events: { 'checkout.completed': {}, 'page.opened': {} } } },
      { actor: { id: 'seed' }, source: 'code', reason: 'seed' },
    )
    await visit('/events')

    await page().heading().should.equal('Events')
    await page()
      .events()
      .events()
      .should.eql([
        'cart.viewed 1 — Not in the file',
        'checkout.completed 2 — In the file',
        'page.opened 0 0 In the file',
      ])
    await page().events().rejects().should.eql(['checkout.completed REQUIRED /total 1'])
  })

  test('says so when the backend has no Observe routes', async function () {
    backend().noObserve = true
    await visit('/events')
    await page().hasText('no-observe').should.be.true()
  })

  test('uploads the events file, and checks it first', async function () {
    await visit('/events/schema')
    await page().fill('benchdog.events.json', '{"events": [1]}')
    await page().submit('Save the events file')
    await page()
      .fieldErrors()
      .should.eql([
        'Paste the JSON of benchdog.events.json: an object with an "events" object.',
        'Say why you change the events. It goes in the audit log.',
      ])

    await page().fill('benchdog.events.json', '{"events": {"page.opened": {}}}')
    await page().fill('Reason', 'First events')
    await page().submit('Save the events file')
    await page().heading().should.equal('Events')
    await page().events().events().should.eql(['page.opened 0 0 In the file'])
    await StoredHarness.of(backend()).audit().should.eql(['observe.events First events'])
  })

  test('edits the redaction rules as rows, and saves them with a salt from the server', async function () {
    await visit('/settings/privacy')
    const rules = page().rules()
    await rules.rules().should.eql([])

    await rules.add()
    await rules.set(1, { id: 'secrets', kind: 'keys', value: 'password, token', action: 'drop' })
    await rules.add()
    await rules.set(2, { id: 'people', kind: 'detect', value: 'email', action: 'hash' })
    await rules
      .rules()
      .should.eql(['secrets keys password, token drop', 'people detect email hash'])

    await new TrustHarness().click('Edit the replay unmask list')
    await page().fill('Replay unmask list', '[data-test-price]')
    await page().fill('Reason', 'Hide the secrets')
    await page().submit('Save the rules')
    await page().hasText('saved').should.be.true()

    await StoredHarness.of(backend()).saltShape().should.equal('64 hex')
    await rules
      .rules()
      .should.eql(['secrets keys password, token drop', 'people detect email hash'])
  })

  test('saves the capture rules with a reason and an audit entry (FR-15)', async function (assert) {
    await visit('/settings/privacy')
    await new TrustHarness().click('Edit the capture rules')
    await page().capture().levels().should.eql(['log', 'info', 'warn', 'error'])
    await page().capture().addUrl('https://shop.example/orders')
    await page().capture().addHeader('content-type')
    await page().capture().setLevel('debug', true)
    await page().capture().setBodies(true)
    await page().fill('Reason', 'Debug checkout payments')
    await page().submit('Save the rules')
    await page().hasText('saved').should.be.true()
    await StoredHarness.of(backend())
      .rules()
      .should.eql({
        capture: {
          console: ['debug', 'log', 'info', 'warn', 'error'],
          networkAllow: ['https://shop.example/orders'],
          headers: ['content-type'],
          bodies: true,
        },
      })
    await StoredHarness.of(backend()).audit().should.eql(['observe.rules Debug checkout payments'])
    await auditA11y(assert)
  })

  test('refuses a header that is never recorded and a bad URL pattern, and saves nothing (FR-15)', async function () {
    await visit('/settings/privacy')
    await new TrustHarness().click('Edit the capture rules')
    await page().capture().addHeader('Authorization')
    await page().capture().addUrl('https://*.shop.example/orders')
    await page().fill('Reason', 'Debug')
    await page().submit('Save the rules')
    await page()
      .fieldErrors()
      .should.eql([
        'https://*.shop.example/orders is not a URL pattern. Use an http or https URL with no query, and * only as a whole path segment.',
        'Authorization is never recorded',
      ])
    await StoredHarness.of(backend()).audit().should.eql([])
  })

  test('checks the rows, the salt and the custom patterns before a save', async function () {
    await visit('/settings/privacy')
    const rules = page().rules()
    await rules.add()
    await rules.set(1, { id: 'orders', kind: 'pattern', value: '^ORD.[0-9]+', action: 'mask' })
    await rules.add()
    await rules.set(2, { id: 'orders', kind: 'detect', value: 'emails', action: 'mask' })
    await new TrustHarness().click('Edit the capture rules')
    await page().fill('Salt', 'short')
    await new TrustHarness().click('Edit the replay unmask list')
    await page().fill('Replay unmask list', '[data-test-price]\nnav > a')
    await page().submit('Save the rules')
    await page()
      .fieldErrors()
      .should.eql([
        'Give each rule its own id.',
        'Rule orders: Do not use the anchors ^ and $.',
        'Rule orders: Do not use ".". Use a class such as [^\\n].',
        'Rule orders: use only the detectors email, jwt, api_key, card, ipv6, ipv4, phone.',
        'Replay cannot use "nav > a". Use one compound selector: a tag, #id, .class, [attr] or [attr="value"].',
        'Use 32 characters or more, or leave it empty and the server makes one.',
        'Say why you change the rules. It goes in the audit log.',
      ])

    await rules.remove(2)
    await rules.rules().should.eql(['orders pattern ^ORD.[0-9]+ mask'])
  })

  test('saves the consent settings, and keeps the other rules', async function () {
    await backend().observeConfig.write(
      'development',
      { kind: 'rules', rules: { unmask: ['#total'] } },
      { actor: { id: 'seed' }, source: 'code', reason: 'seed' },
    )
    await visit('/settings/consent')
    await new TrustHarness().choose(/^Opt out/)
    await page().fill('Privacy policy URL', 'not a url')
    await page().submit('Save the consent settings')
    await page()
      .fieldErrors()
      .should.eql([
        'Type a full URL, for example https://shop.example/privacy.',
        'Type a version, for example 2026-12. A new version asks each user again.',
        'Say why you change the consent settings. It goes in the audit log.',
      ])
    await page().fill('Version', '2026-12')
    await page().fill('Privacy policy URL', 'https://shop.example/privacy')
    await page().fill('Reason', 'CCPA for the US site')
    await page().submit('Save the consent settings')
    await page().requestError().should.equal('')
    await page().hasText('saved').should.be.true()
    await StoredHarness.of(backend())
      .rules()
      .should.eql({
        unmask: ['#total'],
        consent: { mode: 'opt-out', version: '2026-12', policyUrl: 'https://shop.example/privacy' },
      })
  })

  test('exports and deletes the data of one person', async function () {
    backend().observe.ingestLogs({
      resourceLogs: [
        {
          resource,
          scopeLogs: [
            {
              logRecords: [
                {
                  timeUnixNano: now(),
                  eventName: 'signup.completed',
                  attributes: [{ key: 'user.id', value: { stringValue: 'user:7' } }],
                },
              ],
            },
          ],
        },
      ],
    })
    await visit('/settings/subjects?sel=export')
    await page().fill('Person to export', 'user:7')
    await page().submit('Export')
    await page()
      .textOf('export-summary')
      .should.equal('user:7: 1 events, 0 consent choices, 0 aliases')

    await new TrustHarness().click('New deletion')
    await page().fill('Person to delete', 'user:7')
    await page().fill('Type the person id to confirm', 'user:7')
    await page().submit('Delete the data')
    await page()
      .fieldErrors()
      .should.eql(['Say why you delete this data, for example the request number.'])
    await page().fill('Reason', 'Request 12')
    await page().submit('Delete the data')
    await page().textOf('deleted').should.equal('The data of user:7 is deleted.')
    // The export writes an entry too, with no reason (WI-7 of the console API data PRD).
    await StoredHarness.of(backend())
      .audit()
      .should.eql(['observe.subject.export —', 'observe.subject.delete Request 12'])
  })

  test('creates an experiment with the metric builder, and shows its results', async function () {
    await backend().seed('development', {
      key: 'checkout-button',
      type: 'string',
      enabled: true,
      offVariation: 'control',
      onVariation: 'control',
      variations: [
        { key: 'control', value: 'gray' },
        { key: 'blue', value: 'blue' },
      ],
    })
    const exposed = (unit: string, variant: string) => ({
      timeUnixNano: now(),
      eventName: 'feature_flag.evaluation',
      attributes: [
        { key: 'user.id', value: { stringValue: unit } },
        { key: 'feature_flag.key', value: { stringValue: 'checkout-button' } },
        { key: 'feature_flag.result.variant', value: { stringValue: variant } },
      ],
    })
    backend().observe.ingestLogs({
      resourceLogs: [
        {
          resource,
          scopeLogs: [
            {
              logRecords: ['u1', 'u2', 'u3']
                .map(u => exposed(u, 'control'))
                .concat(['u4', 'u5'].map(u => exposed(u, 'blue'))),
            },
          ],
        },
      ],
    })

    await visit('/experiments/new')
    await page().fill('Key', 'blue-button')
    await page().fill('Flag', 'checkout-button')
    await page().fill('Control variation', 'control')
    await page().fill('Treatment variations', 'blue')
    await page().fill('Minimum effect', '0.02')
    const metrics = page().metrics()
    await metrics.set(1, { id: 'checkout', event: 'checkout.completed' })
    await metrics.addGuardrail()
    await metrics.set(2, { id: 'errors', event: '', aggregate: 'count' })
    await page().fill('Reason', 'Test the blue button')
    await page().submit('Create experiment')
    await page().fieldErrors().should.eql(['Metric errors: type the event name.'])

    await metrics.set(2, { event: 'error.shown' })
    // A draft has no start, so the results use the last 30 days, with the exposures above.
    await page().check('Start now', false)
    await page().submit('Create experiment')
    await page().heading().should.equal('blue-button')
    await page().results().units().should.equal('Units: blue: 2, control: 3')
    await page()
      .results()
      .rows()
      .should.eql([
        'Primary checkout blue 0.00% 0.00% 0.00 points 0.00 to 0.00 points 1.000 No clear effect',
        'Guardrail errors blue 0.00 0.00 0.00 per actor 0.00 to 0.00 per actor 1.000 No clear effect',
      ])
  })

  test('lists the issues, and shows the stack with source maps, the breadcrumbs, the trace and the logs', async function () {
    const trace = '0af7651916cd43dd8448eb211c80319c'
    const at = now()
    backend().observe.ingestLogs({
      resourceLogs: [
        {
          resource: {
            attributes: [
              ...resource.attributes,
              { key: 'service.name', value: { stringValue: 'shop-web' } },
              { key: 'service.version', value: { stringValue: '1.1' } },
            ],
          },
          scopeLogs: [
            {
              logRecords: [
                {
                  timeUnixNano: at,
                  severityText: 'ERROR',
                  severityNumber: 17,
                  traceId: trace,
                  spanId: 'b7ad6b7169203331',
                  attributes: [
                    { key: 'exception.type', value: { stringValue: 'TypeError' } },
                    { key: 'exception.message', value: { stringValue: 'No user' } },
                    {
                      key: 'exception.stacktrace',
                      value: {
                        stringValue:
                          'TypeError: No user\n    at a (https://shop.example/assets/app-3f9a2c1d.js:1:101)',
                      },
                    },
                    { key: 'benchdog.fingerprint', value: { stringValue: 'f'.repeat(64) } },
                    {
                      key: 'benchdog.breadcrumbs',
                      value: { stringValue: '["click [data-test-pay]"]' },
                    },
                  ],
                },
                {
                  timeUnixNano: at,
                  severityText: 'WARN',
                  severityNumber: 13,
                  traceId: trace,
                  body: { stringValue: 'Slow payment' },
                },
              ],
            },
          ],
        },
      ],
    })
    backend().observe.ingestTraces({
      resourceSpans: [
        {
          resource: {
            attributes: [
              ...resource.attributes,
              { key: 'service.name', value: { stringValue: 'shop-api' } },
            ],
          },
          scopeSpans: [
            {
              spans: [
                {
                  traceId: trace,
                  spanId: 'b7ad6b7169203331',
                  name: 'POST /checkout',
                  kind: 2,
                  startTimeUnixNano: at,
                  endTimeUnixNano: `${BigInt(at) + 250_000_000n}`,
                  status: { code: 2 },
                },
              ],
            },
          ],
        },
      ],
    })
    await backend().observe.putSourceMap('development', {
      release: '1.1',
      file: 'assets/app-3f9a2c1d.js',
      map: JSON.stringify({
        version: 3,
        sources: ['src/cart.ts'],
        names: ['renderCart'],
        mappings: 'oGASEA',
      }),
      uploadedAt: new Date().toISOString(),
    })

    await visit('/issues')
    await page().issues().rows().should.eql(['Open TypeError No user 1 — None found <time> 1.1'])
    await page().issues().open('TypeError')
    await page().heading().should.equal('TypeError No user')
    const event = page().issueEvent()
    await event.stack().should.eql(['TypeError: No user', '    at renderCart (src/cart.ts:10:3)'])
    await event.breadcrumbs().should.eql(['click [data-test-pay]'])
    await event.spans().should.eql(['POST /checkout shop-api 250 ms Error'])
    await event.logs().should.eql(['ERROR TypeError: No user', 'WARN Slow payment'])

    await page().select('State', 'ignored')
    await page().fill('Fixed in release', '1.2')
    await page().fill('Reason', 'Fixed the cart')
    await page().submit('Save the state')
    await page()
      .fieldErrors()
      .should.eql(['Clear the release. Only a resolved issue has a release with the fix.'])
    await page().select('State', 'resolved')
    await page().submit('Save the state')
    await page().textOf('fixed-in').should.equal('Fixed in release 1.2.')
    await StoredHarness.of(backend()).audit().should.eql(['observe.issue Fixed the cart'])

    await visit('/issues?state=open')
    await page().textOf('no-issues').should.equal('No issues.')
    await visit('/issues?state=resolved')
    await page()
      .issues()
      .rows()
      .should.eql(['Resolved TypeError No user 1 — None found <time> 1.1'])
  })

  test('uploads a source map for a release, and checks it first', async function () {
    await visit('/releases')
    await page().textOf('no-releases').should.equal('No source maps yet.')
    await page().sourceMapForm().fill('Release', '1.4.2')
    await page().sourceMapForm().fill('File', '/assets/app.js')
    await page().sourceMapForm().fill('Source map', '{"version":2}')
    await page().sourceMapForm().submit()
    await page()
      .fieldErrors()
      .should.eql([
        'Type the path of the minified file, with no host and no leading / (for example assets/app-3f9a2c1d.js).',
        'Paste the .js.map file: a version 3 source map.',
        'Say why you upload this map. It goes in the audit log.',
      ])
    await page().sourceMapForm().fill('File', 'assets/app.js')
    await page().sourceMapForm().fill('Source map', '{"version":3,"mappings":""}')
    await page().sourceMapForm().fill('Reason', 'Release 1.4.2')
    await page().sourceMapForm().submit()
    await page().tableRows('Releases').should.eql([`1.4.2 1 now 0 new`])
    await StoredHarness.of(backend()).audit().should.eql(['observe.sourcemap Release 1.4.2'])
  })

  test('sets the code links of a service in a release, and checks them first (FR-11)', async function () {
    const sha = '3f9a2c1d8e7b6a5c4d3e2f1a0b9c8d7e6f5a4b3c'
    await visit('/releases')
    await page()
      .textOf('no-code-links')
      .should.equal('No code links yet. In CI, use benchdog releases set.')
    await page().releaseCodeForm().fill('Release', '1.2')
    await page().releaseCodeForm().fill('Repository URL', 'git@github.com:alder/shop.git')
    await page().releaseCodeForm().fill('Commit', 'main')
    await page().releaseCodeForm().fill('Path maps', '/app/ api/')
    await page().releaseCodeForm().submit()
    await page()
      .fieldErrors()
      .should.eql([
        'Type the service, as the SDK sends it in service.name (for example shop-api).',
        'Type the https URL of the repository (for example https://github.com/alder/shop).',
        'Type the commit: 7 to 40 hex digits.',
        'Type one map on each line, as from=to (for example /app/=api/).',
        'Say why you set the code links. It goes in the audit log.',
      ])
    await page().releaseCodeForm().fill('Service', 'shop-api')
    await page().releaseCodeForm().fill('Repository URL', 'https://github.com/alder/shop')
    await page().releaseCodeForm().fill('Commit', sha)
    await page().releaseCodeForm().fill('Path maps', '/app/=api/')
    await page().releaseCodeForm().fill('Reason', 'Link api frames')
    await page().releaseCodeForm().submit()
    await page()
      .tableRows('Code links')
      .should.eql(['1.2 shop-api https://github.com/alder/shop 3f9a2c1 /app/ → api/'])
    await StoredHarness.of(backend()).audit().should.eql(['observe.release Link api frames'])
  })

  test('searches the traces and the logs, and shows a trace as a waterfall with its AI span', async function () {
    const trace = '5af7651916cd43dd8448eb211c80319c'
    const at = BigInt(now())
    const ms = (n: number) => `${at + BigInt(n) * 1_000_000n}`
    const api = {
      attributes: [
        ...resource.attributes,
        { key: 'service.name', value: { stringValue: 'shop-api' } },
      ],
    }
    backend().observe.ingestTraces({
      resourceSpans: [
        {
          resource: api,
          scopeSpans: [
            {
              spans: [
                {
                  traceId: trace,
                  spanId: 'e000000000000001',
                  name: 'POST /answer',
                  kind: 2,
                  startTimeUnixNano: ms(0),
                  endTimeUnixNano: ms(500),
                },
                {
                  traceId: trace,
                  spanId: 'e000000000000002',
                  parentSpanId: 'e000000000000001',
                  name: 'chat gpt-4o',
                  kind: 3,
                  startTimeUnixNano: ms(100),
                  endTimeUnixNano: ms(400),
                  attributes: [
                    { key: 'gen_ai.operation.name', value: { stringValue: 'chat' } },
                    { key: 'gen_ai.provider.name', value: { stringValue: 'openai' } },
                    { key: 'gen_ai.request.model', value: { stringValue: 'gpt-4o' } },
                    { key: 'gen_ai.usage.input_tokens', value: { intValue: '120' } },
                    { key: 'gen_ai.usage.output_tokens', value: { intValue: '30' } },
                    { key: 'benchdog.gen_ai.cost_usd', value: { doubleValue: 0.0006 } },
                  ],
                },
              ],
            },
          ],
        },
      ],
    })
    backend().observe.ingestLogs({
      resourceLogs: [
        {
          resource: api,
          scopeLogs: [
            {
              logRecords: [
                {
                  timeUnixNano: ms(450),
                  severityText: 'INFO',
                  severityNumber: 9,
                  traceId: trace,
                  body: { stringValue: 'Answer sent' },
                },
                {
                  timeUnixNano: ms(460),
                  severityText: 'INFO',
                  severityNumber: 9,
                  body: { stringValue: 'Cache warm' },
                },
              ],
            },
          ],
        },
      ],
    })

    await visit('/traces')
    await traces().rows().should.eql(['<time> shop-api POST /answer 500 ms 2 1'])
    await page().aiUsage().rows().should.eql(['openai gpt-4o 1 0 120 30 $0.0006 300 ms'])
    await page().fill('Search', 'duration:fast')
    await page().submit('Search')
    await page()
      .fieldErrors()
      .should.eql(['Type a duration such as duration:>500ms or duration:1s..2.5s.'])
    await page().fill('Search', 'duration:>600ms')
    await page().submit('Search')
    await page().textOf('no-traces').should.equal('No traces match.')
    await page().fill('Search', 'chat')
    await page().submit('Search')
    await traces().rows().should.eql(['<time> shop-api POST /answer 500 ms 2 1'])

    await page().follow('POST /answer')
    await page()
      .waterfall()
      .rows()
      .should.eql([
        'POST /answer shop-api 500 ms',
        '.chat gpt-4o shop-api gpt-4o · 120 in / 30 out · $0.000600 300 ms',
      ])
    await page().tableRows('Logs').should.eql(['<time> INFO shop-api Answer sent'])

    await visit('/logs')
    await page().fill('Text', 'answer')
    await page().submit('Search')
    await logs().rows().should.eql(['<time> INFO shop-api Answer sent trace'])
    await page().follow('Trace of Answer sent')
    await page().heading().should.equal('POST /answer')
  })

  test('shows a summary for a RUM record that has no body', async function () {
    const kind = (name: string) => ({ key: 'benchdog.kind', value: { stringValue: name } })
    // One time for both records: two calls to now() can be 1 ms apart, and that changes the order.
    const at = now()
    backend().observe.ingestLogs({
      resourceLogs: [
        {
          resource,
          scopeLogs: [
            {
              logRecords: [
                {
                  timeUnixNano: at,
                  attributes: [
                    kind('page_view'),
                    { key: 'url.path', value: { stringValue: '/checkout' } },
                  ],
                },
                {
                  timeUnixNano: at,
                  attributes: [
                    kind('web_vital'),
                    { key: 'web_vital.name', value: { stringValue: 'LCP' } },
                    { key: 'web_vital.value', value: { doubleValue: 2140 } },
                  ],
                },
              ],
            },
          ],
        },
      ],
    })
    await visit('/logs')
    await logs().rows().should.eql(['<time> page_view /checkout', '<time> web_vital LCP 2140'])
  })

  test('lists the replays, plays one, and links to it from its error and its trace', async function () {
    const at = BigInt(now())
    const ms = (n: number) => `${at + BigInt(n) * 1_000_000n}`
    const events = replayEvents(Number(at / 1_000_000n))
    const replay = [{ key: 'benchdog.replay.id', value: { stringValue: 'replay-7' } }]
    const trace = '6af7651916cd43dd8448eb211c80319c'
    backend().observe.ingestLogs({
      resourceLogs: [
        {
          resource,
          scopeLogs: [
            {
              logRecords: [
                {
                  timeUnixNano: ms(0),
                  eventName: 'benchdog.replay',
                  body: { stringValue: JSON.stringify(events.slice(0, 2)) },
                  attributes: [
                    ...replay,
                    { key: 'benchdog.replay.seq', value: { intValue: '0' } },
                    { key: 'user.id', value: { stringValue: 'user:7' } },
                  ],
                },
                {
                  timeUnixNano: ms(3200),
                  eventName: 'benchdog.replay',
                  body: { stringValue: JSON.stringify(events.slice(2)) },
                  attributes: [...replay, { key: 'benchdog.replay.seq', value: { intValue: '1' } }],
                },
                {
                  timeUnixNano: ms(100),
                  severityText: 'ERROR',
                  severityNumber: 17,
                  traceId: trace,
                  attributes: [
                    ...replay,
                    { key: 'exception.type', value: { stringValue: 'TypeError' } },
                    { key: 'exception.message', value: { stringValue: 'No cart' } },
                    { key: 'benchdog.fingerprint', value: { stringValue: 'e'.repeat(64) } },
                  ],
                },
              ],
            },
          ],
        },
      ],
    })
    backend().observe.ingestTraces({
      resourceSpans: [
        {
          resource,
          scopeSpans: [
            {
              spans: [
                {
                  traceId: trace,
                  spanId: 'f000000000000001',
                  name: 'click [data-test-pay]',
                  startTimeUnixNano: ms(50),
                  endTimeUnixNano: ms(150),
                  attributes: [...replay, { key: 'benchdog.replay', value: { boolValue: true } }],
                },
              ],
            },
          ],
        },
      ],
    })

    await visit('/replays')
    await page().tableRows('Replays').should.eql(['▶ Play user:7 00:03 1 1 h'])
    await page().follow(/^Play the replay of user:7/)
    await page().player().ready().should.be.true()
    await page().player().time().should.equal('00:00.0 / 00:03.2')
    await page().player().page().textOf('price').should.equal('$42.00')

    await visit(`/issues/${'e'.repeat(64)}`)
    await page().follow('Watch the replay')
    await page().heading().should.equal('Replay of user:7')
    await visit(`/traces/${trace}`)
    await page().follow('Watch the replay')
    await page().player().time().should.equal('00:00.0 / 00:03.2')
  })

  test('adds an alert channel after a test send, and a rule with condition rows', async function () {
    await visit('/alerts')
    await page().textOf('no-rules').should.equal('No rules yet.')
    await page().follow('New channel')
    await page().fill('Id', 'ops')
    await page().fill('Name', 'Ops hook')
    await page().fill('Target', 'not a url')
    await page().submit('Send a test')
    await page().requestError().should.equal('Type the URL of the webhook (https://...).')
    await page().fill('Target', 'https://hooks.example/benchdog')
    await page().submit('Send a test')
    await page().textOf('tested').should.equal('The test alert is sent. Check the channel.')
    await page().fill('Reason', 'On call')
    await page().submit('Save the channel')
    await page()
      .tableRows('Channels')
      .should.eql(['Ops hook Webhook https://hooks.example/benchdog'])

    await page().follow('New rule')
    await page().fill('Id', 'checkout-errors')
    await page().fill('Name', 'Checkout errors')
    const rows = page().conditions()
    await rows.add()
    await rows.set(2, { kind: 'errors' })
    await page().fill('Channels', 'ops')
    await page().fill('Reason', 'Watch checkout')
    await page().submit('Save the rule')
    await page().fieldErrors().should.eql(['Condition 2: type a threshold of 0 or more.'])
    await rows.set(2, { threshold: '10' })
    await page().submit('Save the rule')
    await page()
      .tableRows('Rules')
      .should.eql(['Checkout errors a new issue, or errors > 10 15 min ops Quiet'])
    await StoredHarness.of(backend())
      .audit()
      .should.eql(['observe.alert.channel On call', 'observe.alert.rule Watch checkout'])
    await StoredHarness.of(backend())
      .alertsSent()
      .should.eql([
        'https://hooks.example/benchdog {"rule":{"id":"test","name":"Test"},"environment":"development","alerts":[{"signal":"test","message":"This is a test alert from the Benchdog dashboard."}]}',
      ])
  })
})
