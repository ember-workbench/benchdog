import type { PlayContext } from '@jig-ts/harnessed'
import type { Experiment } from '@benchdog-ts/core'

import ExperimentSummary from 'benchdog-dashboard/components/experiment-summary'
import type { ExperimentResults as Results } from 'benchdog-dashboard/services/api'
import { ExperimentSummaryHarness } from '../harnesses/observe.ts'

const comparison = (effect: number, extra: object = {}) => ({
  variant: 'blue',
  control: { n: 1200, mean: 3.84 },
  treatment: { n: 1180, mean: 3.84 + effect },
  ready: true,
  effect,
  interval: [effect - 0.05, effect + 0.05] as [number, number],
  p: 0.0004,
  significant: true,
  harmful: false,
  ...extra,
})

const experiment: Experiment = {
  key: 'blue-button',
  flag: 'checkout-button',
  control: 'control',
  treatments: ['blue'],
  primary: { id: 'revenue', event: 'order.placed', aggregate: 'sum', property: 'total', windowDays: 7, direction: 'increase' },
  guardrails: [{ id: 'errors', event: 'error.shown', aggregate: 'count', windowDays: 7, direction: 'decrease' }],
  minimumEffect: 0.05,
  status: 'running',
}

const results: Results = {
  key: 'blue-button',
  status: 'running',
  from: '2026-11-20T00:00:00.000Z',
  to: '2026-12-03T00:00:00.000Z',
  arms: { blue: 1180, control: 1200 },
  srm: { p: 0.68, mismatch: false },
  metrics: [
    { id: 'revenue', role: 'primary', comparisons: [comparison(0.16)] },
    { id: 'errors', role: 'guardrail', comparisons: [comparison(0.01, { significant: false, p: 0.9 })] },
  ],
}

// WI-13 of the console workspace PRD: the Results tab of the experiment inspector.
export const story = {
  name: 'Observe/Experiment summary',
  parameters: { order: 5 },
  harness: ExperimentSummaryHarness,
  play: async ({ env }: PlayContext<ExperimentSummaryHarness>) => {
    const view = new ExperimentSummaryHarness(env)
    await view.card('exposures').should.equal('Exposures 2380')
    await view.card('sample-ratio').should.equal('Sample ratio OK')
    await view.heading().should.equal('Effect with the 95% always-valid interval')
    await view.lifts().should.eql(['revenue primary +0.16 per actor', 'errors guardrail +0.01 per actor OK'])
  },
}

export const template = <template>
  <div style="width: 380px">
    <ExperimentSummary @experiment={{experiment}} @results={{results}} />
  </div>
</template>
