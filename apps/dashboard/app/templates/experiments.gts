import type { TOC } from '@ember/component/template-only'
import Component from '@glimmer/component'
import { tracked } from '@glimmer/tracking'
import { on } from '@ember/modifier'
import { service } from '@ember/service'
import type Owner from '@ember/owner'
import type RouterService from '@ember/routing/router-service'
import { LinkTo } from '@ember/routing'
import { waitForPromise } from '@ember/test-waiters'
import { Alert, Button, Input, buttonClasses } from '@ember-joinery/ember'
import type { Experiment } from '@benchdog-ts/core'

import ExperimentHistory from '../components/experiment-history.gts'
import ExperimentList from '../components/experiment-list.gts'
import ExperimentSummary from '../components/experiment-summary.gts'
import KeyHints, { LIST_KEYS } from '../components/key-hints.gts'
import ListInspector from '../components/list-inspector.gts'
import PageToolbar from '../components/page-toolbar.gts'
import QueryBar from '../components/query-bar.gts'
import type ExperimentsController from '../controllers/experiments.ts'
import { experimentState, minimumText, primaryOf } from '../experiment-state.ts'
import type ApiService from '../services/api.ts'
import type { ExperimentResults as Results } from '../services/api.ts'
import type SessionService from '../services/session.ts'

const keys = (experiments: Experiment[]) => experiments.map(e => e.key)
const find = (experiments: Experiment[] | null, key: string) => experiments?.find(e => e.key === key)
const list = (items: string[]) => items.join(', ')
const one = (key: string) => [key]
const eq = (a: unknown, b: unknown) => a === b
const resultsOf = (results: Record<string, Results>, key: string) => results[key]
const stateOf = (e: Experiment, results: Record<string, Results>) => experimentState(e, results[e.key])
const shipClass = buttonClasses({ size: 'sm' })
const TABS = [
  { id: 'results', label: 'Results' },
  { id: 'setup', label: 'Setup' },
  { id: 'history', label: 'History' },
]

/** The treatment to ship: the winner of the primary metric, when the experiment is Significant. */
const shipVariant = (e: Experiment, results: Record<string, Results>) =>
  stateOf(e, results).label === 'Significant' ? primaryOf(results[e.key], e.primary.direction)?.variant : undefined

/**
 * The results of a draft. The list loads the results of the other experiments, so only a draft
 * needs a request on its selection (console PRD, NFR-3). An `{{#each}}` on the key makes a new
 * one for each selection.
 */
class SelectedResults extends Component<{ Args: { experiment: Experiment } }> {
  @service declare api: ApiService
  @service declare session: SessionService
  @tracked results: Results | null = null
  @tracked error = ''

  constructor(owner: Owner, args: { experiment: Experiment }) {
    super(owner, args)
    void waitForPromise(
      this.api.experimentResults(this.session.environment, args.experiment.key).then(
        results => (this.results = results),
        (e: unknown) => (this.error = e instanceof Error ? e.message : String(e)),
      ),
    )
  }

  <template>
    {{#if this.results}}
      <ExperimentSummary @experiment={{@experiment}} @results={{this.results}} />
    {{else if this.error}}
      <Alert @variant="destructive" data-test-error as |a|><a.Description>{{this.error}}</a.Description></Alert>
    {{else}}
      <p class="bd-muted">Loading the results…</p>
    {{/if}}
  </template>
}

/** Stops a running experiment through `PUT /observe/experiments/:key`, with a reason for the audit log. */
class StopExperiment extends Component<{ Args: { experiment: Experiment } }> {
  @service declare api: ApiService
  @service declare session: SessionService
  @service declare router: RouterService
  @tracked reason = ''
  @tracked error = ''

  setReason = (event: Event) => {
    this.reason = (event.target as HTMLInputElement).value
  }

  stop = async () => {
    const reason = this.reason.trim()
    if (!reason) {
      this.error = 'Say why you stop the experiment. It goes in the audit log.'
      return
    }
    this.error = ''
    try {
      const experiment = { ...this.args.experiment, status: 'stopped' as const, stoppedReason: reason }
      await this.api.putExperiment(this.session.environment, experiment, reason)
      await this.router.refresh()
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e)
    }
  }

  <template>
    <Input
      class="bd-stop-reason"
      aria-label="Reason for the stop"
      placeholder="Reason for the stop"
      value={{this.reason}}
      {{on "input" this.setReason}}
    />
    <Button @variant="outline" @size="sm" {{on "click" this.stop}}>Stop</Button>
    {{#if this.error}}
      <Alert @variant="destructive" class="bd-stop-error" data-test-error as |a|><a.Description>{{this.error}}</a.Description></Alert>
    {{/if}}
  </template>
}

const Setup: TOC<{ Args: { experiment: Experiment } }> = <template>
  <dl class="bd-kv" data-test-experiment-facts>
    <dt>Flag</dt><dd class="bd-mono">{{@experiment.flag}}</dd>
    <dt>Control</dt><dd class="bd-mono">{{@experiment.control}}</dd>
    <dt>Treatments</dt><dd class="bd-mono">{{list @experiment.treatments}}</dd>
    <dt>Primary metric</dt><dd class="bd-mono">{{@experiment.primary.id}}</dd>
    {{#each @experiment.guardrails as |g|}}
      <dt>Guardrail</dt><dd class="bd-mono">{{g.id}}</dd>
    {{/each}}
    <dt>Minimum effect</dt><dd>{{minimumText @experiment}}</dd>
  </dl>
  {{#if @experiment.stoppedReason}}
    <p data-test-stopped>{{@experiment.stoppedReason}}</p>
  {{/if}}
</template>

/** Ship only opens the flag: the rollout goes through the flag page (and Approvals). */
const ShipLink: TOC<{ Args: { experiment: Experiment; results: Record<string, Results> } }> = <template>
  {{#let (shipVariant @experiment @results) as |variant|}}
    {{#if variant}}
      {{! Ship only opens the flag: the rollout goes through the flag page (and Approvals). }}
      <LinkTo @route="flag" @model={{@experiment.flag}} class={{shipClass}} title="Open the flag {{@experiment.flag}} to serve {{variant}}" data-test-ship>Ship on the flag page</LinkTo>
    {{/if}}
  {{/let}}
</template>

const ResultsBox: TOC<{ Args: { experiment: Experiment; results: Record<string, Results> } }> = <template>
  {{#let (resultsOf @results @experiment.key) as |results|}}
    {{#if results}}
      <ExperimentSummary @experiment={{@experiment}} @results={{results}} />
    {{else}}
      {{#each (one @experiment.key) key="@identity"}}
        <SelectedResults @experiment={{@experiment}} />
      {{/each}}
    {{/if}}
  {{/let}}
</template>

const ExperimentActions: TOC<{ Args: { experiment: Experiment; results: Record<string, Results> } }> = <template>
  <div class="bd-inspector-buttons">
    <ShipLink @experiment={{@experiment}} @results={{@results}} />
    {{#if (eq @experiment.status "running")}}
      {{! A new form for each experiment, so a reason does not go to another experiment. }}
      {{#each (one @experiment.key) key="@identity"}}
        <StopExperiment @experiment={{@experiment}} />
      {{/each}}
    {{/if}}
    <LinkTo @route="experiment" @model={{@experiment.key}} class="bd-open-link">Open as page ↵</LinkTo>
  </div>
</template>

const ResultsTab: TOC<{ Args: { experiment: Experiment; results: Record<string, Results> } }> = <template>
  <ResultsBox @experiment={{@experiment}} @results={{@results}} />
  {{#if @experiment.stoppedReason}}
    <p data-test-stopped>{{@experiment.stoppedReason}}</p>
  {{/if}}
  <ExperimentActions @experiment={{@experiment}} @results={{@results}} />
</template>

const ExperimentTab: TOC<{ Args: { experiment: Experiment; results: Record<string, Results>; tab: string } }> = <template>
  {{#if (eq @tab "setup")}}
    <Setup @experiment={{@experiment}} />
  {{else if (eq @tab "history")}}
    {{#each (one @experiment.key) key="@identity" as |key|}}
      <ExperimentHistory @experimentKey={{key}} />
    {{/each}}
  {{else}}
    <ResultsTab @experiment={{@experiment}} @results={{@results}} />
  {{/if}}
</template>

const Experiments: TOC<{ Args: { results: Record<string, Results>; controller: ExperimentsController } }> = <template>
  <QueryBar
    @label="Filter experiments"
    @placeholder="Key, flag or metric"
    @query={{@controller.q}}
    @onQuery={{@controller.setQuery}}
    @chips={{@controller.chips}}
    @active={{@controller.chip}}
    @onChip={{@controller.setChip}}
  />
  {{#if @controller.experiments.length}}
    <ExperimentList
      @experiments={{@controller.experiments}}
      @results={{@results}}
      @selected={{@controller.sel}}
      @onSelect={{@controller.select}}
    />
  {{else}}
    <p class="bd-muted bd-list-empty" data-test-no-experiments>No experiments yet.</p>
  {{/if}}
</template>

const NoConfig: TOC<{ Args: object }> = <template>
  <Alert data-test-no-config as |a|>
    <a.Title>This backend does not keep the Observe config</a.Title>
    <a.Description>Give createAdminApi an observeConfig store (see the guide, Observe).</a.Description>
  </Alert>
</template>

/**
 * The experiments, with the selected experiment in the inspector (the console workspace PRD,
 * FR-1 to FR-3, WI-13): its status badge, and the Results, Setup and History tabs. The chips and
 * the query filter the list in the browser. The experiment page shows the full results grid.
 */
const ExperimentsPage: TOC<{
  Args: {
    model: { experiments: Experiment[] | null; results: Record<string, Results> }
    controller: ExperimentsController
  }
}> = <template>
  <ListInspector
    @label="Experiment"
    @selected={{@controller.sel}}
    @ids={{keys @controller.experiments}}
    @onSelect={{@controller.select}}
    @onClose={{@controller.close}}
    @onOpen={{@controller.open}}
  >
    <:list>
      <PageToolbar @title="Experiments" @sub="a variant flag, a primary metric and guardrails · the results are valid at each look">
        {{#if @model.experiments}}
          <LinkTo @route="new-experiment" class="bd-button-link">New experiment</LinkTo>
        {{/if}}
      </PageToolbar>
      {{#if @model.experiments}}
        <Experiments @results={{@model.results}} @controller={{@controller}} />
      {{else}}
        <NoConfig />
      {{/if}}
      <KeyHints @keys={{LIST_KEYS}} />
    </:list>
    <:pane as |pane Header|>
      {{#let (find @model.experiments @controller.sel) as |experiment|}}
        {{#if experiment}}
          {{#let (stateOf experiment @model.results) as |state|}}
            <Header
              @badge={{state.label}}
              @tone={{state.tone}}
              @tabs={{TABS}}
              @tab={{@controller.tab}}
              @onTabChange={{@controller.setTab}}
            >
              <:title><span class="bd-mono">{{experiment.key}}</span></:title>
              <:actions>
                <p class="bd-inspector-sub">
                  <span class="bd-mono">{{experiment.flag}}</span>: {{experiment.control}} against {{list experiment.treatments}} · results valid at each look
                </p>
              </:actions>
              <:tab as |tab|>
                <ExperimentTab @experiment={{experiment}} @results={{@model.results}} @tab={{tab}} />
              </:tab>
            </Header>
          {{/let}}
        {{else}}
          <Header @title="Experiment" />
          <pane.Body><p class="bd-muted" data-test-no-selection>This experiment is not in the list.</p></pane.Body>
        {{/if}}
      {{/let}}
    </:pane>
  </ListInspector>
</template>

export default ExperimentsPage
