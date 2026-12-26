import { module, test } from 'qunit'
import { setupApplicationTest } from 'ember-qunit'
import { currentURL, visit } from '@ember/test-helpers'
import { ember } from '@harnessed-ts/ember'
import type { Experiment } from '@benchdog-ts/core'

import { auditA11y, setupBackend } from '../helpers.ts'
import type { Backend } from '../helpers.ts'
import { DashboardPageHarness } from '../harnesses/observe.ts'
import { ListInspectorHarness } from '../harnesses/inspector.ts'
import { WorkspaceHarness } from '../harnesses/workspace.ts'

const page = () => new DashboardPageHarness(ember())
const inspector = () => new ListInspectorHarness()
const workspace = () => new WorkspaceHarness()

const now = () => `${BigInt(Date.now() - 3_600_000) * 1_000_000n}`
const resource = {
  attributes: [{ key: 'deployment.environment.name', value: { stringValue: 'development' } }],
}
const seedBy = { actor: { id: 'seed' }, source: 'code' as const, reason: 'seed' }

/** Two events and one reject of checkout.completed, and an events file with checkout.completed. */
async function seedEvents(backend: Backend) {
  backend.observe.ingestLogs({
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
                attributes: [{ key: 'benchdog.reject', value: { stringValue: 'REQUIRED /total' } }],
              },
            ],
          },
        ],
      },
    ],
  })
  await backend.observeConfig.write(
    'development',
    {
      kind: 'events',
      events: {
        events: {
          'checkout.completed': {
            description: 'A checkout ends',
            type: 'object',
            required: ['total'],
            properties: { total: { type: 'number' } },
          },
        },
      },
    },
    seedBy,
  )
}

const metric = (id: string, event: string) =>
  ({ id, event, aggregate: 'count', windowDays: 7, direction: 'increase' }) as const

const DAY = 86_400_000

/** Two experiments: blue-button (running, day 4) and green-button (draft). */
async function seedExperiments(backend: Backend, more: Experiment['status'][] = []) {
  const experiment = (key: string, status: Experiment['status']): Experiment => ({
    key,
    flag: 'checkout-button',
    control: 'control',
    treatments: ['blue'],
    primary: metric('checkout', 'checkout.completed'),
    guardrails: [],
    minimumEffect: 0.02,
    status,
    ...(status === 'running' ? { startedAt: new Date(Date.now() - 3.5 * DAY).toISOString() } : {}),
  })
  const all = [experiment('blue-button', 'running'), experiment('green-button', 'draft')]
  more.forEach((status, i) => all.push(experiment(`more-${i + 1}`, status)))
  for (const e of all) {
    await backend.observeConfig.write('development', { kind: 'experiment', experiment: e }, seedBy)
  }
}

// The console workspace PRD (2026-12-07), WI-3: the PRODUCT pages in the inspector.
module('Acceptance | console workspace | product', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)

  test('Events: a click on an event shows its counts, its schema and its rejects', async function (assert) {
    await seedEvents(backend())
    await visit('/events')
    await inspector().isOpen().should.be.false()
    await page().hasText('upload-events').should.be.true()

    await page().events().select('checkout.completed')
    await inspector().isOpen().should.be.true()
    await inspector().label().should.equal('Event')
    await inspector().title().should.equal('checkout.completed')
    assert.strictEqual(currentURL(), '/events?sel=checkout.completed')
    await inspector()
      .textOf('event-facts')
      .should.equal('Count2 SchemaIn the file DescriptionA checkout ends Requiredtotal')
    await inspector().selectTab('Events file')
    await inspector().textOf('event-schema').should.contain('total')
    await inspector().textOf('event-rejects').should.equal('REQUIRED /total 1')
    await auditA11y(assert)

    await visit('/events?sel=cart.viewed')
    await inspector().title().should.equal('cart.viewed')
    await inspector().textOf('event-facts').should.equal('Count1 SchemaNot in the file')
    await inspector().selectTab('Events file')
    await inspector().textOf('event-rejects').should.equal('No rejected events.')

    await inspector().press('Escape')
    assert.strictEqual(currentURL(), '/events?tab=file')
  })

  test('Experiments: a click on an experiment shows its results, and the open link goes to its page', async function (assert) {
    await seedExperiments(backend())
    await visit('/experiments')
    await inspector().isOpen().should.be.false()

    await page().experiments().select('blue-button')
    await inspector().label().should.equal('Experiment')
    await inspector().title().should.equal('blue-button')
    assert.strictEqual(currentURL(), '/experiments?sel=blue-button')
    await inspector().textOf('exposures').should.equal('Exposures 0')
    await auditA11y(assert)

    await visit('/experiments?sel=green-button')
    await inspector().title().should.equal('green-button')
    await inspector().clickInPane('Open as page ↵')
    assert.strictEqual(currentURL(), '/experiments/green-button')
    await page().heading().should.equal('green-button')
  })

  test('FR-6: New experiment shows its form in the inspector beside the list', async function (assert) {
    await seedExperiments(backend())
    await visit('/experiments')
    await page().follow('New experiment')
    assert.strictEqual(currentURL(), '/experiments/new')
    await inspector().isOpen().should.be.true()
    await inspector().title().should.equal('New experiment')
    await inspector().listShows().should.be.true()
    await page()
      .experiments()
      .rows()
      .should.eql([
        'blue-button checkout-button checkout — Running · day 4',
        'green-button checkout-button checkout — Draft',
      ])
    await auditA11y(assert)

    await inspector().press('Escape')
    assert.strictEqual(currentURL(), '/experiments')

    await visit('/experiments/new')
    await page().experiments().select('green-button')
    assert.strictEqual(currentURL(), '/experiments?sel=green-button')
    await inspector().title().should.equal('green-button')
  })

  // WI-13: the PRODUCT pages to their boards (A-P1-Events, A-P2-Experiments).
  test('WI-13 Events: chips with counts, a 7-day sparkline, and the Properties and Events file tabs', async function (assert) {
    await seedEvents(backend())
    await visit('/events')
    await workspace().toolbarTitle().should.equal('Events')
    await workspace().chips().should.eql(['[All · 2]', 'Not in the file · 1', 'Rejected · 1'])
    const sparklines = await page().events().sparklines()
    assert.strictEqual(sparklines.length, 2)
    assert.true(
      sparklines.every(l => /^Last 7 days: (\d+, ){6}\d+$/.test(l)),
      sparklines.join(' | '),
    )
    await workspace().keyHints().should.equal('J K move · ↵ open · Esc close inspector')

    await workspace().type('nothing')
    await page().hasText('no-match').should.be.true()
    await workspace().type('')
    await workspace().chip('Not in the file · 1')
    assert.strictEqual(currentURL(), '/events?chip=missing')
    await page().events().events().should.eql(['cart.viewed 1 — Not in the file'])
    await workspace().chip('Rejected · 1')
    await page().events().events().should.eql(['checkout.completed 2 — In the file'])
    await workspace().chip('All · 2')
    await workspace().type('cart')
    await page().events().events().should.eql(['cart.viewed 1 — Not in the file'])

    await visit('/events?sel=checkout.completed')
    await inspector().tabs().should.eql(['[Properties]', 'Events file'])
    await inspector()
      .imageOf('event-days')
      .should.match(/^Count per day: (\d+, ){6}\d+$/)
    await inspector().textOf('event-properties').should.equal('totalnumber · required')
    await inspector().textOf('events-file').should.contain('1 rejected event in 7 days')
    await auditA11y(assert)

    await inspector().selectTab('Events file')
    assert.strictEqual(currentURL(), '/events?sel=checkout.completed&tab=file')
    await inspector().textOf('event-schema').should.contain('total')
  })

  test('WI-13 Experiments: status chips, Lift so far, the badge, and the Results, Setup and History tabs', async function (assert) {
    await seedExperiments(backend(), ['stopped'])
    // The stop checks the experiment against the flag, so the flag must exist.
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
    await visit('/experiments')
    await workspace().chips().should.eql(['Running · 1', 'Draft · 1', 'Stopped · 1'])
    await page()
      .experiments()
      .rows()
      .should.eql([
        'blue-button checkout-button checkout — Running · day 4',
        'green-button checkout-button checkout — Draft',
        'more-1 checkout-button checkout — Stopped',
      ])
    await workspace().chip('Draft · 1')
    assert.strictEqual(currentURL(), '/experiments?chip=draft')
    await page().experiments().rows().should.eql(['green-button checkout-button checkout — Draft'])

    await visit('/experiments?sel=blue-button')
    await inspector().badge().should.equal('Running · day 4')
    await inspector().tabs().should.eql(['[Results]', 'Setup', 'History'])
    await inspector().textOf('exposures').should.equal('Exposures 0')
    await inspector().textOf('sample-ratio').should.equal('Sample ratio OK')
    await inspector().textOf('lift').should.contain('checkout primary Not enough data')
    await auditA11y(assert)

    await inspector().selectTab('Setup')
    await inspector()
      .textOf('experiment-facts')
      .should.equal(
        'Flagcheckout-button Controlcontrol Treatmentsblue Primary metriccheckout Minimum effect0.02 per actor',
      )
    await inspector().selectTab('History')
    await inspector().textOf('experiment-history').should.contain('seed')

    await inspector().selectTab('Results')
    await page().fill('Reason for the stop', 'The test ends')
    await inspector().clickInPane('Stop')
    await page().requestError().should.equal('')
    await inspector().badge().should.equal('Stopped')
    await page()
      .experiments()
      .rows()
      .should.contain('blue-button checkout-button checkout — Stopped')
  })

  test('the reason for a stop does not go to another experiment', async function (assert) {
    await seedExperiments(backend(), ['running'])
    await visit('/experiments?sel=blue-button')
    await page().fill('Reason for the stop', 'The test ends')
    await visit('/experiments?sel=more-1')
    await inspector().title().should.equal('more-1')
    assert.dom('[aria-label="Reason for the stop"]').hasValue('')
  })

  test('WI-13 the experiment page and New experiment use the toolbar', async function () {
    await seedExperiments(backend())
    await visit('/experiments/blue-button')
    await workspace().toolbarTitle().should.equal('blue-button')
    await page().textOf('exposures').should.equal('Exposures 0')
    await visit('/experiments/new')
    await workspace().toolbarTitle().should.equal('Experiments')
  })
})
