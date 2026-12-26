import Component from '@glimmer/component'
import { Alert } from '@ember-joinery/ember'
import type { Experiment, Metric } from '@benchdog-ts/core'

import { differenceText, meanText, metricsOf, signed } from '../experiment-state.ts'
import type { ExperimentResults as Results, ResultComparison } from '../services/api.ts'
import DataGrid from './data-grid.gts'

/** The value of a cell with no number: it shows no text. */
const NONE = Number.NEGATIVE_INFINITY
const pValue = (p: unknown) => (p === NONE ? '' : (p as number) < 0.001 ? '< 0.001' : (p as number).toFixed(3))

/** The low end of an interval. The high end has the unit. */
const intervalEnd = (n: number, metric: Pick<Metric, 'aggregate'>) =>
  (metric.aggregate === 'conversion' ? n * 100 : n).toFixed(2)

function verdict(role: string, c: ResultComparison): string {
  if (!c.ready) return 'Not enough data'
  if (c.harmful) return 'Harmful'
  if (!c.significant) return 'No clear effect'
  return role === 'primary' ? (c.effect > 0 ? 'Better' : 'Worse') : 'Changed'
}

interface ResultRow {
  role: string
  metric: string
  variant: string
  control: number
  treatment: number
  effect: number
  /** The low end of the interval: the interval column sorts on it. */
  low: number
  /** The text of the numbers, with the unit of the metric. */
  controlText: string
  treatmentText: string
  effectText: string
  interval: string
  p: number
  verdict: string
}

const metric = (r: ResultRow) => `${r.role} ${r.metric}`
const variant = (r: ResultRow) => r.variant
const control = (r: ResultRow) => r.control
const treatment = (r: ResultRow) => r.treatment
const effect = (r: ResultRow) => r.effect
/** The interval column sorts on its low end. */
const low = (r: ResultRow) => r.low
const pOf = (r: ResultRow) => r.p
const verdictOf = (r: ResultRow) => r.verdict

/**
 * The results of an experiment: a row for each metric and treatment, with the effect, its
 * always-valid interval and p-value, and a verdict. A sample ratio mismatch shows an alert.
 */
export default class ExperimentResults extends Component<{ Element: HTMLDivElement; Args: { experiment: Experiment; results: Results } }> {
  get rows(): ResultRow[] {
    const { experiment, results } = this.args
    const metrics = metricsOf(experiment)
    return results.metrics.flatMap(m => {
      const metric = metrics.get(m.id) ?? experiment.primary
      return m.comparisons.map(c => ({
        role: m.role === 'primary' ? 'Primary' : 'Guardrail',
        metric: m.id,
        variant: c.variant,
        control: c.control.mean,
        treatment: c.treatment.mean,
        controlText: meanText(c.control.mean, metric),
        treatmentText: meanText(c.treatment.mean, metric),
        // A comparison that is not ready has no effect, interval or p: NONE, the lowest value.
        effect: c.ready ? c.effect : NONE,
        low: c.ready ? c.interval[0] : NONE,
        effectText: c.ready ? signed(c.effect, metric) : '',
        interval: c.ready
          ? `${intervalEnd(c.interval[0], metric)} to ${differenceText(c.interval[1], metric)}`
          : '',
        p: c.ready ? c.p : NONE,
        verdict: verdict(m.role, c),
      }))
    })
  }

  get arms() {
    return Object.entries(this.args.results.arms).map(([variant, n]) => `${variant}: ${n}`).join(', ')
  }

  <template>
    <div class="bd-experiment-results" role="region" aria-label="Experiment results" ...attributes>
      {{#if @results.srm.mismatch}}
        <Alert @variant="destructive" as |a|>
          <a.Title>Sample ratio mismatch</a.Title>
          <a.Description>The exposures do not match the planned split. Do not trust these results: check the assignment and the logging.</a.Description>
        </Alert>
      {{/if}}
      <p class="bd-muted">Units: {{this.arms}}</p>
      <DataGrid @label="Metrics" @rows={{this.rows}} as |g|>
        <g.Column @id="metric" @at="title" @label="Metric" @value={{metric}} @sortable={{true}} @flex={{2}} @minSize={{176}}>
          <:cell as |c|><span>{{c.data.role}} <span class="bd-mono">{{c.data.metric}}</span></span></:cell>
        </g.Column>
        <g.Column @id="variant" @at="fact" @label="Variant" @value={{variant}} @sortable={{true}} @cellKind="cheap">
          <:cell as |c|><span class="bd-mono">{{c.text}}</span></:cell>
        </g.Column>
        <g.Column @id="control" @at="fact" @label="Control" @value={{control}} @sortable={{true}} @align="end">
          <:cell as |c|>{{c.data.controlText}}</:cell>
        </g.Column>
        <g.Column @id="treatment" @at="fact" @label="Treatment" @value={{treatment}} @sortable={{true}} @align="end" @minSize={{104}}>
          <:cell as |c|>{{c.data.treatmentText}}</:cell>
        </g.Column>
        <g.Column @id="effect" @at="end" @label="Effect" @value={{effect}} @sortable={{true}} @align="end" @minSize={{136}}>
          <:cell as |c|>{{c.data.effectText}}</:cell>
        </g.Column>
        <g.Column @id="interval" @at="fact" @label="Interval" @value={{low}} @sortable={{true}} @flex={{2}} @minSize={{184}}>
          <:cell as |c|>{{c.data.interval}}</:cell>
        </g.Column>
        <g.Column @id="p" @at="fact" @label="p" @value={{pOf}} @format={{pValue}} @sortable={{true}} @align="end" @minSize={{72}} />
        <g.Column @id="verdict" @at="sub" @label="Verdict" @value={{verdictOf}} @sortable={{true}} @minSize={{136}} />
      </DataGrid>
    </div>
  </template>
}
