import Component from '@glimmer/component'
import { tracked } from '@glimmer/tracking'
import { hash } from '@ember/helper'
import { LinkTo } from '@ember/routing'
import { service } from '@ember/service'
import { waitForPromise } from '@ember/test-waiters'
import type { SpanRecord } from '@benchdog-ts/core'

import FlameGraph from './flame-graph.gts'
import Segmented from './segmented.gts'
import SpanPanel from './span-panel.gts'
import TraceWaterfall from './trace-waterfall.gts'
import { TraceModel } from '../trace-model.ts'
import type { ReplayRow } from '../replay-index.ts'
import type { ReplayClock } from '../replay-clock.ts'
import type ApiService from '../services/api.ts'
import type ReplayTracesService from '../services/replay-traces.ts'
import type SessionService from '../services/session.ts'

/** The start and the end of a span, in ms since the epoch. */
const startOf = (span: SpanRecord) => Date.parse(span.timestamp)
const endOf = (span: SpanRecord) => startOf(span) + span.durationNs / 1e6

const eq = (a: unknown, b: unknown) => a === b
const EMPTY: never[] = []

/** The span at a time: of the spans that cover it, the one that starts last (the deepest). */
export function spanAt(spans: readonly SpanRecord[], at: number): SpanRecord | undefined {
  let found: SpanRecord | undefined
  for (const span of spans)
    if (startOf(span) <= at && at < endOf(span) && (!found || startOf(span) >= startOf(found)))
      found = span
  return found
}

/** A row's trace: the trace id and the span id (or `''` for the root span). */
interface Target {
  traceId: string
  spanId: string
}

const VIEWS = [
  { value: 'flame', label: 'Flame graph' },
  { value: 'waterfall', label: 'Waterfall' },
]

/**
 * The trace beside the replay (FR-18, and FR-9 of the code links PRD). It follows the selection:
 * the trace that "Open trace" chose, else the trace of the selected row, else the newest kept
 * trace that started before the playhead. It shows the flame graph (or the waterfall) and a
 * compact span panel. The span at the playhead has a highlight in the waterfall, and a click on a
 * span seeks the replay to its start. "Open full page" opens the trace page at the selected span.
 */
export default class ReplayTracePanel extends Component<{
  Element: HTMLElement
  Args: { clock: ReplayClock; row?: string }
}> {
  @service declare api: ApiService
  @service declare session: SessionService
  @service('replay-traces') declare traces: ReplayTracesService
  @tracked private loaded: { traceId: string; spans: SpanRecord[] } | null = null
  @tracked private picked: Target | null = null
  @tracked view = 'flame'
  @tracked zoom = { from: 0, to: 0 }
  private loading = ''

  get #rows(): ReplayRow[] {
    const index = this.args.clock.index
    return [...index.activity, ...index.network, ...index.errors]
  }

  #kept(row: ReplayRow): boolean {
    const start = (row.payload as { start?: number } | undefined)?.start ?? Date.now()
    return Boolean(row.traceId) && this.traces.isKept(row.traceId!, start)
  }

  /** The newest row at or before the playhead with a trace that the backend keeps. */
  #newest(): ReplayRow | undefined {
    let newest: ReplayRow | undefined
    for (const r of this.#rows)
      if (r.traceId && r.time <= this.args.clock.time && (!newest || r.time >= newest.time) && this.#kept(r))
        newest = r
    return newest
  }

  /** The trace of the panel, and the span that its source chose. */
  get target(): Target | null {
    if (this.traces.opened) return this.traces.opened
    const row = this.args.row ? this.#rows.find(r => r.id === this.args.row) : undefined
    if (row?.traceId) return { traceId: row.traceId, spanId: row.spanId ?? '' }
    const newest = this.#newest()
    return newest ? { traceId: newest.traceId!, spanId: newest.spanId ?? '' } : null
  }

  get opened(): Target | null {
    const target = this.target
    if (!target) return null
    return this.picked?.traceId === target.traceId ? this.picked : target
  }

  /** The spans of the trace. It loads them one time for each trace. */
  get spans(): SpanRecord[] | null {
    const traceId = this.target?.traceId
    if (!traceId) return null
    if (this.loaded?.traceId === traceId) return this.loaded.spans
    if (this.loading !== traceId) {
      /* eslint-disable ember/no-side-effects -- the getter starts one load for each trace; the answer sets the fields later */
      this.loading = traceId
      void waitForPromise(
        this.api
          .trace(this.session.environment, traceId)
          .catch(() => [] as SpanRecord[])
          .then(spans => {
            if (this.target?.traceId === traceId) {
              this.loaded = { traceId, spans }
              this.zoom = { from: 0, to: 0 }
            }
          }),
      )
      /* eslint-enable ember/no-side-effects */
    }
    return null
  }

  /** What the panel shows: no trace yet, the load, a trace that is not kept, or the spans. */
  get state(): 'none' | 'loading' | 'gone' | 'ready' {
    if (!this.target) return 'none'
    const spans = this.spans
    if (!spans) return 'loading'
    return spans.length ? 'ready' : 'gone'
  }

  get readySpans(): SpanRecord[] {
    return this.spans ?? []
  }

  get model(): TraceModel {
    return new TraceModel(this.readySpans)
  }

  /** The id of the selected span: the chosen span, else the root span. */
  get selectedId(): string {
    const id = this.opened?.spanId
    return id && this.model.node(id) ? id : (this.model.root?.span.spanId ?? '')
  }

  get node() {
    return this.model.node(this.selectedId) ?? this.model.root
  }

  /** The id of the span at the playhead. */
  get current(): string | undefined {
    const spans = this.spans
    if (!spans) return undefined
    return spanAt(spans, this.args.clock.index.start + this.args.clock.time)?.spanId
  }

  /** Selects a span, and seeks the replay to its start, paused. */
  seek = (spanId: string) => {
    const traceId = this.target?.traceId
    if (traceId) this.picked = { traceId, spanId }
    this.traces.select(spanId)
    const span = this.spans?.find(s => s.spanId === spanId)
    if (span) this.args.clock.pauseAt(startOf(span) - this.args.clock.index.start)
  }

  setView = (view: string) => {
    this.view = view
  }

  setZoom = (from: number, to: number) => {
    this.zoom = { from, to }
  }

  <template>
    <section class="bd-trace-panel" role="region" aria-label="Trace beside the replay" data-test-trace-panel ...attributes>
      <div class="bd-trace-panel-head">
        <h2 class="bd-inspector-title">Trace</h2>
        {{#if this.opened}}
          <span class="bd-mono bd-muted bd-trace-panel-id" data-test-trace-panel-id>{{this.opened.traceId}}</span>
          <LinkTo @route="trace" @model={{this.opened.traceId}} @query={{hash span=this.selectedId}} class="bd-trace-panel-full" data-test-open-full-page>Open full page</LinkTo>
        {{/if}}
      </div>
      <div class="bd-trace-panel-body">
        {{#if (eq this.state "ready")}}
          <Segmented aria-label="Trace view" class="bd-trace-panel-views" data-test-trace-views @value={{this.view}} @options={{VIEWS}} @onChange={{this.setView}} />
          {{#if (eq this.view "flame")}}
            <FlameGraph class="bd-flame-compact" @trace={{this.model}} @selected={{this.selectedId}} @onSelect={{this.seek}} @from={{this.zoom.from}} @to={{this.zoom.to}} @onZoom={{this.setZoom}} @dimmed={{null}} @critical={{false}} />
          {{else}}
            <TraceWaterfall @spans={{this.readySpans}} @selected={{this.selectedId}} @current={{this.current}} @onSelect={{this.seek}} />
          {{/if}}
          {{#if this.node}}
            <SpanPanel class="bd-span-panel-compact" @node={{this.node}} @logs={{EMPTY}} @replayId="" />
          {{/if}}
        {{else if (eq this.state "gone")}}
          <p class="bd-inspector-note" data-test-trace-panel-message>The trace is not kept (sampling or retention).</p>
        {{else if (eq this.state "loading")}}
          <p class="bd-inspector-note" data-test-trace-panel-message>Loading the trace</p>
        {{else}}
          <p class="bd-inspector-note" data-test-trace-panel-message>No trace started before the playhead. Select a row with a trace to see it here.</p>
        {{/if}}
      </div>
    </section>
  </template>
}
