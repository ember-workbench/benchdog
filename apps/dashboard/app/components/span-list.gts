import type { TOC } from '@ember/component/template-only'
import { htmlSafe } from '@ember/template'

import DataGrid from './data-grid.gts'
import { durationText, serviceColor } from '../trace-model.ts'
import type { SpanGroup, TraceModel } from '../trace-model.ts'

const service = (g: SpanGroup) => g.service
const name = (g: SpanGroup) => g.name
const count = (g: SpanGroup) => g.count
const mean = (g: SpanGroup) => g.meanMs
const exec = (g: SpanGroup) => g.execMs
const percent = (g: SpanGroup) => g.percent
const ms = (value: unknown) => durationText(Number(value))
const pct = (value: unknown) => `${String(value)}%`
const rowId = (g: SpanGroup) => g.slowest.id
const dot = (g: SpanGroup) => htmlSafe(`--c:${serviceColor(g.service)}`)
const bar = (g: SpanGroup) => htmlSafe(`--c:${serviceColor(g.service)};width:${Math.max(g.percent, 1)}%`)

/**
 * The span list of a trace (FR-4): one row for each service and span name, with the count, the
 * mean duration, the exec time and its percent, the most exec time first. A click on a row selects
 * its slowest span.
 */
const SpanList: TOC<{
  Element: HTMLElement
  Args: { trace: TraceModel; onSelect: (spanId: string) => void }
}> = <template>
  <DataGrid @label="Span list" @rows={{@trace.groups}} @rowId={{rowId}} @maxRows={{14}} @onRowActivate={{@onSelect}} ...attributes as |g|>
    <g.Column @id="service" @at="meta" @label="Service" @value={{service}} @sortable={{true}} @minSize={{120}}>
      <:cell as |c|><span class="bd-svc" style={{dot c.data}}><i aria-hidden="true"></i>{{c.data.service}}</span></:cell>
    </g.Column>
    <g.Column @id="name" @at="title" @label="Span" @value={{name}} @sortable={{true}} @flex={{3}} @minSize={{160}}>
      <:cell as |c|><span class="bd-mono">{{c.data.name}}</span>{{#if c.data.errors}} <span class="bd-count" data-tone="error" aria-label="{{c.data.errors}} errors">{{c.data.errors}}</span>{{/if}}</:cell>
    </g.Column>
    <g.Column @id="count" @at="fact" @label="Spans" @value={{count}} @sortable={{true}} @align="end" @minSize={{72}} />
    <g.Column @id="mean" @at="fact" @label="Mean" @value={{mean}} @format={{ms}} @sortable={{true}} @align="end" @minSize={{88}} />
    <g.Column @id="exec" @at="end" @label="Exec time" @value={{exec}} @format={{ms}} @sortable={{true}} @align="end" @minSize={{100}} />
    <g.Column @id="percent" @label="% exec" @value={{percent}} @format={{pct}} @sortable={{true}} @minSize={{112}}>
      <:cell as |c|><span class="bd-pct">{{c.text}}<span class="bd-pct-bar" aria-hidden="true"><b style={{bar c.data}}></b></span></span></:cell>
    </g.Column>
  </DataGrid>
</template>

export default SpanList
