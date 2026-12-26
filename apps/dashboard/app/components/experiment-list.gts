import { hash } from '@ember/helper'
import { LinkTo } from '@ember/routing'
import type { TOC } from '@ember/component/template-only'
import type { Experiment } from '@benchdog-ts/core'

import { experimentState, liftOf } from '../experiment-state.ts'
import type { ExperimentResults } from '../services/api.ts'
import DataGrid from './data-grid.gts'

type Results = Record<string, ExperimentResults>

const flag = (e: Experiment) => e.flag
const primary = (e: Experiment) => e.primary.id
const experimentKey = (e: Experiment) => e.key
const liftBy = (results: Results | undefined) => (e: Experiment) => liftOf(results?.[e.key], e.primary)
const stateBy = (results: Results | undefined) => (e: Experiment) => experimentState(e, results?.[e.key]).label
const badgeTone = (e: Experiment, results: Results | undefined) => experimentState(e, results?.[e.key]).tone

/**
 * The experiments: the key (a link that selects it), the flag, the primary metric, the lift so
 * far and the status badge (the console workspace PRD, WI-13). The Experiments page and the New
 * experiment page show it. `@results` has the results by key; with none, the lift is `—`.
 */
const ExperimentList: TOC<{
  Element: HTMLElement
  Args: {
    experiments: Experiment[]
    results?: Results
    /** The key of the experiment in the inspector, or `''`. */
    selected?: string
    onSelect?: (key: string) => void
  }
}> = <template>
  <section class="bd-card" role="region" aria-label="Experiments" ...attributes>
    <DataGrid
      @label="Experiments"
      @rows={{@experiments}}
      @rowId={{experimentKey}}
      @onRowActivate={{@onSelect}}
      @rowTone={{toneOf @selected}}
      as |g|
    >
      {{! The key: a link that selects the experiment (FR-1, FR-2 of the console PRD). }}
      <g.Column @id="experiment" @at="title" @label="Experiment" @value={{experimentKey}} @sortable={{true}} @flex={{2}} @minSize={{176}}>
        <:cell as |c|><LinkTo @route="experiments" @query={{hash sel=c.data.key}} class="bd-mono">{{c.data.key}}</LinkTo></:cell>
      </g.Column>
      <g.Column @id="flag" @label="Flag" @value={{flag}} @sortable={{true}} @flex={{2}} @minSize={{144}} @cellKind="cheap">
        <:cell as |c|><span class="bd-mono">{{c.text}}</span></:cell>
      </g.Column>
      <g.Column @id="primary" @at="meta" @label="Primary metric" @value={{primary}} @sortable={{true}} @flex={{2}} @minSize={{144}} />
      <g.Column @id="lift" @at="end" @label="Lift so far" @value={{liftBy @results}} @sortable={{true}} @minSize={{136}} @cellKind="cheap">
        <:cell as |c|><span class="bd-lift" data-sign={{c.text}}>{{c.text}}</span></:cell>
      </g.Column>
      <g.Column @id="status" @at="sub" @label="Status" @value={{stateBy @results}} @sortable={{true}} @minSize={{144}}>
        <:cell as |c|><span class="bd-status-badge" data-tone={{badgeTone c.data @results}}>{{c.text}}</span></:cell>
      </g.Column>
    </DataGrid>
  </section>
</template>

/** `selected` for the row of the experiment in the inspector. */
const toneOf = (selected: string | undefined) => (e: Experiment) =>
  selected && e.key === selected ? 'selected' : undefined

export default ExperimentList
