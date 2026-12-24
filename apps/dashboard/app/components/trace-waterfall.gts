import Component from '@glimmer/component'
import type { TOC } from '@ember/component/template-only'
import { fn, hash } from '@ember/helper'
import { on } from '@ember/modifier'
import { LinkTo } from '@ember/routing'
import { htmlSafe } from '@ember/template'
import { modifier } from 'ember-modifier'
import { tracked } from '@glimmer/tracking'
import { cached } from '@glimmer/tracking'
import type { SpanRecord } from '@benchdog-ts/core'

import { TraceModel, durationText, serviceColor } from '../trace-model.ts'
import type { TraceNode } from '../trace-model.ts'

/** One row of the waterfall: a span, its depth, and its bar as percentages of the trace. */
interface Row {
  span: SpanRecord
  node: TraceNode
  depth: number
  bar: ReturnType<typeof htmlSafe>
  indent: ReturnType<typeof htmlSafe>
  color: ReturnType<typeof htmlSafe>
  duration: string
  ai: string
  /** The spans under a collapsed row, or 0. */
  hidden: number
}

/** The row height of the waterfall, in px: the virtual rows use it (NFR-1). */
const ROW_PX = 30
/** More rows than this: only the rows in view are in the DOM (NFR-1). */
const VIRTUAL_ABOVE = 200

const ms = (ns: number) => `${(ns / 1e6).toFixed(1)} ms`

/** The start of a span in nanoseconds from its ISO time (which has nanoseconds). */
const nanos = (s: SpanRecord) =>
  Date.parse(s.timestamp) * 1e6 + Number(s.timestamp.slice(23, 29).padEnd(6, '0') || 0)

/** The model, the tokens and the cost of an AI span (OTel GenAI conventions), or `''`. */
export function aiSummary(a: Record<string, string>): string {
  const model = a['gen_ai.response.model'] || a['gen_ai.request.model']
  if (!model) return ''
  const input = a['gen_ai.usage.input_tokens']
  const output = a['gen_ai.usage.output_tokens']
  const tokens = input || output ? ` · ${input ?? 0} in / ${output ?? 0} out` : ''
  const cost = a['benchdog.gen_ai.cost_usd']
    ? ` · $${Number(a['benchdog.gen_ai.cost_usd']).toFixed(6)}`
    : ''
  return `${model}${tokens}${cost}`
}

const isSelected = (span: SpanRecord, selected: string | undefined) =>
  Boolean(selected) && span.spanId === selected

/** The replay of a span (`benchdog.replay.id`), or `''`. */
const replayOf = (span: SpanRecord) => span.attributes['benchdog.replay.id'] ?? ''

const Toggle: TOC<{ Args: { row: Row; waterfall: TraceWaterfall } }> = <template>
  {{#if @row.node.children.length}}
    <button type="button" class="bd-waterfall-toggle" aria-expanded={{if (@waterfall.isCollapsed @row.node) "false" "true"}} aria-label="Collapse or expand {{@row.span.name}}" data-test-toggle-span={{@row.span.name}} {{on "click" (fn @waterfall.toggle @row.node.id)}}></button>
  {{else}}
    <span class="bd-waterfall-toggle-gap"></span>
  {{/if}}
</template>

const SpanName: TOC<{
  Args: {
    row: Row
    waterfall: TraceWaterfall
    selected: string | undefined
    onSelect: TraceWaterfall['args']['onSelect']
  }
}> = <template>
  {{#if @onSelect}}
    <button type="button" class="bd-waterfall-pick bd-mono" data-test-pick-span={{@row.span.name}} aria-pressed={{if (isSelected @row.span @selected) "true" "false"}} {{on "click" (fn @waterfall.pick @row.span.spanId)}}>{{@row.span.name}}</button>
  {{else}}
    <span class="bd-mono">{{@row.span.name}}</span>
  {{/if}}
</template>

const WatchLink: TOC<{ Args: { span: SpanRecord } }> = <template>
  {{#if (replayOf @span)}}
    <LinkTo @route="replay" @model={{replayOf @span}} @query={{hash at=@span.timestamp row=@span.spanId t=null tab=null}} class="bd-waterfall-watch" aria-label="Watch at this span: {{@span.name}}" data-test-watch-at-span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z" /></svg></LinkTo>
  {{/if}}
</template>

const NameCell: TOC<{
  Args: {
    row: Row
    waterfall: TraceWaterfall
    selected: string | undefined
    onSelect: TraceWaterfall['args']['onSelect']
    replayLinks: boolean | undefined
  }
}> = <template>
  <span class="bd-waterfall-name" style={{@row.indent}}>
    <Toggle @row={{@row}} @waterfall={{@waterfall}} />
    <i class="bd-waterfall-color" style={{@row.color}} aria-hidden="true"></i>
    {{#if @row.node.error}}<span class="bd-waterfall-error" role="img" aria-label="Error"></span>{{/if}}
    <SpanName @row={{@row}} @waterfall={{@waterfall}} @selected={{@selected}} @onSelect={{@onSelect}} />
    {{#if @replayLinks}}
      <WatchLink @span={{@row.span}} />
    {{/if}}
    <span class="bd-muted">{{@row.node.service}}</span>
    {{#if @row.hidden}}<span class="bd-muted" data-test-hidden-count>· {{@row.hidden}} hidden</span>{{/if}}
    {{#if @row.ai}}<span class="bd-waterfall-ai">{{@row.ai}}</span>{{/if}}
  </span>
</template>

const Tools: TOC<{ Args: { waterfall: TraceWaterfall } }> = <template>
  <div class="bd-waterfall-tools">
    <button type="button" class="bd-button-link" {{on "click" @waterfall.collapseAll}} data-test-collapse-all>Collapse all</button>
    <button type="button" class="bd-button-link" {{on "click" @waterfall.expandAll}} data-test-expand-all>Expand all</button>
    <span class="bd-waterfall-axis bd-muted" data-test-waterfall-axis>{{@waterfall.axis}}</span>
  </div>
</template>

/**
 * The spans of a trace as a waterfall: each child under its parent, in start order, with a bar
 * for its time in the trace. AI spans show the model, the tokens and the cost.
 */
export default class TraceWaterfall extends Component<{
  Element: HTMLElement
  Args: {
    spans: SpanRecord[]
    /** The id of the selected span: it has an outline, and it scrolls into view (FR-16). */
    selected?: string
    /** Called with the id of a span that the user picks. */
    onSelect?: (spanId: string) => void
    /** Each browser span of a replay gets "Watch at this span" (FR-16). */
    replayLinks?: boolean
    /** The id of the span at the playhead of the replay beside it: it has a highlight (FR-18). */
    current?: string
    /** Show the outline of the critical path (FR-3). */
    critical?: boolean
    /** Show "Collapse all" and "Expand all" (the trace page). */
    controls?: boolean
  }
}> {
  /** The ids of the collapsed spans. */
  @tracked collapsed = new Set<string>()
  @tracked scrollTop = 0
  @tracked viewHeight = 600

  @cached
  get trace() {
    return new TraceModel(this.args.spans)
  }

  toggle = (id: string) => {
    const next = new Set(this.collapsed)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    this.collapsed = next
  }

  collapseAll = () => {
    this.collapsed = new Set(this.trace.nodes.filter(n => n.children.length).map(n => n.id))
  }

  expandAll = () => {
    this.collapsed = new Set()
  }

  get axis() {
    return `0 ms – ${durationText(this.trace.totalMs)}`
  }

  /** The rows in view: all rows, or with more than 200 rows, the rows in the scroll window. */
  get shown(): { rows: Row[]; before: ReturnType<typeof htmlSafe>; after: ReturnType<typeof htmlSafe> } {
    const rows = this.rows
    const none = htmlSafe('')
    if (rows.length <= VIRTUAL_ABOVE) return { rows, before: none, after: none }
    const first = Math.max(0, Math.floor(this.scrollTop / ROW_PX) - 10)
    const last = Math.min(rows.length, Math.ceil((this.scrollTop + this.viewHeight) / ROW_PX) + 10)
    return {
      rows: rows.slice(first, last),
      before: htmlSafe(`height:${first * ROW_PX}px`),
      after: htmlSafe(`height:${(rows.length - last) * ROW_PX}px`),
    }
  }

  get virtual() {
    return this.rows.length > VIRTUAL_ABOVE
  }

  /** Follows the scroll of a long waterfall. */
  follow = modifier((element: HTMLElement) => {
    const update = () => {
      this.scrollTop = element.scrollTop
      this.viewHeight = element.clientHeight || 600
    }
    update()
    element.addEventListener('scroll', update, { passive: true })
    return () => element.removeEventListener('scroll', update)
  })

  isCritical = (node: TraceNode) => Boolean(this.args.critical) && this.trace.critical.has(node.id)
  isCollapsed = (node: TraceNode) => this.collapsed.has(node.id)

  /** Scrolls the selected span into view. */
  reveal = modifier((element: HTMLElement, [selected]: [string | undefined]) => {
    if (!selected) return
    element.querySelector('[data-selected]')?.scrollIntoView({ block: 'nearest' })
  })

  pick = (spanId: string) => this.args.onSelect?.(spanId)

  @cached
  get rows(): Row[] {
    const trace = this.trace
    const total = Math.max(trace.totalMs, 0.001)
    const rows: Row[] = []
    const walk = (node: TraceNode) => {
      const left = (node.startMs / total) * 100
      const width = Math.max((node.durationMs / total) * 100, 0.5)
      const closed = this.collapsed.has(node.id) && node.children.length > 0
      rows.push({
        span: node.span,
        node,
        depth: node.depth,
        bar: htmlSafe(`margin-left: ${left.toFixed(2)}%; width: ${width.toFixed(2)}%`),
        indent: htmlSafe(`padding-left: ${node.depth * 1.25}rem`),
        color: htmlSafe(`--c:${serviceColor(node.service)}`),
        duration: ms(node.span.durationNs),
        ai: aiSummary(node.span.attributes),
        hidden: closed ? node.descendants : 0,
      })
      if (!closed) for (const child of node.children) walk(child)
    }
    for (const root of trace.roots) walk(root)
    return rows
  }

  <template>
    <section class="bd-card bd-waterfall" role="region" aria-label="Trace waterfall" ...attributes>
      {{#if @controls}}
        <Tools @waterfall={{this}} />
      {{/if}}
      <ol class="bd-waterfall-rows" data-virtual={{if this.virtual "true"}} {{this.reveal @selected}} {{this.follow}}>
        {{#if this.virtual}}<li class="bd-waterfall-spacer" style={{this.shown.before}} aria-hidden="true"></li>{{/if}}
        {{#each this.shown.rows key="node.id" as |r|}}
          <li class="bd-waterfall-row" data-status={{r.span.statusCode}} data-depth={{r.depth}} data-selected={{if (isSelected r.span @selected) "true"}} data-current={{if (isSelected r.span @current) "true"}} aria-current={{if (isSelected r.span @selected) "true"}}>
            <NameCell
              @row={{r}}
              @waterfall={{this}}
              @selected={{@selected}}
              @onSelect={{@onSelect}}
              @replayLinks={{@replayLinks}}
            />
            <span class="bd-waterfall-track"><span class="bd-waterfall-bar" style={{r.bar}} data-crit={{if (this.isCritical r.node) "true"}} data-error={{if r.node.error "true"}}></span></span>
            <span class="bd-waterfall-duration">{{r.duration}}</span>
          </li>
        {{/each}}
        {{#if this.virtual}}<li class="bd-waterfall-spacer" style={{this.shown.after}} aria-hidden="true"></li>{{/if}}
      </ol>
    </section>
  </template>
}
