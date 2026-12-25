import Component from '@glimmer/component'
import type { TOC } from '@ember/component/template-only'
import { tracked } from '@glimmer/tracking'
import { hash } from '@ember/helper'
import { LinkTo } from '@ember/routing'
import { service } from '@ember/service'
import { waitForPromise } from '@ember/test-waiters'
import { modifier } from 'ember-modifier'
import { codeOrigin } from '@benchdog-ts/core'
import type { CodeHostKind, LogRecord } from '@benchdog-ts/core'

import CodeLink from './code-link.gts'
import type { ReleaseCode } from '../code-links.ts'
import type ApiService from '../services/api.ts'
import type SessionService from '../services/session.ts'

/** The text of a record: its body, or the exception of an error record. */
export const logMessage = (l: LogRecord) =>
  l.body ||
  [l.attributes['exception.type'], l.attributes['exception.message']].filter(Boolean).join(': ') ||
  [l.attributes['benchdog.kind'], l.attributes['url.path']].filter(Boolean).join(' ')

/** The record as JSON, for the inspector and its Copy button. */
export const recordJson = (l: LogRecord) =>
  JSON.stringify(
    {
      timestamp: l.timestamp,
      severityText: l.severityText,
      serviceName: l.serviceName,
      body: l.body,
      traceId: l.traceId,
      spanId: l.spanId,
      attributes: l.attributes,
    },
    null,
    2,
  )

const lineOf = (o: { line?: number }) => (o.line ? String(o.line) : '')

interface Signature {
  Element: HTMLDivElement
  Blocks: { default: [] }
  Args: {
    record: LogRecord
    releaseCode: ReleaseCode | null
    hosts?: Record<string, CodeHostKind>
  }
}

const Facts: TOC<{ Args: { record: LogRecord; release: string } }> = <template>
  <ul class="bd-trace-facts">
    <li data-test-log-fact><span class="bd-level" data-level={{@record.severityText}}>{{@record.severityText}}</span></li>
    <li data-test-log-fact>{{@record.serviceName}}</li>
    {{#if @release}}<li data-test-log-fact>Release {{@release}}</li>{{/if}}
    <li class="bd-mono" data-test-log-fact>{{@record.timestamp}}</li>
  </ul>
</template>

const SpanLinks: TOC<{ Args: { record: LogRecord; spanName: string; replayId: string } }> = <template>
  <p class="bd-span-links">
    {{#if @record.spanId}}
      <LinkTo @route="trace" @model={{@record.traceId}} @query={{hash span=@record.spanId view=null from=null to=null}} data-test-log-span>Span {{if @spanName @spanName @record.spanId}}</LinkTo>
    {{/if}}
    {{#if @replayId}}
      <LinkTo @route="replay" @model={{@replayId}} @query={{hash at=@record.timestamp tab="console" t=null row=null}} data-test-log-replay>Watch the replay at this log</LinkTo>
    {{/if}}
  </p>
</template>

const Linked: TOC<{ Args: { record: LogRecord; detail: LogDetail } }> = <template>
  <ul class="bd-linked" data-test-log-linked>
    {{#if @record.traceId}}
      <li><LinkTo @route="trace" @model={{@record.traceId}} @query={{hash span=null view=null from=null to=null}} data-test-log-trace>Trace {{if @detail.rootName @detail.rootName @record.traceId}}</LinkTo></li>
    {{/if}}
    {{#if @detail.origin}}
      <li><LinkTo @route="code" @query={{hash file=@detail.origin.file line=(lineOf @detail.origin) sel="" days=null}}>Code: {{@detail.origin.file}}{{#if @detail.origin.line}}:{{@detail.origin.line}}{{/if}}</LinkTo></li>
    {{/if}}
    {{#if @detail.issue}}
      <li><LinkTo @route="issue" @model={{@detail.issue}}>Issue: {{@detail.issueName}}</LinkTo></li>
    {{/if}}
  </ul>
</template>

/**
 * The detail of a log record (FR-17), in the inspector of the Logs page: the level, the service,
 * the release, "Written by" with the code origin, the span and the trace, "Watch the replay at
 * this log", and all attributes.
 */
export default class LogDetail extends Component<Signature> {
  @service declare api: ApiService
  @service declare session: SessionService
  /** The name of the span of the record, when its trace is kept. */
  @tracked spanName = ''
  /** The name of the root span of the trace of the record, when its trace is kept. */
  @tracked rootName = ''

  get json() {
    return recordJson(this.args.record)
  }

  get issue() {
    return this.args.record.attributes['benchdog.fingerprint'] ?? ''
  }

  get issueName() {
    return this.args.record.attributes['exception.type'] ?? 'the issue'
  }

  get origin() {
    return codeOrigin(this.args.record.attributes)
  }

  get release() {
    return this.args.record.resource['service.version'] ?? ''
  }

  get replayId() {
    return this.args.record.attributes['benchdog.replay.id'] ?? ''
  }

  get attributes() {
    return Object.entries(this.args.record.attributes)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => ({ key, value }))
  }

  /** Loads the name of the span of the record from its trace. */
  loadSpan = modifier((_element: HTMLElement, [record]: [LogRecord]) => {
    this.spanName = ''
    this.rootName = ''
    if (!record.traceId) return
    void waitForPromise(
      this.api
        .trace(this.session.environment, record.traceId)
        .then(spans => {
          if (this.args.record !== record) return
          this.spanName = spans.find(s => s.spanId === record.spanId)?.name ?? ''
          this.rootName = (spans.find(s => !s.parentSpanId) ?? spans[0])?.name ?? ''
        })
        .catch(() => undefined),
    )
  })

  <template>
    {{! The inspector pane around it is the landmark, and its title is the message. }}
    <div class="bd-log-detail" {{this.loadSpan @record}} ...attributes>
      <Facts @record={{@record}} @release={{this.release}} />
      {{#if this.origin}}
        <p class="bd-written-by" data-test-written-by>Written by <span class="bd-mono">{{if this.origin.function this.origin.function "?"}}</span> <CodeLink @file={{this.origin.file}} @line={{this.origin.line}} @release={{@releaseCode}} @releaseName={{this.release}} @hosts={{@hosts}} /></p>
      {{/if}}
      <SpanLinks @record={{@record}} @spanName={{this.spanName}} @replayId={{this.replayId}} />
      <pre class="bd-json-block" tabindex="0" aria-label="The record as JSON" data-test-log-json>{{this.json}}</pre>
      <h3 class="bd-sechead">Linked</h3>
      <Linked @record={{@record}} @detail={{this}} />
      {{yield}}
      <h3>Attributes</h3>
      <dl class="bd-kv">
        {{#each this.attributes as |a|}}
          <div data-test-log-attribute={{a.key}}><dt>{{a.key}}</dt> <dd>{{a.value}}</dd></div>
        {{/each}}
      </dl>
    </div>
  </template>
}
