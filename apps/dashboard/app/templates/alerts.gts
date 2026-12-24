import type { TOC } from '@ember/component/template-only'

import AlertLists, { alertIds, conditions } from '../components/alert-lists.gts'
import ListInspector from '../components/list-inspector.gts'
import type AlertsController from '../controllers/alerts.ts'
import type { AlertsView } from '../services/api.ts'

const ruleOf = (view: AlertsView | null, sel: string) =>
  sel.startsWith('rule:') ? view?.rules.find(r => `rule:${r.id}` === sel) : undefined
const channelOf = (view: AlertsView | null, sel: string) =>
  sel.startsWith('channel:') ? view?.channels.find(c => `channel:${c.id}` === sel) : undefined
const labelOf = (sel: string) => (sel.startsWith('channel:') ? 'Alert channel' : 'Alert rule')
const signals = (view: AlertsView, id: string) => view.active[id] ?? []
const joined = (list: string[]) => list.join(', ')

/** The rules and the channels, with the selected rule or channel in the inspector (FR-1 to FR-3). */
const AlertsPage: TOC<{
  Args: { model: { alerts: AlertsView | null }; controller: AlertsController }
}> = <template>
  <ListInspector
    @label={{labelOf @controller.sel}}
    @selected={{@controller.sel}}
    @ids={{alertIds @model.alerts}}
    @onSelect={{@controller.select}}
    @onClose={{@controller.close}}
  >
    <:list>
      <AlertLists @alerts={{@model.alerts}} @selected={{@controller.sel}} @onSelect={{@controller.select}} />
    </:list>
    <:pane as |pane Header|>
      {{#let (ruleOf @model.alerts @controller.sel) (channelOf @model.alerts @controller.sel) as |rule channel|}}
        {{#if rule}}
          <Header @title={{rule.name}} @badge={{if rule.enabled "on" "off"}} @tone={{if rule.enabled "on" "off"}} />
          <pane.Body class="bd-inspector-body">
            <dl class="bd-kv" data-test-rule-summary>
              <dt>Id</dt><dd class="bd-mono">{{rule.id}}</dd>
              <dt>When</dt><dd data-test-rule-when>{{conditions rule}}</dd>
              <dt>Window</dt><dd>{{rule.windowMinutes}} min</dd>
              <dt>Channels</dt><dd class="bd-mono" data-test-rule-channels>{{joined rule.channels}}</dd>
              {{#if @model.alerts}}
                <dt>Firing</dt><dd class="bd-mono" data-test-rule-firing>{{#each (signals @model.alerts rule.id) as |s|}}{{s}} {{else}}None{{/each}}</dd>
              {{/if}}
            </dl>
          </pane.Body>
        {{else if channel}}
          <Header @title={{channel.name}} @badge={{channel.kind}} @tone="off" />
          <pane.Body class="bd-inspector-body">
            <dl class="bd-kv" data-test-channel-summary>
              <dt>Id</dt><dd class="bd-mono">{{channel.id}}</dd>
              <dt>Kind</dt><dd>{{channel.kind}}</dd>
              <dt>Target</dt><dd class="bd-mono" data-test-channel-target>{{channel.target}}</dd>
            </dl>
          </pane.Body>
        {{else}}
          <Header @title={{labelOf @controller.sel}} />
          <pane.Body><p class="bd-muted" data-test-no-selection>This rule or channel is not in the list.</p></pane.Body>
        {{/if}}
      {{/let}}
    </:pane>
  </ListInspector>
</template>

export default AlertsPage
