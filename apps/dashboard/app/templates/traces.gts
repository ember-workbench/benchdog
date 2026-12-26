import Component from '@glimmer/component'
import type { TOC } from '@ember/component/template-only'
import { tracked } from '@glimmer/tracking'
import { service } from '@ember/service'
import { waitForPromise } from '@ember/test-waiters'
import { modifier } from 'ember-modifier'
import { fn, hash } from '@ember/helper'
import { on } from '@ember/modifier'
import { LinkTo } from '@ember/routing'
import { htmlSafe } from '@ember/template'
import type RouterService from '@ember/routing/router-service'
import { Form } from '@ember-formwright/ember'
import type { AiModelUsage, TraceFacets, TraceSummary } from '@benchdog-ts/core'

import AiUsage from '../components/ai-usage.gts'
import DataGrid from '../components/data-grid.gts'
import type { DataCellSignature } from '../components/data-grid.gts'
import { Dotted } from '../components/two-line-list.gts'
import HourBars from '../components/hour-bars.gts'
import KeyHints, { LIST_KEYS } from '../components/key-hints.gts'
import ListInspector from '../components/list-inspector.gts'
import PageToolbar from '../components/page-toolbar.gts'
import RelativeTime from '../components/relative-time.gts'
import Segmented from '../components/segmented.gts'
import TraceHistogram from '../components/trace-histogram.gts'
import type TracesController from '../controllers/traces.ts'
import { TraceSearch, durationToken, parseTraceSearch, validateTraceSearch, withTraceField } from '../observe.ts'
import type ApiService from '../services/api.ts'
import type SessionService from '../services/session.ts'
import { durationText, nsText, serviceColor } from '../trace-model.ts'

const rootName = (t: TraceSummary) => t.rootName
const rootService = (t: TraceSummary) => t.rootService
const spans = (t: TraceSummary) => t.spanCount
const serviceCount = (t: TraceSummary) => t.serviceCount
const duration = (t: TraceSummary) => t.durationNs
const start = (t: TraceSummary) => t.start
const traceId = (t: TraceSummary) => t.traceId
const traceIds = (traces: TraceSummary[]) => traces.map(t => t.traceId)
const find = (traces: TraceSummary[], id: string) => traces.find(t => t.traceId === id)
/** `selected` for the row of the trace in the inspector. */
const toneOf = (selected: string) => (t: TraceSummary) => (selected && t.traceId === selected ? 'selected' : undefined)
const dot = (service: string) => htmlSafe(`background: ${serviceColor(service)}`)

const RANGES = [
  { value: '1h', label: '1 h' },
  { value: '24h', label: '24 h' },
  { value: '7d', label: '7 d' },
]

/** The time of each service of a trace, the most first, with its percent of the sum. */
function timeBar(t: TraceSummary) {
  const entries = Object.entries(t.services ?? {}).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  const sum = entries.reduce((s, [, v]) => s + v, 0) || 1
  const parts = entries.map(([service, v]) => ({
    service,
    pct: Math.round((v / sum) * 100),
    style: htmlSafe(`width: ${(v / sum) * 100}%; background: ${serviceColor(service)}`),
  }))
  return {
    parts,
    label: `Time by service: ${parts.map(p => `${p.service} ${p.pct}%`).join(', ')}`,
  }
}

/** The time of each service of a trace, the most first, as a bar of the longest one. */
function serviceMeters(t: TraceSummary) {
  const entries = Object.entries(t.services ?? {}).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  const most = entries[0]?.[1] || 1
  return entries.map(([service, v]) => ({
    service,
    time: durationText(v),
    style: htmlSafe(`width: ${(v / most) * 100}%; background: ${serviceColor(service)}`),
  }))
}

interface Facet {
  group: string
  key: string
  value: string
  count: number
  checked: boolean
  /** No checkbox: the search cannot select it. */
  fixed?: boolean
}

interface Model {
  traces: TraceSummary[]
  facets: TraceFacets
  models: AiModelUsage[]
  q: string
  /** The hours of the chart by hour, or `null` for the 1 h range (FR-4 of the console API data PRD). */
  chart: { start: number; hours: number } | null
}

// The chart by hour (FR-4 of the console API data PRD). A host with no `facets.hours` has no
// chart (NFR-1).
const hasHours = (facets: TraceFacets) => Array.isArray(facets.hours)
const hourBarsOf = (facets: TraceFacets) =>
  facets.hours.map(h => ({ bucket: h.bucket, count: h.traces, errors: h.errors }))
const plural = (n: number, word: string) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`
const hoursLabel = (facets: TraceFacets) => {
  const traces = facets.hours.reduce((sum, h) => sum + h.traces, 0)
  const errors = facets.hours.reduce((sum, h) => sum + h.errors, 0)
  return `Traces by hour: ${plural(traces, 'trace')}, ${errors.toLocaleString('en-US')} with an error`
}

const byCount = (a: [string, number], b: [string, number]) => b[1] - a[1] || a[0].localeCompare(b[0])

const FacetRow: TOC<{ Args: { facet: Facet; onToggle: (facet: Facet) => void } }> = <template>
  {{#if @facet.fixed}}
    <div class="bd-facet" data-test-facet data-group={{@facet.group}} data-value={{@facet.value}}><span>{{@facet.value}}</span> <span class="bd-facet-count">{{@facet.count}}</span></div>
  {{else}}
    <label class="bd-facet" data-test-facet data-group={{@facet.group}} data-value={{@facet.value}}><input type="checkbox" checked={{@facet.checked}} {{on "change" (fn @onToggle @facet)}} /> <span>{{@facet.value}}</span> <span class="bd-facet-count">{{@facet.count}}</span></label>
  {{/if}}
</template>

const Facets: TOC<{ Args: { page: TracesPage } }> = <template>
  <details class="bd-facets-menu" data-test-facets-menu>
    <summary class="bd-chip" data-test-facets-toggle><span class="bd-phone-hidden">Facets</span><span class="bd-phone-only">Filter</span></summary>
    <div class="bd-facets" aria-label="Facets" role="group">
      {{#each @page.facetGroups as |g|}}
        <fieldset class="bd-facet-group">
          <legend>{{g.name}}</legend>
          {{#each g.facets as |facet|}}
            <FacetRow @facet={{facet}} @onToggle={{@page.toggle}} />
          {{/each}}
        </fieldset>
      {{else}}
        <p class="bd-muted">No facets.</p>
      {{/each}}
    </div>
  </details>
</template>

/** The chart by hour. A host with no hours has no chart. */
const Hours: TOC<{ Args: { facets: TraceFacets; chart: Model['chart'] } }> = <template>
  {{#if @chart}}
    {{#if (hasHours @facets)}}
      <div class="bd-traces-hours">
        <HourBars
          @name="traces"
          @label={{hoursLabel @facets}}
          @hours={{hourBarsOf @facets}}
          @from={{@chart.start}}
          @count={{@chart.hours}}
        />
      </div>
    {{/if}}
  {{/if}}
</template>

const RootSpan: TOC<{ Args: { trace: TraceSummary } }> = <template><span class="bd-root-span"><LinkTo @route="traces" @query={{hash sel=@trace.traceId}} class="bd-mono" data-test-root-name>{{@trace.rootName}}</LinkTo>{{#if @trace.errorCount}} <span class="bd-pill bd-pill-small" data-tone="error">error</span>{{/if}}</span></template>

// The cells of the two-line row of a phone: the name, the time (red after a failure), and the
// service with the number of spans.
const TraceName: TOC<DataCellSignature<TraceSummary>> = <template><LinkTo @route="traces" @query={{hash sel=@row.traceId}} class="bd-mono" data-test-root-name>{{@row.rootName}}</LinkTo></template>

const TraceDuration: TOC<DataCellSignature<TraceSummary>> = <template><span class="bd-two-line-strong" data-tone={{if @row.errorCount "error"}}>{{nsText @row.durationNs}}</span></template>

const TraceMeta: TOC<DataCellSignature<TraceSummary>> = <template><Dotted style={{dot @row.rootService}}>{{if @row.errorCount "Failed" @row.rootService}}, {{plural @row.spanCount "span"}}</Dotted></template>

const TimeBar: TOC<{ Args: { trace: TraceSummary } }> = <template>
  {{#let (timeBar @trace) as |bar|}}
    <span class="bd-time-bar" role="img" aria-label={{bar.label}} data-test-time-bar>{{#each bar.parts as |p|}}<span style={{p.style}}></span>{{/each}}</span>
  {{/let}}
</template>

const TraceGrid: TOC<{ Args: { traces: TraceSummary[]; controller: TracesController } }> = <template>
  <section class="bd-card bd-flush-grid">
    <DataGrid @label="Traces" @rows={{@traces}} @rowId={{traceId}} @maxRows={{15}} @onRowActivate={{@controller.select}} @rowTone={{toneOf @controller.sel}} as |g|>
      <g.Column @id="start" @at="sub" @label="Start" @value={{start}} @sortable={{true}} @minSize={{72}}>
        <:cell as |c|><RelativeTime @iso={{c.data.start}} /></:cell>
      </g.Column>
      <g.Column @id="service" @at="meta" @phoneCell={{TraceMeta}} @label="Root service" @value={{rootService}} @sortable={{true}} @minSize={{128}}>
        <:cell as |c|><span class="bd-svc-cell" data-test-service><i class="bd-svc-dot" style={{dot c.data.rootService}} aria-hidden="true"></i>{{c.data.rootService}}</span></:cell>
      </g.Column>
      {{! The name of the root span: a link that selects the trace (FR-1 of the console PRD). }}
      <g.Column @id="trace" @at="title" @phoneCell={{TraceName}} @label="Root span" @value={{rootName}} @sortable={{true}} @flex={{3}} @minSize={{140}}>
        <:cell as |c|><RootSpan @trace={{c.data}} /></:cell>
      </g.Column>
      <g.Column @id="duration" @at="end" @phoneCell={{TraceDuration}} @label="Duration" @value={{duration}} @format={{nsText}} @sortable={{true}} @align="end" @minSize={{100}} />
      <g.Column @id="spans" @label="Spans" @value={{spans}} @sortable={{true}} @align="end" @minSize={{76}} />
      <g.Column @id="services" @label="Services" @value={{serviceCount}} @sortable={{true}} @align="end" @minSize={{92}} />
      <g.Column @id="time" @label="Time by service" @value={{serviceCount}} @minSize={{148}}>
        <:cell as |c|>
          <TimeBar @trace={{c.data}} />
        </:cell>
      </g.Column>
    </DataGrid>
  </section>
</template>

const Models: TOC<{ Args: { models: AiModelUsage[] } }> = <template>
  {{#if @models.length}}
    <section class="bd-traces-models">
      <h2>AI models</h2>
      <AiUsage @models={{@models}} />
    </section>
  {{/if}}
</template>

const TraceDetail: TOC<{ Args: { trace: TraceSummary } }> = <template>
  <p class="bd-muted bd-inspector-sub" data-test-trace-sub>{{nsText @trace.durationNs}} · {{@trace.spanCount}} spans · {{@trace.serviceCount}} services</p>
  <h3 class="bd-sechead">Time by service</h3>
  <ul class="bd-service-meters" data-test-trace-services>
    {{#each (serviceMeters @trace) as |m|}}
      <li><span class="bd-service-meter-name">{{m.service}}</span> <span class="bd-meter" aria-hidden="true"><span style={{m.style}}></span></span> <span class="bd-num">{{m.time}}</span></li>
    {{/each}}
  </ul>
  <dl class="bd-kv">
    <dt>Start</dt><dd><RelativeTime @iso={{@trace.start}} /></dd>
    <dt>Root service</dt><dd data-test-trace-root-service>{{@trace.rootService}}</dd>
    <dt>Errors</dt><dd data-test-trace-errors>{{@trace.errorCount}}</dd>
  </dl>
</template>

const TraceLinks: TOC<{ Args: { traceId: string; replay: string } }> = <template>
  <LinkTo @route="trace" @model={{@traceId}} class="bd-button-link" data-primary>Open the trace page</LinkTo>
  {{#if @replay}}
    <LinkTo @route="replay" @model={{@replay}} @query={{hash t=null tab=null row=null at=null}} class="bd-button-link">Replay</LinkTo>
  {{/if}}
</template>

/**
 * The traces list (FR-10): one search field, range buttons, facets with counts, a duration
 * histogram with p50, p95 and p99, and a grid with the service count and the time by service.
 */
export default class TracesPage extends Component<{ Args: { model: Model; controller: TracesController } }> {
  @service declare router: RouterService
  @service declare api: ApiService
  @service declare session: SessionService
  /** The replay of the selected trace: the `benchdog.replay.id` of its first span that has one. */
  @tracked replay = ''

  /** Loads the spans of the selected trace for its replay. The summary has no replay. */
  loadReplay = modifier((_element: HTMLElement, [traceId]: [string]) => {
    this.replay = ''
    void waitForPromise(
      this.api
        .trace(this.session.environment, traceId)
        .then(spans => {
          if (this.args.controller.sel === traceId)
            this.replay = spans.find(s => s.attributes['benchdog.replay.id'])?.attributes['benchdog.replay.id'] ?? ''
        })
        .catch(() => undefined),
    )
  })
  form = new TraceSearch(this.args.model.q)

  get query() {
    return parseTraceSearch(this.args.model.q).query
  }

  get traceCount() {
    const { ok, error } = this.args.model.facets.status
    return ok + error
  }

  get facetGroups(): { name: string; facets: Facet[] }[] {
    const f = this.args.model.facets
    const q = this.query
    const services = Object.entries(f.services)
      .filter(([, n]) => n > 0)
      .sort(byCount)
      .map(([value, count]) => ({ group: 'Service', key: 'service', value, count, checked: q.service === value }))
    const status: Facet[] = [
      { group: 'Status', key: 'status', value: 'Error', count: f.status.error, checked: q.errors === true },
      { group: 'Status', key: 'status', value: 'Ok', count: f.status.ok, checked: false, fixed: true },
    ].filter(s => s.count > 0)
    const releases = Object.entries(f.releases)
      .filter(([, n]) => n > 0)
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([value, count]) => ({ group: 'Release', key: 'release', value, count, checked: q.release === value }))
    return [
      { name: 'Service', facets: services },
      { name: 'Status', facets: status },
      { name: 'Release', facets: releases },
    ].filter(g => g.facets.length)
  }

  #go(q: string) {
    this.form.q = q
    // A new search can leave out the selected trace, so it closes the inspector.
    this.router.transitionTo('traces', { queryParams: { q, sel: '' } })
  }

  search = (m: TraceSearch) => {
    this.#go(m.q.trim())
  }

  toggle = (facet: Facet) => {
    const value = facet.key === 'status' ? 'error' : facet.value
    this.#go(withTraceField(this.args.model.q, facet.key, facet.checked ? null : value))
  }

  /** The "Errors only" chip: `status:error` in the search. */
  toggleErrors = () => {
    this.#go(withTraceField(this.args.model.q, 'status', this.query.errors ? null : 'error'))
  }

  pickDuration = (minMs: number, maxMs: number) => {
    this.#go(withTraceField(this.args.model.q, 'duration', `${durationToken(minMs)}..${durationToken(maxMs)}`))
  }

  setRange = (range: string) => {
    this.args.controller.range = range
  }

  <template>
    <ListInspector
      @label="Trace"
      @selected={{@controller.sel}}
      @ids={{traceIds @model.traces}}
      @onSelect={{@controller.select}}
      @onClose={{@controller.close}}
      @onOpen={{@controller.open}}
    >
      <:list>
        <PageToolbar @title="Traces" @sub="the traces that the sampler kept">
          <Segmented aria-label="Range" data-test-trace-range @value={{@controller.range}} @options={{RANGES}} @onChange={{this.setRange}} />
          <LinkTo @route="logs" class="bd-button-link"><span class="bd-phone-hidden">Search the logs</span><span class="bd-phone-only">Logs</span></LinkTo>
        </PageToolbar>
        <div class="bd-filter-bar bd-traces-filter">
          <Form @model={{this.form}} @name="trace-search" @validator={{validateTraceSearch}} @onSubmit={{this.search}} class="bd-filter-form" as |f|>
            <f.Field @for="q" @label="Search" @placeholder="service:shop-api status:error duration:>500ms" @hint="The fields service:, status:error, duration:, release: and name:, and text in a span name." />
            <f.Submit>Search</f.Submit>
          </Form>
          <button type="button" class="bd-chip bd-phone-hidden" aria-pressed={{if this.query.errors "true" "false"}} {{on "click" this.toggleErrors}}>Errors only</button>
          {{! The facets of the Keep list, in a menu as on the board. }}
          <Facets @page={{this}} />
        </div>
        {{! A phone shows the median and the p95 in place of the histogram, which needs a drag. }}
        <p class="bd-trace-stats bd-phone-only" data-test-trace-stats>
          <strong>{{durationText @model.facets.p50Ms}}</strong>
          <span>median, {{plural this.traceCount "trace"}}</span>
          <span class="bd-push-end">p95 {{durationText @model.facets.p95Ms}}</span>
        </p>
        <Hours @facets={{@model.facets}} @chart={{@model.chart}} />
        <div class="bd-traces-histogram bd-phone-hidden">
          <TraceHistogram @durations={{@model.facets.durationsMs}} @count={{this.traceCount}} @p50={{@model.facets.p50Ms}} @p95={{@model.facets.p95Ms}} @p99={{@model.facets.p99Ms}} @onSelect={{this.pickDuration}} />
        </div>
        {{#if @model.traces.length}}
          <TraceGrid @traces={{@model.traces}} @controller={{@controller}} />
        {{else}}
          <p class="bd-muted bd-list-empty" data-test-no-traces>No traces match.</p>
        {{/if}}
        <Models @models={{@model.models}} />
        <KeyHints @keys={{LIST_KEYS}} />
      </:list>
      <:pane as |pane Header|>
        {{#let (find @model.traces @controller.sel) as |trace|}}
          {{#if trace}}
            <Header @badge={{if trace.errorCount "error" "ok"}} @tone={{if trace.errorCount "error" "on"}}>
              <:title><span class="bd-mono">{{trace.rootName}}</span></:title>
              <:actions>
                <TraceLinks @traceId={{trace.traceId}} @replay={{this.replay}} />
              </:actions>
            </Header>
            <pane.Body class="bd-inspector-body" {{this.loadReplay trace.traceId}}>
              <TraceDetail @trace={{trace}} />
            </pane.Body>
          {{else}}
            <Header @title="Trace" />
            <pane.Body><p class="bd-muted" data-test-no-selection>This trace is not in the list.</p></pane.Body>
          {{/if}}
        {{/let}}
      </:pane>
    </ListInspector>
  </template>
}
