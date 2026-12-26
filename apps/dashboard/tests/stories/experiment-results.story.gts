import type { PlayContext } from '@jig-ts/harnessed'
import type { Experiment } from '@benchdog-ts/core'

import ExperimentResults from 'benchdog-dashboard/components/experiment-results'
import type { ExperimentResults as Results } from 'benchdog-dashboard/services/api'
import { ExperimentResultsHarness } from '../harnesses/observe.ts'

const comparison = (control: number, treatment: number, extra: object) => ({
  variant: 'blue',
  control: { n: 1200, mean: control },
  treatment: { n: 1180, mean: treatment },
  ready: true,
  effect: treatment - control,
  interval: [treatment - control - 0.01, treatment - control + 0.01] as [number, number],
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
  primary: { id: 'checkout', event: 'checkout.completed', aggregate: 'conversion', windowDays: 7, direction: 'increase' },
  guardrails: [{ id: 'errors', event: 'error.shown', aggregate: 'count', windowDays: 7, direction: 'decrease' }],
  minimumEffect: 0.02,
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
    { id: 'checkout', role: 'primary', comparisons: [comparison(0.12, 0.15, {})] },
    { id: 'errors', role: 'guardrail', comparisons: [comparison(0.02, 0.02, { significant: false, p: 0.9 })] },
  ],
}

export const story = {
  name: 'Observe/Experiment results',
  parameters: { order: 4 },
  harness: ExperimentResultsHarness,
  play: async ({ env }: PlayContext<ExperimentResultsHarness>) => {
    const view = new ExperimentResultsHarness(env)
    await view.units().should.equal('Units: blue: 1180, control: 1200')
    await view.hasMismatch().should.be.false()
    await view
      .rows()
      .should.eql([
        'Primary checkout blue 12.00% 15.00% +3.00 points 2.00 to 4.00 points < 0.001 Better',
        'Guardrail errors blue 0.02 0.02 0.00 per actor -0.01 to 0.01 per actor 0.900 No clear effect',
      ])
  },
}

export const template = <template><ExperimentResults @experiment={{experiment}} @results={{results}} /></template>
