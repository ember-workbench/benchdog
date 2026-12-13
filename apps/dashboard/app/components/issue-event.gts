import type { TOC } from '@ember/component/template-only'
import { hash } from '@ember/helper'
import { LinkTo } from '@ember/routing'

import type { CodeHostKind, LogRecord, SpanRecord } from '@benchdog-ts/core'

import type { IssueEventDetail } from '../services/api.ts'
import DataGrid from './data-grid.gts'
import CodeLinksBox from './code-links-box.gts'
import LevelColumn from './log-level.gts'
import RelativeTime from './relative-time.gts'
import StackView from './stack-view.gts'

const ms = (ns: unknown) => `${(Number(ns) / 1e6).toFixed(1)} ms`
const time = (iso: unknown) => String(iso).slice(11, 23)
/** The body of a log, or the exception of an error record, which has no body. */
const logText = (l: LogRecord) =>
  l.body ||
  [l.attributes['exception.type'], l.attributes['exception.message']].filter(Boolean).join(': ')

const spanName = (s: SpanRecord) => s.name
const service = (s: SpanRecord) => s.serviceName
const duration = (s: SpanRecord) => s.durationNs
const status = (s: SpanRecord) => s.statusCode
const timestamp = (l: LogRecord) => l.timestamp

/** `true` when the view shows the section `name`: all sections show with no `@section`. */
const shows = (section: string | undefined, name: string) => !section || section === name

/**
 * One error event of an issue: where and when, the stack trace (with the source maps applied),
 * the breadcrumbs before it, the spans and the logs of its trace, and its tags. With `@section`
 * (`stack`, `breadcrumbs`, `trace` or `tags`), it shows only that section: the issue page puts
 * each one in a tab of the inspector (console WI-11).
 */
const IssueEventView: TOC<{
  Element: HTMLElement
  Args: { event: IssueEventDetail; codeHosts?: Record<string, CodeHostKind>; section?: string }
}> = <template>
  <article class="bd-card bd-card-padded bd-issue-event" aria-label="Error event" ...attributes>
    <p class="bd-muted" data-test-event-meta>
      <RelativeTime @iso={{@event.timestamp}} />
      {{#if @event.release}}· release <span class="bd-mono">{{@event.release}}</span>{{/if}}
      {{#if @event.serviceName}}· {{@event.serviceName}}{{/if}}
      {{#if @event.path}}· <span class="bd-mono">{{@event.path}}</span>{{/if}}
    </p>
    {{#if (shows @section "stack")}}
      {{#if @event.replayId}}
        {{! The replay opens 5 s before the error, with the Errors tab (FR-5). }}
        <p><LinkTo @route="replay" @model={{@event.replayId}} @query={{hash at=@event.timestamp tab="errors" t=null row=null}}>Watch the replay</LinkTo></p>
      {{/if}}
      {{#unless @section}}<h3>Stack trace</h3>{{/unless}}
      <div class="bd-issue-code">
        <StackView
          @type={{@event.type}}
          @message={{@event.message}}
          @frames={{@event.frames}}
          @raw={{@event.stack}}
          @service={{@event.serviceName}}
          @release={{@event.release}}
          @releaseCode={{@event.releaseCode}}
          @hosts={{@codeHosts}}
          @causes={{@event.causes}}
        />
        <CodeLinksBox @releaseCode={{@event.releaseCode}} @release={{@event.release}} @hosts={{@codeHosts}} />
      </div>
    {{/if}}
    {{#if (shows @section "breadcrumbs")}}
      {{#unless @section}}<h3>Breadcrumbs</h3>{{/unless}}
      {{#if @event.breadcrumbs.length}}
        <ol aria-label="Breadcrumbs">
          {{#each @event.breadcrumbs as |b|}}<li class="bd-mono">{{b}}</li>{{/each}}
        </ol>
      {{else}}
        <p class="bd-muted">No breadcrumbs.</p>
      {{/if}}
    {{/if}}
    {{#if (shows @section "trace")}}
      <h3>Trace <span class="bd-mono">{{@event.traceId}}</span></h3>
      {{#if @event.spans.length}}
        {{! Small minimum widths: all four columns fit in the inspector (console WI-4). }}
        <DataGrid @label="Trace" @rows={{@event.spans}} as |g|>
          <g.Column @id="span" @label="Span" @value={{spanName}} @sortable={{true}} @flex={{3}} @minSize={{112}} @cellKind="cheap">
            <:cell as |c|><span class="bd-mono">{{c.text}}</span></:cell>
          </g.Column>
          <g.Column @id="service" @label="Service" @value={{service}} @sortable={{true}} @flex={{2}} @minSize={{88}} />
          <g.Column @id="duration" @label="Duration" @value={{duration}} @format={{ms}} @sortable={{true}} @align="end" @minSize={{88}} />
          <g.Column @id="status" @label="Status" @value={{status}} @sortable={{true}} @minSize={{72}} />
        </DataGrid>
      {{else}}
        <p class="bd-muted" data-test-no-trace>The trace is not kept (sampling or retention).</p>
      {{/if}}
      <h3>Logs</h3>
      {{#if @event.logs.length}}
        <DataGrid @label="Logs" @rows={{@event.logs}} as |g|>
          <g.Column @id="time" @label="Time" @value={{timestamp}} @format={{time}} @sortable={{true}} @minSize={{136}} />
          <LevelColumn @g={{g}} />
          <g.Column @id="message" @label="Message" @value={{logText}} @sortable={{true}} @flex={{4}} @minSize={{240}} />
        </DataGrid>
      {{else}}
        <p class="bd-muted">No logs in this trace.</p>
      {{/if}}
    {{/if}}
    {{#if (shows @section "tags")}}
      {{#unless @section}}<h3>Tags</h3>{{/unless}}
      {{! The fields of the event that the API gives: no tag shares (FW-4 of the console PRD). }}
      <dl class="bd-kv" data-test-event-tags>
        <dt>service</dt> <dd>{{if @event.serviceName @event.serviceName "none"}}</dd>
        <dt>release</dt> <dd class="bd-mono">{{if @event.release @event.release "none"}}</dd>
        <dt>path</dt> <dd class="bd-mono">{{if @event.path @event.path "none"}}</dd>
        <dt>trace</dt> <dd class="bd-mono">{{if @event.traceId @event.traceId "none"}}</dd>
        <dt>span</dt> <dd class="bd-mono">{{if @event.spanId @event.spanId "none"}}</dd>
        <dt>replay</dt> <dd class="bd-mono">{{if @event.replayId @event.replayId "none"}}</dd>
      </dl>
    {{/if}}
  </article>
</template>

export default IssueEventView
