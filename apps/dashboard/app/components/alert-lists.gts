import type { TOC } from '@ember/component/template-only'
import { concat, hash } from '@ember/helper'
import { LinkTo } from '@ember/routing'
import { Alert } from '@ember-joinery/ember'
import type { AlertCondition, AlertRule } from '@benchdog-ts/core'

import DataGrid from './data-grid.gts'
import KeyHints, { LIST_KEYS } from './key-hints.gts'
import PageToolbar from './page-toolbar.gts'
import type { AlertsView } from '../services/api.ts'

export type AlertChannelView = AlertsView['channels'][number]

/** A limit in ms as text. It keeps each digit that the user typed. */
const limitText = (ms: number) => (ms < 1000 ? `${ms} ms` : `${ms / 1000} s`)

export const describeCondition = (c: AlertCondition): string => {
  switch (c.kind) {
    case 'issue.new':
      return 'a new issue'
    case 'issue.regressed':
      return 'an issue regressed'
    case 'errors':
      return `errors > ${c.threshold}`
    case 'latency':
      return `p95${c.span ? ` of ${c.span}` : ''} > ${limitText(c.thresholdMs)}`
    case 'vital':
      // CLS is a score. The other web vitals are times in ms.
      return `p75 ${c.name} > ${c.name === 'CLS' ? c.threshold : limitText(c.threshold)}`
    case 'guardrail':
      return 'a guardrail is harmful'
  }
}
export const conditions = (r: AlertRule) => r.conditions.map(describeCondition).join(', or ')

/** A rule, with the number of its signals that fire now. */
interface RuleRow extends AlertRule {
  firing: number
}
const ruleRows = (view: AlertsView): RuleRow[] =>
  view.rules.map(r => ({ ...r, firing: (view.active[r.id] ?? []).length }))

const ruleName = (r: RuleRow) => r.name
const windowMinutes = (r: RuleRow) => r.windowMinutes
const minutes = (v: unknown) => `${String(v)} min`
const ruleChannels = (r: RuleRow) => r.channels.join(', ')
const firing = (r: RuleRow) => r.firing
const channelName = (c: AlertChannelView) => c.name
/** The kind of a channel as its badge: `webhook` as `Webhook`. */
const kindLabel = (kind: string) => kind.charAt(0).toUpperCase() + kind.slice(1)
/** A rule or a channel has no full page, so ↵ opens nothing. */
const KEYS = LIST_KEYS.filter(k => k.does !== 'opens')
const kind = (c: AlertChannelView) => c.kind
const target = (c: AlertChannelView) => c.target
/** A rule and a channel can have the same id, so the selection has a prefix. */
const ruleId = (r: { id: string }) => `rule:${r.id}`
const channelId = (c: { id: string }) => `channel:${c.id}`

/** The selection ids of the rules and the channels, in list order. */
export const alertIds = (view: AlertsView | null) =>
  view ? [...view.rules.map(ruleId), ...view.channels.map(channelId)] : []

/** `selected` for the row in the inspector. */
const toneOf = (id: (row: { id: string }) => string, selected: string) => (row: { id: string }) =>
  selected && id(row) === selected ? 'selected' : undefined

const Firing: TOC<{ Args: { count: number } }> = <template>
  {{#if @count}}
    <span class="bd-pill bd-pill-small" data-tone="error">Firing · {{@count}}</span>
  {{else}}
    <span class="bd-pill bd-pill-small" data-tone="off">Quiet</span>
  {{/if}}
</template>

const Rules: TOC<{ Args: { alerts: AlertsView; selected: string; onSelect: (id: string) => void } }> = <template>
  <h2 class="bd-list-heading">Rules · {{@alerts.rules.length}}</h2>
  {{#if @alerts.rules.length}}
    <section class="bd-card bd-flush-grid">
      <DataGrid @label="Rules" @rows={{ruleRows @alerts}} @rowId={{ruleId}} @onRowActivate={{@onSelect}} @rowTone={{toneOf ruleId @selected}} as |g|>
        {{! The name: a link that selects the rule. The id is in the inspector. }}
        <g.Column @id="rule" @at="title" @label="Rule" @value={{ruleName}} @sortable={{true}} @flex={{2}} @minSize={{160}}>
          <:cell as |c|><span class="bd-rule-name"><LinkTo @route="alerts" @query={{hash sel=(concat "rule:" c.data.id)}}>{{c.data.name}}</LinkTo>{{#unless c.data.enabled}} <span class="bd-pill bd-pill-small" data-tone="off">off</span>{{/unless}}</span></:cell>
        </g.Column>
        <g.Column @id="when" @at="meta" @label="When" @value={{conditions}} @sortable={{true}} @flex={{3}} @minSize={{160}} />
        <g.Column @id="window" @at="sub" @label="Window" @value={{windowMinutes}} @format={{minutes}} @sortable={{true}} @align="end" @minSize={{76}} />
        <g.Column @id="channels" @label="Channels" @value={{ruleChannels}} @sortable={{true}} @flex={{2}} @minSize={{150}} @cellKind="cheap">
          <:cell as |c|><span class="bd-mono">{{c.text}}</span></:cell>
        </g.Column>
        {{! "Firing · N" with the count of the signals that fire now, else "Quiet". }}
        <g.Column @id="firing" @at="end" @label="Firing" @value={{firing}} @sortable={{true}} @minSize={{104}}>
          <:cell as |c|>
            <Firing @count={{c.data.firing}} />
          </:cell>
        </g.Column>
      </DataGrid>
    </section>
  {{else}}
    <p class="bd-muted bd-list-empty" data-test-no-rules>No rules yet.</p>
  {{/if}}
</template>

const Channels: TOC<{ Args: { alerts: AlertsView; selected: string; onSelect: (id: string) => void } }> = <template>
  <h2 class="bd-list-heading">Channels · {{@alerts.channels.length}}</h2>
  {{#if @alerts.channels.length}}
    <section class="bd-card bd-flush-grid">
      <DataGrid @label="Channels" @rows={{@alerts.channels}} @rowId={{channelId}} @onRowActivate={{@onSelect}} @rowTone={{toneOf channelId @selected}} as |g|>
        <g.Column @id="channel" @at="title" @label="Channel" @value={{channelName}} @sortable={{true}} @flex={{2}} @minSize={{150}}>
          <:cell as |c|><LinkTo @route="alerts" @query={{hash sel=(concat "channel:" c.data.id)}}>{{c.data.name}}</LinkTo></:cell>
        </g.Column>
        <g.Column @id="kind" @at="end" @label="Kind" @value={{kind}} @sortable={{true}} @minSize={{104}}>
          <:cell as |c|><span class="bd-pill bd-pill-small" data-tone="off">{{kindLabel c.data.kind}}</span></:cell>
        </g.Column>
        <g.Column @id="target" @at="meta" @label="Target" @value={{target}} @sortable={{true}} @flex={{3}} @minSize={{200}} @cellKind="cheap">
          <:cell as |c|><span class="bd-mono">{{c.text}}</span></:cell>
        </g.Column>
      </DataGrid>
    </section>
  {{else}}
    <p class="bd-muted bd-list-empty" data-test-no-channels>No channels yet.</p>
  {{/if}}
</template>

/**
 * The rules and the channels of the Alerts page. The name of a row is a link that selects it (FR-1
 * of the console PRD). The Alerts page and the two "New" pages show this list.
 */
const AlertLists: TOC<{
  Args: { alerts: AlertsView | null; selected: string; onSelect: (id: string) => void }
}> = <template>
  <PageToolbar @title="Alerts" @sub="one alert per new signal: a new or regressed issue, a threshold, or a harmful guardrail">
    {{#if @alerts}}
      <LinkTo @route="new-alert-channel" class="bd-button-link">New channel</LinkTo>
      <LinkTo @route="new-alert-rule" class="bd-button-link" data-primary>New rule</LinkTo>
    {{/if}}
  </PageToolbar>
  {{#if @alerts}}
    <Rules @alerts={{@alerts}} @selected={{@selected}} @onSelect={{@onSelect}} />
    <Channels @alerts={{@alerts}} @selected={{@selected}} @onSelect={{@onSelect}} />
    <p class="bd-muted bd-page-note">The checker runs on <code>POST /observe/alerts/check</code>: run it from cron.</p>
  {{else}}
    <Alert data-test-no-config as |a|>
      <a.Title>This backend does not keep the Observe config</a.Title>
      <a.Description>Give createAdminApi an observeConfig store (see the guide, Observe).</a.Description>
    </Alert>
  {{/if}}
  <KeyHints @keys={{KEYS}} />
</template>

export default AlertLists
