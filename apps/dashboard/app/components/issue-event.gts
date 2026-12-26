import type { TOC } from '@ember/component/template-only'
import { hash } from '@ember/helper'
import { LinkTo } from '@ember/routing'

import type { CodeHostKind, LogRecord, SpanRecord } from '@benchdog-ts/core'

import type { IssueEventDetail } from '../services/api.ts'
import { nsText } from '../trace-model.ts'
import DataGrid from './data-grid.gts'
import CodeLinksBox from './code-links-box.gts'
import LevelColumn from './log-level.gts'
import RelativeTime from './relative-time.gts'
import StackView from './stack-view.gts'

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
const orNone = (value: string | null | undefined) => value || 'none'

/** `true` when the view shows the section `name`: all sections show with no `@section`. */
const shows = (section: string | undefined, name: string) => !section || section === name

const EventMeta: TOC<{ Args: { event: IssueEventDetail } }> = <template>
  <p class="bd-muted" data-test-event-meta>
    <RelativeTime @iso={{@event.timestamp}} />
    {{#if @event.release}}· release <span class="bd-mono">{{@event.release}}</span>{{/if}}
    {{#if @event.serviceName}}· {{@event.serviceName}}{{/if}}
    {{#if @event.path}}· <span class="bd-mono">{{@event.path}}</span>{{/if}}
  </p>
</template>

const StackSection: TOC<{ Args: { event: IssueEventDetail; codeHosts: Record<string, CodeHostKind> | undefined; section: string | undefined } }> = <template>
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
</template>

const Breadcrumbs: TOC<{ Args: { breadcrumbs: IssueEventDetail['breadcrumbs'] } }> = <template>
  {{#if @breadcrumbs.length}}
    <ol aria-label="Breadcrumbs">
      {{#each @breadcrumbs as |b|}}<li class="bd-mono">{{b}}</li>{{/each}}
    </ol>
  {{else}}
    <p class="bd-muted">No breadcrumbs.</p>
  {{/if}}
</template>

const TraceSpans: TOC<{ Args: { spans: SpanRecord[] } }> = <template>
  {{#if @spans.length}}
    {{! Small minimum widths: all four columns fit in the inspector (console WI-4). }}
    <DataGrid @label="Trace" @rows={{@spans}} as |g|>
      <g.Column @id="span" @at="title" @label="Span" @value={{spanName}} @sortable={{true}} @flex={{3}} @minSize={{112}} @cellKind="cheap">
        <:cell as |c|><span class="bd-mono">{{c.text}}</span></:cell>
      </g.Column>
      <g.Column @id="service" @at="meta" @label="Service" @value={{service}} @sortable={{true}} @flex={{2}} @minSize={{88}} />
      <g.Column @id="duration" @at="end" @label="Duration" @value={{duration}} @format={{nsText}} @sortable={{true}} @align="end" @minSize={{88}} />
      <g.Column @id="status" @at="sub" @label="Status" @value={{status}} @sortable={{true}} @minSize={{72}} />
    </DataGrid>
  {{else}}
    <p class="bd-muted" data-test-no-trace>The trace is not kept (sampling or retention).</p>
  {{/if}}
</template>

const TraceLogs: TOC<{ Args: { logs: LogRecord[] } }> = <template>
  {{#if @logs.length}}
    <DataGrid @label="Logs" @rows={{@logs}} as |g|>
      <g.Column @id="time" @at="sub" @label="Time" @value={{timestamp}} @format={{time}} @sortable={{true}} @minSize={{136}} />
      <LevelColumn @g={{g}} />
      <g.Column @id="message" @at="title" @label="Message" @value={{logText}} @sortable={{true}} @flex={{4}} @minSize={{240}} />
    </DataGrid>
  {{else}}
    <p class="bd-muted">No logs in this trace.</p>
  {{/if}}
</template>

const Tags: TOC<{ Args: { event: IssueEventDetail } }> = <template>
  <dl class="bd-kv" data-test-event-tags>
    <dt>service</dt> <dd>{{orNone @event.serviceName}}</dd>
    <dt>release</dt> <dd class="bd-mono">{{orNone @event.release}}</dd>
    <dt>path</dt> <dd class="bd-mono">{{orNone @event.path}}</dd>
    <dt>trace</dt> <dd class="bd-mono">{{orNone @event.traceId}}</dd>
    <dt>span</dt> <dd class="bd-mono">{{orNone @event.spanId}}</dd>
    <dt>replay</dt> <dd class="bd-mono">{{orNone @event.replayId}}</dd>
  </dl>
</template>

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
    <EventMeta @event={{@event}} />
    {{#if (shows @section "stack")}}
      <StackSection @event={{@event}} @codeHosts={{@codeHosts}} @section={{@section}} />
    {{/if}}
    {{#if (shows @section "breadcrumbs")}}
      {{#unless @section}}<h3>Breadcrumbs</h3>{{/unless}}
      <Breadcrumbs @breadcrumbs={{@event.breadcrumbs}} />
    {{/if}}
    {{#if (shows @section "trace")}}
      <h3>Trace <span class="bd-mono">{{@event.traceId}}</span></h3>
      <TraceSpans @spans={{@event.spans}} />
      <h3>Logs</h3>
      <TraceLogs @logs={{@event.logs}} />
    {{/if}}
    {{#if (shows @section "tags")}}
      {{#unless @section}}<h3>Tags</h3>{{/unless}}
      {{! The fields of the event that the API gives: no tag shares (FW-4 of the console PRD). }}
      <Tags @event={{@event}} />
    {{/if}}
  </article>
</template>

export default IssueEventView
