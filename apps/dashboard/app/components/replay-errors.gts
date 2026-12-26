import Component from '@glimmer/component'
import type { TOC } from '@ember/component/template-only'
import { tracked } from '@glimmer/tracking'
import { LinkTo } from '@ember/routing'
import { service } from '@ember/service'
import { waitForPromise } from '@ember/test-waiters'
import { modifier } from 'ember-modifier'

import DataGrid from './data-grid.gts'
import TraceLinkCell from './trace-link-cell.gts'
import { currentIndex, rowTone } from '../replay-panels.ts'
import type { PanelArgs } from '../replay-panels.ts'
import { clockText } from '../replay-index.ts'
import type { ReplayRow } from '../replay-index.ts'
import type ApiService from '../services/api.ts'
import type { ReplayError } from '../services/api.ts'
import type SessionService from '../services/session.ts'

const rowId = (r: ReplayRow) => r.id
const eq = (a: unknown, b: unknown) => a === b
const plus = (a: number, b: number) => a + b
const time = (r: ReplayRow) => r.time
const clock = (v: unknown) => clockText(Number(v))
const text = (r: ReplayRow) => r.text
const trace = (r: ReplayRow) => r.traceId ?? ''

const CodeLines: TOC<{ Args: { code: NonNullable<ReplayError['code']> } }> = <template>
  <div class="bd-code" role="region" tabindex="0" aria-label="Code at {{@code.file}} line {{@code.hit}}" data-test-code>
    {{#each @code.lines as |line i|}}
      <div data-hit={{if (eq (plus @code.start i) @code.hit) "true"}}><span>{{plus @code.start i}}</span><span>{{line}}</span></div>
    {{/each}}
  </div>
</template>

const Frames: TOC<{ Args: { record: ReplayError } }> = <template>
  <dl class="bd-kv" data-test-frames>
    {{#each @record.frames as |f|}}
      <dt>at {{if f.function f.function "?"}}</dt>
      <dd class="bd-mono">{{f.file}}:{{f.line}}:{{f.column}}</dd>
    {{/each}}
  </dl>
</template>

const RecordHead: TOC<{ Args: { record: ReplayError } }> = <template>
  <p class="bd-inspector-note">
    <LinkTo @route="issue" @model={{@record.fingerprint}}>Open the issue</LinkTo>
    · {{@record.issueEvents}} events
  </p>
  {{#if @record.code}}
    <h2 class="bd-inspector-head">Stack (source maps of release {{@record.release}})</h2>
  {{else}}
    <h2 class="bd-inspector-head">Stack</h2>
    <p class="bd-inspector-note" data-test-no-source-map>No source map for release {{@record.release}}</p>
  {{/if}}
</template>

/**
 * The Errors tab (FR-9): the errors of the replay, from its Benchdog events and from the error
 * records with its id while the log retention keeps them. The selected error shows its stack with
 * the source maps of its release, and 5 lines of code around the top frame.
 */
export default class ReplayErrors extends Component<{
  Args: PanelArgs & { replayId: string }
}> {
  @service declare api: ApiService
  @service declare session: SessionService
  @tracked records: ReplayError[] = []
  @tracked loaded = false

  load = modifier(() => {
    void waitForPromise(
      this.api
        .replayErrors(this.session.environment, this.args.replayId)
        .catch(() => [] as ReplayError[])
        .then(records => {
          this.records = records
          this.loaded = true
        }),
    )
  })

  /** The record of the API for a row: the error at the same time (to 1 s), with the same type. */
  recordOf = (row: ReplayRow): ReplayError | undefined => {
    const start = this.args.clock.index.start
    return this.records.find(
      e =>
        Math.abs(Date.parse(e.time) - start - row.time) <= 1000 && row.text.startsWith(e.type),
    )
  }

  /** The rows: the Benchdog errors, and the error records that no Benchdog event has. */
  get rows(): ReplayRow[] {
    const index = this.args.clock.index
    const rows = [...index.errors]
    for (const e of this.records) {
      const time = Date.parse(e.time) - index.start
      if (rows.some(r => Math.abs(r.time - time) <= 1000 && r.text.startsWith(e.type))) continue
      rows.push({
        id: `error-${Math.round(time)}`,
        kind: 'error',
        time,
        text: `${e.type}: ${e.message}`,
        level: 'error',
        ...(e.traceId ? { traceId: e.traceId, spanId: e.spanId } : {}),
      })
    }
    return rows.sort((a, b) => a.time - b.time)
  }

  /** The events of the issue of a row, from the error record of the API. */
  issueText = (r: ReplayRow) => {
    const record = this.recordOf(r)
    return record ? `${record.issueEvents} events` : ''
  }

  get tone() {
    return rowTone(this.rows, this.args.clock.time, this.args.selected)
  }

  get follow() {
    return this.args.follow ? currentIndex(this.rows, this.args.clock.time) : null
  }

  get chosen() {
    return this.rows.find(r => r.id === this.args.selected)
  }

  get record() {
    return this.chosen ? this.recordOf(this.chosen) : undefined
  }

  activate = (id: string) => {
    const row = this.rows.find(r => r.id === id)
    if (row) this.args.onSelect(row)
  }

  <template>
    <div {{this.load}}></div>
    {{#if this.rows.length}}
      <DataGrid
        @label="Errors"
        @rows={{this.rows}}
        @rowId={{rowId}}
        @maxRows={{8}}
        @fill={{true}}
        @rowTone={{this.tone}}
        @followIndex={{this.follow}}
        @onRowActivate={{this.activate}}
        @onUserScroll={{@onUserScroll}}
        as |g|
      >
        <g.Column @id="time" @label="Time" @value={{time}} @format={{clock}} @minSize={{96}} @cellKind="cheap">
          <:cell as |c|><span class="bd-mono">{{c.text}}</span></:cell>
        </g.Column>
        <g.Column @id="error" @label="Error" @value={{text}} @flex={{3}} @minSize={{200}} />
        <g.Column @id="issue" @label="Issue" @value={{this.issueText}} @minSize={{96}} />
        <g.Column @id="trace" @label="Trace" @value={{trace}} @minSize={{124}}>
          <:cell as |c|><TraceLinkCell @row={{c.data}} /></:cell>
        </g.Column>
      </DataGrid>
    {{else}}
      <p class="bd-inspector-note" data-test-empty>No errors in this replay.</p>
    {{/if}}
    {{#if this.chosen}}
      <section class="bd-inspector-detail" aria-label="Error details" data-test-error-detail>
        {{#if this.record}}
          <RecordHead @record={{this.record}} />
          <Frames @record={{this.record}} />
          {{#if this.record.code}}
            <CodeLines @code={{this.record.code}} />
          {{/if}}
        {{else if this.loaded}}
          <p class="bd-inspector-note">The error record is older than the log retention (14 days), or the backend has no record of it.</p>
        {{/if}}
      </section>
    {{/if}}
  </template>
}
