import Component from '@glimmer/component'
import type { TOC } from '@ember/component/template-only'
import { service } from '@ember/service'
import { tracked } from '@glimmer/tracking'
import { registerDestructor, isDestroying } from '@ember/destroyable'
import type Owner from '@ember/owner'
import { hash } from '@ember/helper'
import { on } from '@ember/modifier'
import { LinkTo } from '@ember/routing'
import type RouterService from '@ember/routing/router-service'
import { Form } from '@ember-formwright/ember'
import { codeOrigin } from '@benchdog-ts/core'
import type { CodeHostKind, LogRecord } from '@benchdog-ts/core'

import DataGrid from '../components/data-grid.gts'
import CodeLink from '../components/code-link.gts'
import ListInspector from '../components/list-inspector.gts'
import LevelColumn from '../components/log-level.gts'
import KeyHints, { LIST_KEYS } from '../components/key-hints.gts'
import LogDetail, { logMessage, recordJson } from '../components/log-detail.gts'
import { parseLogSearch, releaseCodeOf } from '../code-links.ts'
import type { StoredReleaseCode } from '../code-links.ts'
import { LogSearch, validateLogSearch } from '../observe.ts'
import PageToolbar from '../components/page-toolbar.gts'
import type LogsController from '../controllers/logs.ts'
import type ApiService from '../services/api.ts'
import type SessionService from '../services/session.ts'

/** The time of day of a record, to the ms: the full time is in its title. */
const clock = (iso: string) => iso.slice(11, 23)
/** The tone of the level badge. */
const eq = (a: unknown, b: unknown) => a === b
const toneOfLevel = (level: string) =>
  /^(ERROR|FATAL)/i.test(level) ? 'error' : /^WARN/i.test(level) ? 'warn' : 'off'
/** The Logs page has no full page for a record, so ↵ opens nothing. */
const KEYS = LIST_KEYS.filter(k => k.does !== 'open')

/**
 * The body; for an error record with no body, its exception; for a RUM record with no body (a
 * page view, a web vital), its kind and values.
 */
const message = (l: LogRecord) => {
  if (l.body) return l.body
  const a = l.attributes
  if (a['exception.type']) return logMessage(l)
  return [a['benchdog.kind'], a['url.path'], a['web_vital.name'], a['web_vital.value']].filter(Boolean).join(' ')
}

const timestamp = (l: LogRecord) => l.timestamp
const serviceName = (l: LogRecord) => l.serviceName
const hasTrace = (l: LogRecord) => (l.traceId ? 'trace' : '')
/** The code of a record as text, for the sort: `<file>:<line>`. */
const codeText = (l: LogRecord) => {
  const o = codeOrigin(l.attributes)
  return o ? `${o.file}${o.line ? `:${o.line}` : ''}` : ''
}
const origin = (l: LogRecord) => codeOrigin(l.attributes)
/** The key of a row. Its index counts from the end, so a new log at the top keeps the selection. */
const rowKey = (logs: LogRecord[], l: LogRecord, index: number) =>
  `${l.timestamp}/${l.spanId}/${logs.length - 1 - index}`
const rowKeys = (logs: LogRecord[]) => logs.map((l, i) => rowKey(logs, l, i))
const keyOf = (logs: LogRecord[], l: LogRecord) => rowKey(logs, l, logs.indexOf(l))
/** The same record in two answers of the live tail. */
const sameRecord = (l: LogRecord) => `${l.timestamp}/${l.spanId}/${l.body}`
/** A link in a row goes to its own page: it does not also select the row. */
const keepRow = (event: Event) => event.stopPropagation()

interface Model {
  logs: LogRecord[]
  q: string
  code: { releases: StoredReleaseCode[]; codeHosts: Record<string, CodeHostKind> } | null
}

const TailState: TOC<{ Args: { page: LogsPage } }> = <template>
  {{#unless (eq @page.tail "off")}}
    <button type="button" class="bd-chip" data-test-tail-pause {{on "click" @page.togglePause}}>{{if (eq @page.tail "live") "Pause" "Resume"}}</button>
    <span class="bd-muted bd-tail-state" role="status">{{if (eq @page.tail "live") "New logs show at the top." "Paused."}}</span>
  {{/unless}}
</template>

const LogGrid: TOC<{ Args: { page: LogsPage; controller: LogsController } }> = <template>
  <section class="bd-card bd-flush-grid">
    <DataGrid @label="Logs" @rows={{@page.logs}} @rowId={{@page.rowId}} @maxRows={{15}} @onRowActivate={{@controller.select}} @rowTone={{@page.tone}} as |g|>
      <g.Column @id="time" @label="Time" @value={{timestamp}} @sortable={{true}} @minSize={{128}}>
        <:cell as |c|><span class="bd-mono" title={{c.data.timestamp}}>{{clock c.data.timestamp}}</span></:cell>
      </g.Column>
      <LevelColumn @g={{g}} />
      <g.Column @id="service" @label="Service" @value={{serviceName}} @sortable={{true}} @minSize={{104}} />
      {{! The message: a link that selects the record (FR-1 of the console PRD). }}
      <g.Column @id="message" @label="Message" @value={{message}} @sortable={{true}} @flex={{4}} @minSize={{200}}>
        <:cell as |c|><LinkTo @route="logs" @query={{hash sel=(keyOf @page.logs c.data)}} class="bd-mono bd-log-message">{{message c.data}}</LinkTo></:cell>
      </g.Column>
      {{! A link to the trace of the log, if it has one. }}
      <g.Column @id="trace" @label="Trace" @value={{hasTrace}} @minSize={{64}}>
        <:cell as |c|>
          {{#if c.data.traceId}}
            <LinkTo @route="trace" @model={{c.data.traceId}} aria-label="Trace of {{message c.data}}" {{on "click" keepRow}}>trace</LinkTo>
          {{/if}}
        </:cell>
      </g.Column>
      {{! The line of code that wrote the record (FR-17). }}
      <g.Column @id="code" @label="Code" @value={{codeText}} @sortable={{true}} @flex={{2}} @minSize={{150}}>
        <:cell as |c|>
          {{#let (origin c.data) as |o|}}
            {{#if o}}<CodeLink @file={{o.file}} @line={{o.line}} @release={{@page.releaseCode c.data}} @hosts={{@page.hosts}} />{{/if}}
          {{/let}}
        </:cell>
      </g.Column>
    </DataGrid>
  </section>
</template>

/** The logs, with the selected record in the inspector (FR-17, and FR-1 of the console PRD). */
export default class LogsPage extends Component<{ Args: { model: Model; controller: LogsController } }> {
  @service declare api: ApiService
  @service declare session: SessionService

  /** The live tail (A-O7-Logs): off, on, or on and paused. */
  @tracked tail: 'off' | 'live' | 'paused' = 'off'
  /** The logs that the tail found for the search in `model`. A new search starts again. */
  @tracked newer: { model: Model; logs: LogRecord[] } | null = null
  #timer: ReturnType<typeof setTimeout> | undefined
  /** The request chain that may run. A new chain makes the older one stop. */
  #chain = 0

  constructor(owner: Owner, args: { model: Model; controller: LogsController }) {
    super(owner, args)
    registerDestructor(this, () => this.#stop())
  }

  /** The logs of the search, with the logs of the tail at the top. */
  get logs(): LogRecord[] {
    const { model } = this.args
    return this.newer?.model === model ? [...this.newer.logs, ...model.logs] : model.logs
  }

  rowId = (l: LogRecord, index: number) => rowKey(this.logs, l, index)

  toggleTail = () => {
    if (this.tail === 'off') this.#start()
    else this.#stop()
  }

  togglePause = () => {
    if (this.tail === 'live') this.#stop('paused')
    else this.#start()
  }

  #start() {
    this.tail = 'live'
    this.#next(++this.#chain)
  }

  #stop(to: 'off' | 'paused' = 'off') {
    this.#chain++
    clearTimeout(this.#timer)
    if (!isDestroying(this)) this.tail = to
  }

  /** A native timer: a run-loop timer makes `settled()` wait for ever in the tests. */
  #next(chain: number) {
    this.#timer = setTimeout(() => void this.#poll(chain), this.args.controller.tailMs)
  }

  /**
   * One request of the tail. The next request starts only when this one ends, so two requests
   * never overlap. A hidden page sends no request.
   */
  async #poll(chain: number) {
    if (chain !== this.#chain) return
    if (!document.hidden) {
      const { model } = this.args
      const shown = this.logs
      try {
        const found = await this.api.searchLogs(this.session.environment, parseLogSearch(model.q), 7, shown[0]?.timestamp)
        if (chain !== this.#chain) return
        const seen = new Set(shown.map(sameRecord))
        const added = found.filter(l => !seen.has(sameRecord(l)))
        // A new search during the request makes this answer old.
        if (added.length && model === this.args.model)
          this.newer = { model, logs: [...added, ...(this.newer?.model === model ? this.newer.logs : [])] }
      } catch {
        // The next request tries again.
      }
    }
    if (chain === this.#chain) this.#next(chain)
  }

  /** `selected` for the row of the record in the inspector. */
  tone = (l: LogRecord) => (l === this.selected ? 'selected' : undefined)

  /** The selected record. */
  get selected(): LogRecord | null {
    const sel = this.args.controller.sel
    return (sel && this.logs.find((l, i) => rowKey(this.logs, l, i) === sel)) || null
  }

  releaseCode = (l: LogRecord) => releaseCodeOf(this.args.model.code?.releases ?? [], l.serviceName, l.resource)

  get hosts() {
    return this.args.model.code?.codeHosts ?? {}
  }

  get selectedCode() {
    return this.selected ? this.releaseCode(this.selected) : null
  }

  @service declare router: RouterService
  form = new LogSearch(this.args.model.q)

  /** The result of the last copy, for its record only. */
  @tracked copied: { record: LogRecord; text: string } | null = null

  get copyText() {
    return this.copied && this.copied.record === this.selected ? this.copied.text : 'Copy'
  }

  /** Copies the JSON of the record. The browser can refuse the clipboard. */
  copy = async () => {
    const record = this.selected
    if (!record) return
    try {
      await navigator.clipboard.writeText(recordJson(record))
      this.copied = { record, text: 'Copied' }
    } catch {
      this.copied = { record, text: 'Copy failed' }
    }
  }

  /** The logs of the trace of the record: the logs of the same request, from all services. */
  around = () => {
    const traceId = this.selected?.traceId
    if (!traceId) return
    this.form.q = `trace:${traceId}`
    this.router.transitionTo('logs', { queryParams: { q: this.form.q, sel: '' } })
  }

  search = (m: LogSearch) => {
    // The keys of the rows change with the search, so it closes the inspector.
    this.router.transitionTo('logs', { queryParams: { q: m.q.trim(), sel: '' } })
  }

  <template>
    <ListInspector
      @label="Log record"
      @selected={{@controller.sel}}
      @ids={{rowKeys this.logs}}
      @onSelect={{@controller.select}}
      @onClose={{@controller.close}}
    >
      <:list>
        <PageToolbar @title="Logs" @sub="last 7 days, newest first">
          <LinkTo @route="traces" class="bd-button-link">Search the traces</LinkTo>
        </PageToolbar>
        <div class="bd-filter-bar">
          <Form @model={{this.form}} @name="log-search" @validator={{validateLogSearch}} @onSubmit={{this.search}} class="bd-filter-form" as |f|>
            <f.Field @for="q" @label="Text" @placeholder="text, trace:<id>, span:<id>, code:<file>[:<line>]" @hint="Text in the message, in any letter case, and the fields trace:<id>, span:<id> and code:<file>[:<line>]. Empty gives all." />
            <f.Submit>Search</f.Submit>
          </Form>
          <button type="button" class="bd-chip" aria-pressed={{if (eq this.tail "off") "false" "true"}} data-test-live-tail {{on "click" this.toggleTail}}>Live tail</button>
          <TailState @page={{this}} />
        </div>
        {{#if this.logs.length}}
          <LogGrid @page={{this}} @controller={{@controller}} />
        {{else}}
          <p class="bd-muted bd-list-empty" data-test-no-logs>No logs match.</p>
        {{/if}}
        <KeyHints @keys={{KEYS}} />
      </:list>
      <:pane as |pane Header|>
        {{#if this.selected}}
          <Header @badge={{this.selected.severityText}} @tone={{toneOfLevel this.selected.severityText}}>
            <:title><span class="bd-mono" data-test-log-title>{{logMessage this.selected}}</span></:title>
            <:actions>
              <button type="button" class="bd-button-link" aria-label="Copy the record" {{on "click" this.copy}}>{{this.copyText}}</button>
            </:actions>
          </Header>
          <pane.Body class="bd-inspector-body">
            <LogDetail @record={{this.selected}} @releaseCode={{this.selectedCode}} @hosts={{this.hosts}}>
              {{#if this.selected.traceId}}
                <button type="button" class="bd-button-link bd-outline-button" {{on "click" this.around}}>Show logs around this</button>
              {{/if}}
            </LogDetail>
          </pane.Body>
        {{else}}
          <Header @title="Log record" />
          <pane.Body><p class="bd-muted" data-test-no-selection>This record is not in the list.</p></pane.Body>
        {{/if}}
      </:pane>
    </ListInspector>
  </template>
}
