import Component from '@glimmer/component'
import { tracked } from '@glimmer/tracking'
import { service } from '@ember/service'
import type RouterService from '@ember/routing/router-service'
import { Form } from '@ember-formwright/ember'
import { Alert } from '@ember-joinery/ember'
import type { Experiment } from '@benchdog-ts/core'

import ExperimentList from '../components/experiment-list.gts'
import KeyHints, { LIST_KEYS } from '../components/key-hints.gts'
import ListInspector from '../components/list-inspector.gts'
import MetricRowsControl from '../components/metric-rows-control.gts'
import PageToolbar from '../components/page-toolbar.gts'
import { ExperimentDraft, validateExperiment } from '../observe.ts'
import type ApiService from '../services/api.ts'
import type { ExperimentResults } from '../services/api.ts'
import type SessionService from '../services/session.ts'

/** The form has no open page, so ↵ is not a key here. */
const NEW_KEYS = LIST_KEYS.filter(k => k.does !== 'opens')
const keys = (experiments: Experiment[] | null) => (experiments ?? []).map(e => e.key)

/**
 * The list of experiments, with the New experiment form in the inspector (the console workspace
 * PRD, FR-6). A selection goes to the Experiments page with that experiment in the inspector.
 */
export default class NewExperimentPage extends Component<{
  Args: { model: { experiments: Experiment[] | null; results: Record<string, ExperimentResults> } }
}> {
  @service declare api: ApiService
  @service declare session: SessionService
  @service declare router: RouterService
  @tracked error = ''
  model = new ExperimentDraft()

  create = async (m: ExperimentDraft) => {
    this.error = ''
    try {
      const experiment = await this.api.putExperiment(this.session.environment, m.toExperiment(), m.reason)
      this.router.transitionTo('experiment', experiment.key)
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e)
    }
  }

  select = (key: string) => {
    void this.router.transitionTo('experiments', { queryParams: { sel: key } })
  }

  close = () => {
    void this.router.transitionTo('experiments')
  }

  <template>
    <ListInspector
      @label="New experiment"
      @selected="new"
      @ids={{keys @model.experiments}}
      @onSelect={{this.select}}
      @onClose={{this.close}}
    >
      <:list>
        <PageToolbar @title="Experiments" @sub="a variant flag, a primary metric and guardrails · the results are valid at each look" />
        {{#if @model.experiments.length}}
          <ExperimentList @experiments={{@model.experiments}} @results={{@model.results}} @onSelect={{this.select}} />
        {{else}}
          <p class="bd-muted bd-list-empty" data-test-no-experiments>No experiments yet.</p>
        {{/if}}
        <KeyHints @keys={{NEW_KEYS}} />
      </:list>
      <:pane as |pane|>
        <pane.Header>
          <pane.Title>New experiment</pane.Title>
        </pane.Header>
        <pane.Body class="bd-inspector-body">
          <p class="bd-subtitle">Compare the variations of a flag in {{this.session.environment}}. The SDKs log the exposures.</p>
          {{#if this.error}}
            <Alert @variant="destructive" data-test-error as |a|><a.Description>{{this.error}}</a.Description></Alert>
          {{/if}}
          <Form @model={{this.model}} @name="new-experiment" @validator={{validateExperiment}} @onSubmit={{this.create}} as |f|>
        <f.Field @for="key" @label="Key" @placeholder="blue-button" />
        <f.Field @for="flag" @label="Flag" @placeholder="checkout-button" @hint="A flag with a variation for each arm." />
        <f.Field @for="control" @label="Control variation" @placeholder="control" />
        <f.Field @for="treatments" @label="Treatment variations" @placeholder="blue, green" @hint="Separate them with commas." />
        <f.Field @for="minimumEffect" @label="Minimum effect" @placeholder="0.02" @hint="The smallest change of the primary metric that matters, in its own unit." />
        <f.Field @for="metrics" @control={{MetricRowsControl}} @label="Metrics" @hint="The first metric is the primary metric. A harmful guardrail stops the experiment." />
        <f.Field @for="start" @control="checkbox" @label="Start now" @hint="Else the experiment is a draft." />
        <f.Field @for="reason" @label="Reason" />
        <f.Submit>Create experiment</f.Submit>
          </Form>
        </pane.Body>
      </:pane>
    </ListInspector>
  </template>
}
