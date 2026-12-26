import Component from '@glimmer/component'
import type { TOC } from '@ember/component/template-only'
import { tracked } from '@glimmer/tracking'
import { on } from '@ember/modifier'
import { fn, hash } from '@ember/helper'
import { LinkTo } from '@ember/routing'
import { htmlSafe } from '@ember/template'
import { service } from '@ember/service'
import { waitForPromise } from '@ember/test-waiters'
import { modifier } from 'ember-modifier'
import { Input } from '@ember-joinery/ember'
import type { BenchdogEvent, LogRecord, SpanRecord } from '@benchdog-ts/core'

import DataGrid from './data-grid.gts'
import TraceLinkCell from './trace-link-cell.gts'
import Segmented from './segmented.gts'
import TraceWaterfall from './trace-waterfall.gts'
import { currentIndex, rowTone } from '../replay-panels.ts'
import type { PanelArgs } from '../replay-panels.ts'
import { clockText } from '../replay-index.ts'
import type { ReplayRow } from '../replay-index.ts'
import type ApiService from '../services/api.ts'
import type SessionService from '../services/session.ts'

type Request = Extract<BenchdogEvent, { kind: 'request' }>

const request = (r: ReplayRow) => r.payload as Request

/** The time that the backend keeps a trace and its logs (BENCHDOG_OBSERVE_PLAN.md). */
const TRACE_DAYS = 14

const failed = (r: ReplayRow) => Boolean(r.level)

/** The name of a request: the path of the page origin, or the host and the path. */
const nameOf = (r: ReplayRow) => r.text.replace(/^\S+ /, '').replace(/ \S+$/, '')

const duration = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${Math.round(ms)} ms`)

const TYPES = [
  { value: 'all', label: 'All' },
  { value: 'xhr', label: 'Fetch/XHR' },
  { value: 'doc', label: 'Doc' },
  { value: 'js', label: 'JS' },
  { value: 'failed', label: 'Failed' },
]

const TYPE_OF: Record<string, (r: ReplayRow) => boolean> = {
  all: () => true,
  xhr: r => ['fetch', 'xhr'].includes(request(r).initiator),
  doc: r => request(r).initiator === 'document',
  js: r => request(r).initiator === 'script',
  failed,
}

/**
 * The filter of the Network tab (FR-8): words in the URL, and `status:`, `method:` and
 * `domain:` fields. Each part must match.
 */
export function networkFilter(text: string): (r: ReplayRow) => boolean {
  const parts = text.trim().toLowerCase().split(/\s+/).filter(Boolean)
  return r => {
    const req = request(r)
    let host = ''
    try {
      host = new URL(req.url).host
    } catch {
      host = ''
    }
    return parts.every(part => {
      const [field, value] = part.includes(':') ? (part.split(/:(.*)/s) as [string, string]) : ['', part]
      if (field === 'status') return String(req.status) === value
      if (field === 'method') return req.method.toLowerCase() === value
      if (field === 'domain') return host.toLowerCase().includes(value)
      return req.url.toLowerCase().includes(part)
    })
  }
}

const time = (r: ReplayRow) => r.time
const clock = (v: unknown) => clockText(Number(v))
const status = (r: ReplayRow) => request(r).status || 'failed'
const initiator = (r: ReplayRow) => request(r).initiator
const durationText = (r: ReplayRow) => duration(request(r).duration)
const none = () => ''
const trace = (r: ReplayRow) => r.traceId ?? ''

const rowId = (r: ReplayRow) => r.id

const DETAIL_TABS = ['Headers', 'Payload', 'Response', 'Timing', 'Trace'] as const
type DetailTab = (typeof DETAIL_TABS)[number]

const eq = (a: unknown, b: unknown) => a === b
const entries = (h: Record<string, string> | undefined) =>
  Object.entries(h ?? {}).map(([name, value]) => ({ name, value }))

const HeadersTab: TOC<{ Args: { request: Request; recorded: boolean } }> = <template>
  {{#if @recorded}}
    <h3 class="bd-inspector-head">Request headers</h3>
    <dl class="bd-kv">{{#each (entries @request.requestHeaders) as |h|}}<dt>{{h.name}}</dt><dd class="bd-mono">{{h.value}}</dd>{{/each}}</dl>
    <h3 class="bd-inspector-head">Response headers</h3>
    <dl class="bd-kv">{{#each (entries @request.responseHeaders) as |h|}}<dt>{{h.name}}</dt><dd class="bd-mono">{{h.value}}</dd>{{/each}}</dl>
  {{else}}
    <p class="bd-inspector-note">Not recorded: the URL is not on the network allow list.</p>
  {{/if}}
</template>

/** The body of a request or of a response, or why it is not there. */
const BodyTab: TOC<{ Args: { body: string | undefined; recorded: boolean } }> = <template>
  {{#if @body}}
    <pre class="bd-stack">{{@body}}</pre>
  {{else if @recorded}}
    <p class="bd-inspector-note">No body, or bodies are off in the capture rules.</p>
  {{else}}
    <p class="bd-inspector-note">Not recorded: the URL is not on the network allow list</p>
  {{/if}}
</template>

const TimingTab: TOC<{ Args: { request: Request; start: string } }> = <template>
  <dl class="bd-kv">
    <dt>Start</dt><dd class="bd-mono">{{@start}}</dd>
    <dt>Duration</dt><dd class="bd-mono">{{duration @request.duration}}</dd>
    <dt>Request size</dt><dd class="bd-mono">{{@request.requestSize}} B</dd>
    <dt>Response size</dt><dd class="bd-mono">{{@request.responseSize}} B</dd>
    <dt>Initiator</dt><dd class="bd-mono">{{@request.initiator}}</dd>
  </dl>
</template>

const TraceSpans: TOC<{ Args: { panel: ReplayNetwork; request: Request; spans: SpanRecord[] } }> = <template>
  <p class="bd-inspector-note">Trace <span class="bd-mono">{{@request.traceId}}</span> · <LinkTo @route="trace" @model={{@request.traceId}} @query={{hash span=@request.spanId}} data-test-open-the-trace>Open the trace</LinkTo></p>
  <TraceWaterfall @spans={{@spans}} aria-label="Trace of the request" />
  {{#each @panel.trace.logs as |l|}}
    <p class="bd-inspector-note" data-test-trace-log>Log: <span class="bd-mono">{{l.severityText}} {{l.body}}</span></p>
  {{/each}}
  {{#each @panel.flags as |f|}}
    <p class="bd-inspector-note" data-test-trace-flag>Flag <span class="bd-mono">{{f}}</span></p>
  {{/each}}
</template>

const TraceTab: TOC<{ Args: { panel: ReplayNetwork; request: Request } }> = <template>
  {{#if @panel.tooOld}}
    <p class="bd-inspector-note" data-test-trace-note>The trace is older than the trace retention (14 days)</p>
  {{else if @request.traceId}}
    {{#if @panel.trace.spans.length}}
      <TraceSpans @panel={{@panel}} @request={{@request}} @spans={{@panel.trace.spans}} />
    {{else if @panel.trace.failed}}
      <p class="bd-inspector-note" data-test-trace-note>The trace could not be loaded.</p>
    {{else if @panel.trace}}
      <p class="bd-inspector-note" data-test-trace-note>The trace is not kept (sampling or retention)</p>
    {{else}}
      <p class="bd-inspector-note">Loading the trace…</p>
    {{/if}}
  {{else}}
    <p class="bd-inspector-note" data-test-trace-note>This request has no trace: it comes from Resource Timing.</p>
  {{/if}}
</template>

const Detail: TOC<{ Args: { panel: ReplayNetwork; request: Request } }> = <template>
  {{#if (eq @panel.detail "Headers")}}
    <HeadersTab @request={{@request}} @recorded={{@panel.recorded}} />
  {{else if (eq @panel.detail "Payload")}}
    <BodyTab @body={{@request.requestBody}} @recorded={{@panel.recorded}} />
  {{else if (eq @panel.detail "Response")}}
    <BodyTab @body={{@request.responseBody}} @recorded={{@panel.recorded}} />
  {{else if (eq @panel.detail "Timing")}}
    <TimingTab @request={{@request}} @start={{@panel.startText}} />
  {{else}}
    <TraceTab @panel={{@panel}} @request={{@request}} />
  {{/if}}
</template>

const RequestDetail: TOC<{ Args: { panel: ReplayNetwork; request: Request; level: ReplayRow['level'] } }> = <template>
  <section class="bd-inspector-detail" aria-label="Request details" data-test-request-detail>
    <h2 class="bd-inspector-title"><span class="bd-mono">{{@request.method}} {{@request.url}}</span> <span class="bd-signal" data-tone={{if @level "error"}}>{{if @request.status @request.status "failed"}}</span></h2>
    <div class="bd-subtabs" role="tablist" aria-label="Request details">
      {{#each DETAIL_TABS as |t|}}
        <button type="button" role="tab" aria-selected={{if (eq t @panel.detail) "true" "false"}} data-test-detail-tab={{t}} {{on "click" (fn @panel.openDetail t)}}>{{t}}</button>
      {{/each}}
    </div>
    <div role="tabpanel" aria-label={{@panel.detail}} data-test-detail {{@panel.loadTrace}}>
      <Detail @panel={{@panel}} @request={{@request}} />
    </div>
  </section>
</template>

const RequestGrid: TOC<{ Args: { panel: ReplayNetwork; onUserScroll: PanelArgs['onUserScroll'] } }> = <template>
  <DataGrid
    @label="Network"
    class="bd-network-grid"
    @rows={{@panel.rows}}
    @rowId={{rowId}}
    @maxRows={{10}}
    @fill={{true}}
    @rowTone={{@panel.tone}}
    @followIndex={{@panel.follow}}
    @onRowActivate={{@panel.activate}}
    @onUserScroll={{@onUserScroll}}
    as |g|
  >
    <g.Column @id="time" @label="Time" @value={{time}} @format={{clock}} @minSize={{96}} @cellKind="cheap">
      <:cell as |c|><span class="bd-mono">{{c.text}}</span></:cell>
    </g.Column>
    <g.Column @id="name" @label="Name" @value={{nameOf}} @flex={{3}} @minSize={{120}} @cellKind="cheap">
      <:cell as |c|><span class="bd-mono">{{c.text}}</span></:cell>
    </g.Column>
    <g.Column @id="status" @label="Status" @value={{status}} @minSize={{60}} />
    <g.Column @id="type" @label="Type" @value={{initiator}} @minSize={{64}} />
    <g.Column @id="duration" @label="Duration" @value={{durationText}} @align="end" @minSize={{76}} />
    <g.Column @id="waterfall" @label="Waterfall" @value={{none}} @minSize={{80}}>
      <:cell as |c|><span class="bd-wf" aria-hidden="true"><i style={{@panel.barStyle c.data}}></i></span></:cell>
    </g.Column>
    <g.Column @id="trace" @label="Trace" @value={{trace}} @minSize={{124}}>
      <:cell as |c|><TraceLinkCell @row={{c.data}} /></:cell>
    </g.Column>
  </DataGrid>
</template>

const Requests: TOC<{ Args: { panel: ReplayNetwork; onUserScroll: PanelArgs['onUserScroll'] } }> = <template>
  <div class="bd-inspector-tools">
    <Input type="search" placeholder="Filter: text, status:402, method:post, domain:" aria-label="Filter requests" value={{@panel.query}} {{on "input" @panel.search}} />
    <Segmented aria-label="Types" @value={{@panel.type}} @options={{TYPES}} @onChange={{@panel.setType}} />
  </div>
  {{#if @panel.rows.length}}
    <RequestGrid @panel={{@panel}} @onUserScroll={{@onUserScroll}} />
  {{else}}
    <p class="bd-inspector-note" data-test-empty>No request matches.</p>
  {{/if}}
  {{#if @panel.req}}
    <RequestDetail @panel={{@panel}} @request={{@panel.req}} @level={{@panel.chosen.level}} />
  {{/if}}
</template>

/**
 * The Network tab (FR-8): each request as a grid row, with type chips and a filter with fields.
 * A failed request (status 0, or 400 and more) is red. The selected request shows the detail tabs
 * Headers, Payload, Response, Timing and Trace. Trace shows the backend spans of the request,
 * its logs and its flag checks.
 */
export default class ReplayNetwork extends Component<{ Args: PanelArgs }> {
  @service declare api: ApiService
  @service declare session: SessionService
  @tracked query = ''
  @tracked type = 'all'
  @tracked detail: DetailTab = 'Headers'
  /** The last trace that loaded. `failed`: the request for it gave an error. */
  @tracked loaded: { spans: SpanRecord[]; logs: LogRecord[]; for: string; failed: boolean } | null = null
  #loading = ''

  get all() {
    return this.args.clock.index.network
  }

  /** The waterfall bar of a request: its start and its duration in the replay. */
  barStyle = (r: ReplayRow) => {
    const totalMs = Math.max(1, this.args.clock.duration)
    return htmlSafe(
      `left:${Math.min(100, (r.time / totalMs) * 100).toFixed(2)}%;width:${Math.max(1, (request(r).duration / totalMs) * 100).toFixed(2)}%`,
    )
  }

  get rows(): ReplayRow[] {
    const keep = TYPE_OF[this.type] ?? TYPE_OF.all!
    const match = networkFilter(this.query)
    return this.all.filter(r => keep(r) && match(r))
  }

  get tone() {
    const base = rowTone(this.rows, this.args.clock.time, this.args.selected)
    return (r: ReplayRow) => {
      const tone = base(r)
      return failed(r) && tone !== 'selected' ? `${tone} failed` : tone
    }
  }

  get follow() {
    return this.args.follow ? currentIndex(this.rows, this.args.clock.time) : null
  }

  get chosen() {
    return this.all.find(r => r.id === this.args.selected)
  }

  get req() {
    return this.chosen ? request(this.chosen) : null
  }

  get startText() {
    return clockText(this.chosen?.time ?? 0)
  }

  get recorded() {
    return this.req?.detail === 'recorded'
  }

  get tooOld() {
    return this.req ? Date.now() - this.req.start > TRACE_DAYS * 86_400_000 : false
  }

  /** The trace of the selected request, when it is loaded. */
  get trace() {
    return this.loaded && this.loaded.for === this.req?.traceId ? this.loaded : null
  }

  get flags() {
    const out: string[] = []
    for (const span of this.trace?.spans ?? []) {
      for (const [key, value] of Object.entries(span.attributes)) {
        if (key.startsWith('feature_flag.')) out.push(`${key.slice(13)} = ${value}`)
      }
    }
    return [...new Set(out)]
  }

  search = (event: Event) => (this.query = (event.target as HTMLInputElement).value)
  setType = (type: string) => (this.type = type)
  activate = (id: string) => {
    const row = this.rows.find(r => r.id === id)
    if (!row) return
    this.#forgetFailure()
    this.args.onSelect(row)
  }

  openDetail = (tab: DetailTab) => {
    this.#forgetFailure()
    this.detail = tab
  }

  /** A click on the request or on a tab lets a trace that did not load load again. */
  #forgetFailure() {
    if (this.loaded?.failed) this.loaded = null
  }

  /**
   * Loads the spans and the logs of the trace of the request that the Trace tab shows, one time
   * for each request. A row click, a link and the Back button all change the request.
   */
  loadTrace = modifier(() => {
    const req = this.req
    const id = req?.traceId
    if (this.detail !== 'Trace' || !req || !id || this.tooOld) return
    if (this.loaded?.for === id || this.#loading === id) return
    this.#loading = id
    const env = this.session.environment
    const done = (spans: SpanRecord[], logs: LogRecord[], failed: boolean) => {
      // The answer for an older request must not replace the answer for the request of now.
      if (this.#loading !== id) return
      this.#loading = ''
      this.loaded = { spans, logs, for: id, failed }
    }
    void waitForPromise(
      Promise.all([
        this.api.trace(env, id),
        this.api.traceLogs(env, id, new Date(req.start).toISOString()).catch(() => []),
      ]).then(
        ([spans, logs]) => done(spans, logs, false),
        () => done([], [], true),
      ),
    )
  })

  <template>
    {{#if this.all.length}}
      <Requests @panel={{this}} @onUserScroll={{@onUserScroll}} />
    {{else}}
      <p class="bd-inspector-note" data-test-empty>This replay was recorded by an SDK before 0.6. It has no console or network data.</p>
    {{/if}}
  </template>
}
