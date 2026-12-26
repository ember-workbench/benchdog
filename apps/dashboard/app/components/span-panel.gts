import Component from '@glimmer/component'
import type { TOC } from '@ember/component/template-only'
import { tracked } from '@glimmer/tracking'
import { fn, hash } from '@ember/helper'
import { on } from '@ember/modifier'
import { LinkTo } from '@ember/routing'
import { htmlSafe } from '@ember/template'
import { codeOrigin, readFrames } from '@benchdog-ts/core'
import type { CodeHostKind, LogRecord } from '@benchdog-ts/core'

import CodeLink from './code-link.gts'
import StackView from './stack-view.gts'
import type { ReleaseCode } from '../code-links.ts'

import { durationText, serviceColor } from '../trace-model.ts'
import type { TraceNode } from '../trace-model.ts'

/** The attribute groups of the Attributes tab, in order (FR-5). The rest is `other`. */
const GROUPS = ['http', 'db', 'code', 'benchdog.flag', 'gen_ai'] as const

const TABS = ['Overview', 'Attributes', 'Errors', 'Logs'] as const
type Tab = (typeof TABS)[number]

const eq = (a: unknown, b: unknown) => a === b
const dotStyle = (service: string) => htmlSafe(`--c:${serviceColor(service)}`)

/** The exception of an error record: `<type>: <message>`. */
export const exceptionText = (log: LogRecord) =>
  [log.attributes['exception.type'], log.attributes['exception.message']].filter(Boolean).join(': ')

/** The text of a log record: its body, or the exception of an error record. */
const logText = (log: LogRecord) => log.body || exceptionText(log)

interface Attribute {
  group: string
  key: string
  value: string
}

interface Signature {
  Element: HTMLElement
  Args: {
    node: TraceNode
    /** The log records of the trace. The panel shows the records of the span. */
    logs: readonly LogRecord[]
    /** The replay of the trace, or `''`. */
    replayId: string
    /** The code metadata of each `<service>@<release>` of the trace (FR-15). */
    releases?: Record<string, ReleaseCode>
    hosts?: Record<string, CodeHostKind>
  }
}

const SpanHead: TOC<{ Args: { panel: SpanPanel; node: TraceNode; replayId: string } }> = <template>
  <header class="bd-span-head">
    <h2><i class="bd-svc-dot" style={{dotStyle @node.service}} aria-hidden="true"></i><span class="bd-mono">{{@node.name}}</span></h2>
    <p data-test-span-summary>{{@panel.summary}}</p>
    <p class="bd-span-links">
      {{#if @replayId}}
        <LinkTo @route="replay" @model={{@replayId}} @query={{hash at=@panel.span.timestamp row=@panel.span.spanId t=null tab=null}} data-test-watch-at-span-panel>Watch the replay at this span</LinkTo>
      {{/if}}
      <LinkTo @route="traces" @query={{hash q=@panel.relatedQuery}} data-test-related-traces>Related traces</LinkTo>
    </p>
  </header>
</template>

const SpanTabs: TOC<{ Args: { panel: SpanPanel } }> = <template>
  <div class="bd-span-tabs" role="tablist" aria-label="Span details" {{on "keydown" @panel.key}}>
    {{#each TABS as |tab|}}
      <button
        type="button"
        role="tab"
        id="bd-span-tab-{{tab}}"
        aria-selected={{if (eq tab @panel.tab) "true" "false"}}
        aria-controls="bd-span-tabpanel"
        tabindex={{if (eq tab @panel.tab) "0" "-1"}}
        {{on "click" (fn @panel.select tab)}}
      >{{tab}}{{#if (@panel.tabCount tab)}} <span class="bd-count">{{@panel.tabCount tab}}</span>{{/if}}</button>
    {{/each}}
  </div>
</template>

const Origin: TOC<{ Args: { panel: SpanPanel; hosts: Record<string, CodeHostKind> | undefined } }> = <template>
  {{#if @panel.origin}}
    <section class="bd-span-sec">
      <h3>Code origin</h3>
      <div class="bd-origin" data-test-span-origin>
        {{#if @panel.origin.function}}<span class="bd-origin-fn bd-mono">{{@panel.origin.function}}</span>{{/if}}
        <CodeLink @file={{@panel.origin.file}} @line={{@panel.origin.line}} @release={{@panel.releaseCode}} @releaseName={{@panel.release}} @hosts={{@hosts}} />
      </div>
    </section>
  {{/if}}
</template>

const Exceptions: TOC<{ Args: { errors: LogRecord[] } }> = <template>
  {{#if @errors.length}}
    <section class="bd-span-sec">
      <h3>Exception</h3>
      {{#each @errors as |e|}}
        <p class="bd-mono" data-test-span-exception>{{exceptionText e}}</p>
      {{/each}}
    </section>
  {{/if}}
</template>

const SpanLogs: TOC<{ Args: { logs: LogRecord[] } }> = <template>
  {{#if @logs.length}}
    <section class="bd-span-sec">
      <h3>Logs of this span</h3>
      <ul class="bd-span-logs">
        {{#each @logs as |l|}}
          <li data-test-span-log><span class="bd-level" data-level={{l.severityText}}>{{l.severityText}}</span> {{logText l}}</li>
        {{/each}}
      </ul>
    </section>
  {{/if}}
</template>

const Overview: TOC<{ Args: { panel: SpanPanel; hosts: Record<string, CodeHostKind> | undefined } }> = <template>
  <Origin @panel={{@panel}} @hosts={{@hosts}} />
  <Exceptions @errors={{@panel.errors}} />
  <SpanLogs @logs={{@panel.logs}} />
  <section class="bd-span-sec">
    <h3>Attributes</h3>
    <dl class="bd-kv">
      {{#each @panel.attributes as |a|}}
        <div><dt>{{a.key}}</dt><dd>{{a.value}}</dd></div>
      {{else}}
        <div><dt>None</dt><dd></dd></div>
      {{/each}}
    </dl>
  </section>
</template>

const AttributesTab: TOC<{ Args: { attributes: Attribute[] } }> = <template>
  <dl class="bd-kv">
    {{#each @attributes as |a|}}
      <div data-test-attribute={{a.group}} data-key={{a.key}}><dt>{{a.key}}</dt><dd>{{a.value}}</dd></div>
    {{/each}}
  </dl>
</template>

const ErrorsTab: TOC<{ Args: { panel: SpanPanel; hosts: Record<string, CodeHostKind> | undefined } }> = <template>
  {{#each @panel.errors as |e|}}
    <StackView
      @type={{@panel.typeOf e}}
      @message={{@panel.messageOf e}}
      @frames={{@panel.framesOf e}}
      @raw={{@panel.rawOf e}}
      @service={{e.serviceName}}
      @release={{@panel.release}}
      @releaseCode={{@panel.releaseCode}}
      @hosts={{@hosts}}
    />
  {{else}}
    <p class="bd-muted">No exception in this span.</p>
  {{/each}}
</template>

const LogsTab: TOC<{ Args: { logs: LogRecord[] } }> = <template>
  <ul class="bd-span-logs">
    {{#each @logs as |l|}}
      <li data-test-span-log><span class="bd-level" data-level={{l.severityText}}>{{l.severityText}}</span> {{logText l}}</li>
    {{else}}
      <li class="bd-muted">No logs in this span.</li>
    {{/each}}
  </ul>
</template>

/**
 * The span panel (FR-5): the selected span, with its service, kind, duration, self time, start
 * and status, and the tabs Overview, Attributes, Errors and Logs. The Overview shows only the
 * sections that have content: the code origin, the exception, the logs and the attributes.
 */
export default class SpanPanel extends Component<Signature> {
  @tracked tab: Tab = 'Overview'

  get span() {
    return this.args.node.span
  }

  /** The search of "Related traces": the service and the name of the span (FR-10). */
  get relatedQuery(): string {
    return `service:${this.args.node.service} ${this.args.node.name}`
  }

  get summary(): string {
    const n = this.args.node
    return [
      n.service,
      n.span.kind.toLowerCase(),
      `${durationText(n.durationMs)} (self ${durationText(n.selfMs)})`,
      `starts at ${durationText(n.startMs)}`,
      n.hopFrom ? `from ${n.hopFrom}` : '',
      n.skewMs > 0 ? `clock skew ${durationText(n.skewMs)}` : '',
      n.error ? 'Error' : '',
    ]
      .filter(Boolean)
      .join(' · ')
  }

  get origin() {
    return codeOrigin(this.span.attributes)
  }

  get release(): string {
    return this.span.resource['service.version'] ?? ''
  }

  /** The code metadata of the service and release of the span, or `null`. */
  get releaseCode(): ReleaseCode | null {
    return this.args.releases?.[`${this.span.serviceName}@${this.release}`] ?? null
  }

  framesOf = (log: LogRecord) => readFrames(log.attributes['benchdog.frames'])
  rawOf = (log: LogRecord) => log.attributes['exception.stacktrace'] ?? exceptionText(log)
  typeOf = (log: LogRecord) => log.attributes['exception.type'] ?? ''
  messageOf = (log: LogRecord) => log.attributes['exception.message'] ?? ''

  /** The log records of the span, oldest first. */
  get logs(): LogRecord[] {
    return this.args.logs
      .filter(l => l.spanId === this.span.spanId)
      .sort((a, b) => (a.timestamp < b.timestamp ? -1 : 1))
  }

  /** The error records of the span: the exceptions. */
  get errors(): LogRecord[] {
    return this.logs.filter(l => l.attributes['exception.type'])
  }

  get attributes(): Attribute[] {
    const all = Object.entries(this.span.attributes).map(([key, value]) => ({
      group: GROUPS.find(g => key.startsWith(`${g}.`)) ?? 'other',
      key,
      value,
    }))
    const order = (group: string) => {
      const at = (GROUPS as readonly string[]).indexOf(group)
      return at < 0 ? GROUPS.length : at
    }
    return all.sort((a, b) => order(a.group) - order(b.group) || a.key.localeCompare(b.key))
  }

  tabCount = (tab: Tab): string => {
    if (tab === 'Attributes') return String(this.attributes.length)
    if (tab === 'Errors') return String(this.errors.length)
    if (tab === 'Logs') return String(this.logs.length)
    return ''
  }

  select = (tab: Tab) => {
    this.tab = tab
  }

  /** The arrow keys, Home and End move between the tabs (WAI-ARIA tabs pattern). */
  key = (event: KeyboardEvent) => {
    const at = TABS.indexOf(this.tab)
    const next =
      event.key === 'ArrowRight'
        ? (at + 1) % TABS.length
        : event.key === 'ArrowLeft'
          ? (at + TABS.length - 1) % TABS.length
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? TABS.length - 1
              : -1
    if (next < 0) return
    event.preventDefault()
    this.tab = TABS[next]!
    const list = (event.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('[role=tab]')
    list[next]?.focus()
  }

  <template>
    <aside class="bd-span-panel" aria-label="Span" ...attributes>
      <SpanHead @panel={{this}} @node={{@node}} @replayId={{@replayId}} />
      <SpanTabs @panel={{this}} />
      <div class="bd-span-body" role="tabpanel" id="bd-span-tabpanel" aria-labelledby="bd-span-tab-{{this.tab}}" tabindex="0">
        {{#if (eq this.tab "Overview")}}
          <Overview @panel={{this}} @hosts={{@hosts}} />
        {{else if (eq this.tab "Attributes")}}
          <AttributesTab @attributes={{this.attributes}} />
        {{else if (eq this.tab "Errors")}}
          <ErrorsTab @panel={{this}} @hosts={{@hosts}} />
        {{else}}
          <LogsTab @logs={{this.logs}} />
        {{/if}}
      </div>
    </aside>
  </template>
}

