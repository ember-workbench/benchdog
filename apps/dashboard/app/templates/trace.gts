import type { TOC } from '@ember/component/template-only'
import Component from '@glimmer/component'
import { cached, tracked } from '@glimmer/tracking'
import { on } from '@ember/modifier'
import { LinkTo } from '@ember/routing'
import { Input } from '@ember-joinery/ember'
import type { CodeHostKind, LogRecord, SpanRecord } from '@benchdog-ts/core'
import type { ReleaseCode } from '../code-links.ts'

import DataGrid from '../components/data-grid.gts'
import LevelColumn from '../components/log-level.gts'
import ServiceLegend from '../components/service-legend.gts'
import SpanPanel from '../components/span-panel.gts'
import TraceHeader from '../components/trace-header.gts'
import TraceWaterfall from '../components/trace-waterfall.gts'
import FlameGraph from '../components/flame-graph.gts'
import SpanList from '../components/span-list.gts'
import Segmented from '../components/segmented.gts'
import PageToolbar from '../components/page-toolbar.gts'
import { TraceModel, errorPaths, matchSpans } from '../trace-model.ts'
import type TraceController from '../controllers/trace.ts'

/** The replay of the trace: the `benchdog.replay.id` of its first span that has one. */
const replayOf = (spans: SpanRecord[]) =>
  spans.find(s => s.attributes['benchdog.replay.id'])?.attributes['benchdog.replay.id'] ?? ''

const time = (iso: unknown) => `${String(iso).slice(0, 10)} ${String(iso).slice(11, 23)}`

/** The data of the trace route. */
interface TraceModelData {
  traceId: string
  spans: SpanRecord[]
  logs: LogRecord[]
  releases?: Record<string, ReleaseCode>
  codeHosts?: Record<string, CodeHostKind>
  truncated?: boolean
}

/** The views of a trace (DEC-1, changed by the console workspace PRD): the waterfall first. */
const VIEWS = [
  { value: 'waterfall', label: 'Waterfall' },
  { value: 'flame', label: 'Flame graph' },
  { value: 'list', label: 'Span list' },
]
/** The view of the last visit stays in the browser (DEC-1). */
const VIEW_KEY = 'benchdog.trace.view'

const readView = (): string => {
  try {
    return localStorage.getItem(VIEW_KEY) ?? ''
  } catch {
    return ''
  }
}

const eq = (a: unknown, b: unknown) => a === b

const timestamp = (l: LogRecord) => l.timestamp
const service = (l: LogRecord) => l.serviceName
const body = (l: LogRecord) => l.body

/** The trace page (FR-1 to FR-5): the header, the legend, the view and the span panel. */
class TraceView extends Component<{
  Args: { model: TraceModelData; controller: TraceController }
}> {
  @tracked query = ''
  @tracked errorsOnly = false
  @tracked critical = false

  @cached
  get trace() {
    return new TraceModel(this.args.model.spans)
  }

  /** The view: the `view` param, else the view of the last visit, else the waterfall. */
  get view(): string {
    const value = this.args.controller.view || readView()
    return VIEWS.some(v => v.value === value) ? value : 'waterfall'
  }

  setView = (view: string) => {
    this.args.controller.view = view
    try {
      localStorage.setItem(VIEW_KEY, view)
    } catch {
      // No browser storage: the view stays for this page only.
    }
  }

  /** The spans at full colour, or `null` when no span is dimmed (FR-6). */
  @cached
  get kept(): Set<string> | null {
    const sets: Set<string>[] = []
    if (this.query.trim()) sets.push(matchSpans(this.trace, this.query))
    if (this.errorsOnly) sets.push(errorPaths(this.trace))
    if (!sets.length) return null
    return new Set([...sets[0]!].filter(id => sets.every(s => s.has(id))))
  }

  get matchCount(): string {
    return this.query.trim() ? `${matchSpans(this.trace, this.query).size} of ${this.trace.spanCount} spans` : ''
  }

  find = (event: Event) => (this.query = (event.target as HTMLInputElement).value)
  toggleErrors = (event: Event) => (this.errorsOnly = (event.target as HTMLInputElement).checked)
  toggleCritical = (event: Event) => (this.critical = (event.target as HTMLInputElement).checked)

  zoom = (from: number, to: number) => {
    this.args.controller.from = from
    this.args.controller.to = to
  }

  /** The selected span: the `span` param when the trace has it, else none. */
  get selected(): SpanRecord | undefined {
    return this.args.model.spans.find(s => s.spanId === this.args.controller.span)
  }

  /** The span of the panel: the selected span, else the root span. */
  get panelNode() {
    return (this.selected && this.trace.node(this.selected.spanId)) ?? this.trace.root
  }

  /** The span that "Watch the replay" opens at: the selected span, else the root span. */
  get anchor(): SpanRecord | undefined {
    const spans = this.args.model.spans
    return this.selected ?? spans.find(s => !s.parentSpanId) ?? spans[0]
  }

  get replay() {
    return replayOf(this.args.model.spans)
  }

  get selectedId(): string {
    return this.selected?.spanId ?? ''
  }

  get selectedName(): string {
    return this.selected?.name ?? ''
  }

  select = (spanId: string) => {
    this.args.controller.span = spanId
  }

  <template>
    <section class="bd-trace-page" aria-label="Trace">
      {{#if @model.spans.length}}
        {{! The span panel is the inspector column at the right, as on the board (WI-12). }}
        <div class="bd-trace-workspace">
          <div class="bd-trace-col">
            <div class="bd-trace-bar">
              <LinkTo @route="traces" class="bd-trace-crumb">Traces</LinkTo>
              <span class="bd-muted" aria-hidden="true">/</span>
              <TraceHeader @trace={{this.trace}} @traceId={{@model.traceId}} @replayId={{this.replay}} @anchor={{this.anchor}} @selectedName={{this.selectedName}} />
              <Segmented aria-label="View" @value={{this.view}} @options={{VIEWS}} @onChange={{this.setView}} data-test-trace-views />
            </div>
            <div class="bd-trace-tools">
              <Input type="search" class="bd-trace-find" placeholder="service:shop-api status:error duration:>100ms" aria-label="Find a span" value={{this.query}} {{on "input" this.find}} />
              {{#if this.matchCount}}<span class="bd-muted" role="status" data-test-match-count>{{this.matchCount}}</span>{{/if}}
              <label><input type="checkbox" checked={{this.errorsOnly}} {{on "change" this.toggleErrors}} /> Errors only</label>
              <label><input type="checkbox" checked={{this.critical}} {{on "change" this.toggleCritical}} /> Critical path</label>
            </div>
            <ServiceLegend @services={{this.trace.services}} />
            <div class="bd-trace-view">
              {{#if (eq this.view "flame")}}
                <FlameGraph
                  @trace={{this.trace}}
                  @selected={{this.selectedId}}
                  @onSelect={{this.select}}
                  @from={{@controller.from}}
                  @to={{@controller.to}}
                  @onZoom={{this.zoom}}
                  @dimmed={{this.kept}}
                  @critical={{this.critical}}
                />
              {{else if (eq this.view "list")}}
                <SpanList @trace={{this.trace}} @onSelect={{this.select}} />
              {{else}}
                <TraceWaterfall @spans={{@model.spans}} @selected={{this.selected.spanId}} @onSelect={{this.select}} @replayLinks={{true}} @critical={{this.critical}} @controls={{true}} />
              {{/if}}
            </div>
            <TraceLogs @logs={{@model.logs}} />
          </div>
          {{#if this.panelNode}}
            <SpanPanel @node={{this.panelNode}} @logs={{@model.logs}} @replayId={{this.replay}} @releases={{@model.releases}} @hosts={{@model.codeHosts}} />
          {{/if}}
        </div>
      {{else}}
        <PageToolbar @title="Trace">
          <:sub><span class="bd-mono">· {{@model.traceId}}</span></:sub>
        </PageToolbar>
        <p class="bd-muted" data-test-no-trace>The trace is not kept (sampling or retention).</p>
        <TraceLogs @logs={{@model.logs}} />
      {{/if}}
    </section>
  </template>
}

/** The logs of the trace, under the view. */
const TraceLogs: TOC<{ Args: { logs: LogRecord[] } }> = <template>
  <section class="bd-trace-logs" aria-labelledby="bd-trace-logs-h">
    <h2 id="bd-trace-logs-h">Logs · {{@logs.length}}</h2>
    {{#if @logs.length}}
      <DataGrid @label="Logs" @rows={{@logs}} as |g|>
        <g.Column @id="time" @at="sub" @label="Time" @value={{timestamp}} @format={{time}} @sortable={{true}} @minSize={{200}} />
        <LevelColumn @g={{g}} />
        <g.Column @id="service" @at="meta" @label="Service" @value={{service}} @sortable={{true}} @minSize={{112}} />
        <g.Column @id="message" @at="title" @label="Message" @value={{body}} @sortable={{true}} @flex={{4}} @minSize={{240}} />
      </DataGrid>
    {{else}}
      <p class="bd-muted">No logs in this trace.</p>
    {{/if}}
  </section>
</template>

const TracePage: TOC<{
  Args: { model: TraceModelData; controller: TraceController }
}> = <template><TraceView @model={{@model}} @controller={{@controller}} /></template>

export default TracePage
