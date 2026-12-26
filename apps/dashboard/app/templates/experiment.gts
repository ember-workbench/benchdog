import type { TOC } from '@ember/component/template-only'
import type { Experiment } from '@benchdog-ts/core'

import ExperimentResults from '../components/experiment-results.gts'
import ExperimentSummary from '../components/experiment-summary.gts'
import PageToolbar from '../components/page-toolbar.gts'
import type { ExperimentResults as Results } from '../services/api.ts'

const list = (items: string[]) => items.join(', ')

/**
 * The experiment page: the toolbar, the cards of the inspector (the console workspace PRD,
 * WI-13), and the full results grid.
 */
const ExperimentPage: TOC<{ Args: { model: { experiment: Experiment; results: Results } } }> = <template>
  <PageToolbar @title={{@model.experiment.key}} class="bd-mono-title">
    <:sub>· <span class="bd-mono">{{@model.experiment.flag}}</span>: {{@model.experiment.control}} against {{list @model.experiment.treatments}} · {{@model.experiment.status}}</:sub>
  </PageToolbar>
  {{#if @model.experiment.stoppedReason}}
    <p data-test-stopped>{{@model.experiment.stoppedReason}}</p>
  {{/if}}
  <ExperimentSummary @experiment={{@model.experiment}} @results={{@model.results}} />
  <ExperimentResults @experiment={{@model.experiment}} @results={{@model.results}} />
</template>

export default ExperimentPage
