import { module, test } from 'qunit'
import type { Experiment } from '@benchdog-ts/core'

import {
  experimentState,
  liftOf,
  meanText,
  minimumText,
  primaryOf,
  signed,
} from 'benchdog-dashboard/experiment-state'
import type { ExperimentResults, ResultComparison } from 'benchdog-dashboard/services/api'

const NOW = Date.parse('2026-12-07T14:00:00Z')
const DAY = 86_400_000

const experiment = (status: Experiment['status'], startedAt?: string): Experiment => ({
  key: 'blue-button',
  flag: 'checkout-button',
  control: 'control',
  treatments: ['blue', 'green'],
  primary: {
    id: 'checkout',
    event: 'checkout',
    aggregate: 'count',
    windowDays: 7,
    direction: 'increase',
  },
  guardrails: [],
  minimumEffect: 0.02,
  status,
  ...(startedAt ? { startedAt } : {}),
})

const comparison = (
  variant: string,
  effect: number,
  significant: boolean,
  ready = true,
): ResultComparison => ({
  variant,
  control: { n: 10, mean: 1 },
  treatment: { n: 10, mean: 1 + effect },
  ready,
  effect,
  interval: [effect - 0.1, effect + 0.1],
  p: significant ? 0.01 : 0.5,
  significant,
  harmful: false,
})

const results = (...comparisons: ResultComparison[]): ExperimentResults => ({
  key: 'blue-button',
  status: 'running',
  from: '',
  to: '',
  arms: {},
  srm: { p: 1, mismatch: false },
  metrics: [{ id: 'checkout', role: 'primary', comparisons }],
})

// The console workspace PRD, WI-13: the status badge and the lift of an experiment.
module('Unit | experiment state', function () {
  test('a draft and a stopped experiment show their status', function (assert) {
    assert.deepEqual(experimentState(experiment('draft'), undefined, NOW), {
      label: 'Draft',
      tone: 'off',
    })
    assert.deepEqual(experimentState(experiment('stopped'), undefined, NOW), {
      label: 'Stopped',
      tone: 'off',
    })
  })

  test('a running experiment shows its day, or Significant when a treatment wins', function (assert) {
    const started = new Date(NOW - 3.5 * DAY).toISOString()
    const e = experiment('running', started)
    assert.deepEqual(experimentState(e, undefined, NOW), { label: 'Running · day 4', tone: 'info' })
    assert.deepEqual(experimentState(experiment('running'), undefined, NOW), {
      label: 'Running',
      tone: 'info',
    })
    assert.deepEqual(
      experimentState(
        e,
        results(comparison('blue', 0.3, false), comparison('green', 0.2, true)),
        NOW,
      ),
      { label: 'Significant', tone: 'on' },
    )
    // A significant effect in the bad direction is not a win.
    assert.strictEqual(
      experimentState(e, results(comparison('blue', -0.3, true)), NOW).label,
      'Running · day 4',
    )
  })

  test('the primary comparison is the winner, else the first treatment', function (assert) {
    assert.strictEqual(
      primaryOf(results(comparison('blue', 0.3, false), comparison('green', 0.2, true)))?.variant,
      'green',
    )
    assert.strictEqual(
      primaryOf(results(comparison('blue', 0.3, false), comparison('green', 0.2, false)))?.variant,
      'blue',
    )
    assert.strictEqual(primaryOf(undefined), undefined)
  })

  test('the lift is the effect of the primary metric with its sign, or a dash', function (assert) {
    const { primary } = experiment('running')
    assert.strictEqual(liftOf(results(comparison('blue', 5.1, false)), primary), '+5.10 per actor')
    assert.strictEqual(
      liftOf(results(comparison('blue', -0.25, false)), primary),
      '-0.25 per actor',
    )
    assert.strictEqual(liftOf(results(comparison('blue', 0, false, false)), primary), '—')
    assert.strictEqual(liftOf(undefined, primary), '—')
  })

  test('each number of an experiment has the unit of its metric', function (assert) {
    const conversion = { aggregate: 'conversion' } as const
    assert.strictEqual(signed(0.025, conversion), '+2.50 points')
    assert.strictEqual(signed(-0.004, conversion), '-0.40 points')
    assert.strictEqual(signed(3, { aggregate: 'sum' }), '+3.00 per actor')
    assert.strictEqual(meanText(0.1234, conversion), '12.34%')
    assert.strictEqual(meanText(1.5, { aggregate: 'count' }), '1.50')
    const e = experiment('running')
    assert.strictEqual(minimumText(e), '0.02 per actor')
    assert.strictEqual(
      minimumText({ minimumEffect: 0.0005, primary: { ...e.primary, ...conversion } }),
      '0.05 points',
    )
  })
})
