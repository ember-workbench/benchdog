import Component from '@glimmer/component'
import { tracked } from '@glimmer/tracking'
import { service } from '@ember/service'
import type RouterService from '@ember/routing/router-service'
import { Form } from '@ember-formwright/ember'
import { Alert } from '@ember-joinery/ember'

import AlertConditionsControl from '../components/alert-conditions-control.gts'
import { AlertRuleDraft, validateAlertRule } from '../observe.ts'
import type ApiService from '../services/api.ts'
import type SessionService from '../services/session.ts'
import type { AlertsView } from '../services/api.ts'
import AlertLists, { alertIds } from '../components/alert-lists.gts'
import ListInspector from '../components/list-inspector.gts'

/** The form in the inspector, beside the rules and the channels (FR-6 of the console PRD). */
export default class NewAlertRulePage extends Component<{ Args: { model: { alerts: AlertsView | null } } }> {
  @service declare api: ApiService
  @service declare session: SessionService
  @service declare router: RouterService
  @tracked error = ''
  model = new AlertRuleDraft()

  save = async (m: AlertRuleDraft) => {
    this.error = ''
    try {
      await this.api.putAlertRule(this.session.environment, m.toRule(), m.reason)
      this.router.transitionTo('alerts')
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e)
    }
  }

  /** A row of the list goes to the Alerts page, with the row in the inspector. */
  select = (sel: string) => {
    void this.router.transitionTo('alerts', { queryParams: { sel } })
  }

  close = () => {
    void this.router.transitionTo('alerts', { queryParams: { sel: '' } })
  }

  <template>
    <ListInspector
      @label="New alert rule"
      @selected="new"
      @ids={{alertIds @model.alerts}}
      @onSelect={{this.select}}
      @onClose={{this.close}}
    >
      <:list>
        <AlertLists @alerts={{@model.alerts}} @selected="" @onSelect={{this.select}} />
      </:list>
      <:pane as |pane Header|>
        <Header @title="New alert rule" />
        <pane.Body class="bd-inspector-body">
          <p class="bd-subtitle">The rule sends an alert when one of its conditions holds in {{this.session.environment}}.</p>
          {{#if this.error}}
            <Alert @variant="destructive" data-test-error as |a|><a.Description>{{this.error}}</a.Description></Alert>
          {{/if}}
          <Form @model={{this.model}} @name="new-alert-rule" @validator={{validateAlertRule}} @onSubmit={{this.save}} as |f|>
            <f.Field @for="id" @label="Id" @placeholder="checkout-errors" />
            <f.Field @for="name" @label="Name" @hint="The alert shows it." />
            <f.Field @for="conditions" @control={{AlertConditionsControl}} @label="Conditions" @hint="One of them is enough." />
            <f.Field @for="windowMinutes" @label="Window (minutes)" @hint="The time of the metrics and of a new issue." />
            <f.Field @for="channels" @label="Channels" @placeholder="ops, mail" @hint="The channel ids, separated by commas." />
            <f.Field @for="enabled" @control="checkbox" @label="On" />
            <f.Field @for="reason" @label="Reason" />
            <f.Submit>Save the rule</f.Submit>
          </Form>
        </pane.Body>
      </:pane>
    </ListInspector>
  </template>
}
