import { module, test } from 'qunit'
import { setupApplicationTest } from 'ember-qunit'
import { visit } from '@ember/test-helpers'

import { auditA11y, setColorScheme, setupBackend } from '../helpers.ts'
import type { Backend } from '../helpers.ts'
import { colorOf, fill, shown, textBox, textColor } from '../looks.ts'

const attribute = (key: string, value: string) => ({ key, value: { stringValue: value } })
const resource = {
  attributes: [
    attribute('deployment.environment.name', 'development'),
    attribute('service.name', 'shop-web'),
    attribute('service.version', '1.2'),
  ],
}
const at = (ms: number) => `${BigInt(ms) * 1_000_000n}`

/** One error event of the issue `letter`, now. */
function seedIssue(backend: Backend, letter: string, type: string) {
  backend.observe.ingestLogs({
    resourceLogs: [
      {
        resource,
        scopeLogs: [
          {
            logRecords: [
              {
                timeUnixNano: at(Date.now() - 60_000),
                severityText: 'ERROR',
                severityNumber: 17,
                attributes: [
                  attribute('exception.type', type),
                  attribute('exception.message', 'No user'),
                  attribute('benchdog.fingerprint', letter.repeat(64)),
                ],
              },
            ],
          },
        ],
      },
    ],
  })
}

/** Sets the state of the issue `letter`. A resolved issue with a later event is a regressed one. */
function setIssue(backend: Backend, letter: string, updatedAt: number) {
  return backend.observeConfig.write(
    'development',
    {
      kind: 'issue',
      issue: {
        fingerprint: letter.repeat(64),
        state: 'resolved',
        at: new Date(updatedAt).toISOString(),
      },
    },
    { actor: { id: 'seed' }, source: 'code', reason: 'seed' },
  )
}

const LOGS: [string, number, string][] = [
  ['INFO', 9, 'Order 10482 placed: 3 items'],
  ['WARN', 13, 'Card declined for order 10481'],
  ['ERROR', 17, 'The worker stopped'],
]

function seedLogs(backend: Backend) {
  backend.observe.ingestLogs({
    resourceLogs: [
      {
        resource,
        scopeLogs: [
          {
            logRecords: LOGS.map(([severityText, severityNumber, text], i) => ({
              timeUnixNano: at(Date.now() - i * 1000),
              severityText,
              severityNumber,
              body: { stringValue: text },
            })),
          },
        ],
      },
    ],
  })
}

// The polish of 2026-12-26, step 1: green means "on" and nothing else (findings 1, 6 and 10).
module('Acceptance | status colours', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)
  hooks.afterEach(() => setColorScheme('light'))

  test('an open issue has a red dot, a regressed one an amber dot, a resolved one a grey ring', async function (assert) {
    seedIssue(backend(), 'a', 'TypeError')
    seedIssue(backend(), 'b', 'RangeError')
    seedIssue(backend(), 'c', 'SyntaxError')
    await setIssue(backend(), 'b', Date.now() - 3_600_000)
    await setIssue(backend(), 'c', Date.now() + 3_600_000)
    await visit('/issues')
    for (const scheme of ['light', 'dark'] as const) {
      setColorScheme(scheme)
      const dot = (state: string) =>
        shown('[data-test-issue-state-dot]', undefined, shown(`[data-test-issue-state="${state}"]`))
      assert.strictEqual(fill(dot('open')), colorOf('var(--destructive)'), `${scheme}: open is red`)
      assert.strictEqual(
        fill(dot('regressed')),
        colorOf('var(--bd-amber)'),
        `${scheme}: regressed is amber`,
      )
      assert.strictEqual(
        fill(dot('resolved')),
        'rgba(0, 0, 0, 0)',
        `${scheme}: resolved has no fill`,
      )
      assert.strictEqual(
        getComputedStyle(dot('resolved')).borderTopColor,
        colorOf('var(--muted-foreground)'),
        `${scheme}: the ring is grey`,
      )
      const green = [colorOf('var(--bd-green)'), colorOf('var(--bd-green-text)')]
      for (const state of ['open', 'regressed', 'resolved']) {
        const cell = shown(`[data-test-issue-state="${state}"]`)
        for (const color of [
          textColor(cell),
          getComputedStyle(cell).borderTopColor,
          fill(dot(state)),
        ])
          assert.false(green.includes(color), `${scheme}: ${state} has no green`)
      }
    }
    assert.deepEqual(
      [...document.querySelectorAll('[data-test-issue-state]')]
        .map(e => e.textContent?.trim())
        .sort(),
      ['Open', 'Regressed', 'Resolved'],
    )
    await auditA11y(assert)
  })

  test('the inspector and the page of an open issue are red too', async function (assert) {
    seedIssue(backend(), 'a', 'TypeError')
    await visit(`/issues?sel=${'a'.repeat(64)}`)
    assert.strictEqual(
      textColor(shown('[data-test-inspector-badge]', 'Open')),
      colorOf('var(--destructive)'),
    )
    await visit(`/issues/${'a'.repeat(64)}`)
    const state = shown('[data-test-issue-state="open"]')
    assert.strictEqual(
      fill(shown('[data-test-issue-state-dot]', undefined, state)),
      colorOf('var(--destructive)'),
    )
  })

  test('a log message has the colour of the text, and only ERROR and WARN have a colour', async function (assert) {
    seedLogs(backend())
    await visit('/logs')
    for (const scheme of ['light', 'dark'] as const) {
      setColorScheme(scheme)
      for (const [, , text] of LOGS)
        assert.strictEqual(
          textColor(shown('main a', text)),
          colorOf('var(--foreground)'),
          `${scheme}: ${text}`,
        )
      const level = (name: string) => textColor(shown('[data-test-log-level]', name))
      assert.strictEqual(level('ERROR'), colorOf('var(--destructive)'), `${scheme}: ERROR is red`)
      assert.strictEqual(level('WARN'), colorOf('var(--bd-amber-text)'), `${scheme}: WARN is amber`)
      assert.strictEqual(
        level('INFO'),
        colorOf('var(--muted-foreground)'),
        `${scheme}: INFO is grey`,
      )
    }
    await auditA11y(assert)
  })

  test('a duration changes to seconds from 1,000 ms, and 8 px are between the dot and the service', async function (assert) {
    const start = Date.now() - 60_000
    backend().observe.ingestTraces({
      resourceSpans: [
        {
          resource,
          scopeSpans: [
            {
              spans: [
                ['a', 'GET /slow', 1460],
                ['b', 'GET /fast', 90],
              ].map(([id, name, ms]) => ({
                traceId: String(id).repeat(32),
                spanId: String(id).repeat(16),
                name: String(name),
                startTimeUnixNano: at(start),
                endTimeUnixNano: at(start + Number(ms)),
              })),
            },
          ],
        },
      ],
    })
    await visit('/traces')
    const text = shown('main [role="grid"]').textContent ?? ''
    assert.true(text.includes('1.46 s'), 'seconds from 1,000 ms')
    assert.true(text.includes('90 ms'), 'milliseconds below')
    assert.false(/\d\.\d ms/.test(text), 'no tenth of a millisecond')
    const service = shown('[data-test-service]')
    // The test container scales the app by one half, so the boxes are in proportion to the dot.
    const dot = shown('.bd-svc-dot', undefined, service).getBoundingClientRect()
    const gap = textBox(service).left - dot.right
    assert.strictEqual(Math.round((gap / dot.width) * 8), 8, 'the gap is as wide as the 8 px dot')
    assert.strictEqual(getComputedStyle(shown('.bd-svc-dot', undefined, service)).width, '8px')
  })
})
