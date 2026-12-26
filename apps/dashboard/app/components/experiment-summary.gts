import type { TOC } from '@ember/component/template-only'
import type { Experiment } from '@benchdog-ts/core'

import { metricsOf, signed } from '../experiment-state.ts'
import type { ExperimentResults, ResultComparison } from '../services/api.ts'

interface LiftRow {
  metric: string
  role: string
  ready: boolean
  value: string
  /** The x of the low end, the effect and the high end in a box of 100, with 0 at 50. */
  low: string
  mid: string
  high: string
  /** `OK` or `Harmful` for a guardrail, else `''`. */
  guard: string
}

const x = (v: number, scale: number) => (50 + (45 * v) / scale).toFixed(1)

/** A row for each metric and treatment. Each row has its own scale: the metrics have no common unit. */
function liftRows(e: Experiment, results: ExperimentResults): LiftRow[] {
  const many = e.treatments.length > 1
  const metrics = metricsOf(e)
  return results.metrics.flatMap(m =>
    m.comparisons.map((c: ResultComparison) => {
      const scale = Math.max(Math.abs(c.interval[0]), Math.abs(c.interval[1]), Math.abs(c.effect)) || 1
      return {
        metric: m.id,
        role: many ? `${m.role} · ${c.variant}` : m.role,
        ready: c.ready,
        value: c.ready ? signed(c.effect, metrics.get(m.id) ?? e.primary) : 'Not enough data',
        low: x(c.interval[0], scale),
        mid: x(c.effect, scale),
        high: x(c.interval[1], scale),
        guard: m.role === 'guardrail' ? (c.harmful ? 'Harmful' : 'OK') : '',
      }
    }),
  )
}

const exposures = (r: ExperimentResults) => Object.values(r.arms).reduce((sum, n) => sum + n, 0)
const level = (e: Experiment) => Math.round((1 - (e.alpha ?? 0.05)) * 100)

const Lift: TOC<{ Args: { row: LiftRow } }> = <template>
  <li class="bd-lift-row">
    <span class="bd-lift-name"><strong>{{@row.metric}}</strong> <span class="bd-muted">{{@row.role}}</span></span>
    {{#if @row.ready}}
      <svg class="bd-lift-plot" viewBox="0 0 100 12" preserveAspectRatio="none" aria-hidden="true">
        <line class="bd-lift-zero" x1="50" x2="50" y1="2" y2="10" vector-effect="non-scaling-stroke" />
        <line class="bd-lift-interval" x1={{@row.low}} x2={{@row.high}} y1="6" y2="6" vector-effect="non-scaling-stroke" />
        <line class="bd-lift-dot" x1={{@row.mid}} x2={{@row.mid}} y1="3" y2="9" vector-effect="non-scaling-stroke" />
      </svg>
    {{else}}
      <span></span>
    {{/if}}
    <span class="bd-lift" data-sign={{@row.value}}>{{@row.value}}</span>
    {{#if @row.guard}}
      <span class="bd-status-badge" data-tone={{if (eq @row.guard "OK") "on" "error"}}>{{@row.guard}}</span>
    {{/if}}
  </li>
</template>

/**
 * The results of an experiment as the cards of the board (the console workspace PRD, WI-13): the
 * exposures, the sample ratio check (a mismatch shows in red), and the effect of each metric with its always-valid interval.
 * The effect is a difference of means, so each row has its own scale. The experiment page also
 * shows the full grid (`<ExperimentResults>`).
 */
const ExperimentSummary: TOC<{
  Element: HTMLElement
  Args: { experiment: Experiment; results: ExperimentResults }
}> = <template>
  <section class="bd-experiment-summary" aria-label="Experiment summary" ...attributes>
    <div class="bd-stat-cards">
      <p class="bd-stat-card" data-test-exposures><span class="bd-stat-label">Exposures</span> <strong>{{exposures @results}}</strong></p>
      <p class="bd-stat-card" data-tone={{if @results.srm.mismatch "error"}} title={{if @results.srm.mismatch "The exposures do not match the planned split. Do not trust these results."}} data-test-sample-ratio>
        <span class="bd-stat-label">Sample ratio</span>
        <strong>{{if @results.srm.mismatch "Mismatch" "OK"}}</strong>
      </p>
    </div>
    <h3 class="bd-inspector-heading">Effect with the {{level @experiment}}% always-valid interval</h3>
    <ul class="bd-lift-rows" data-test-lift>
      {{#each (liftRows @experiment @results) as |row|}}
        <Lift @row={{row}} />
      {{/each}}
    </ul>
  </section>
</template>

const eq = (a: unknown, b: unknown) => a === b

export default ExperimentSummary
