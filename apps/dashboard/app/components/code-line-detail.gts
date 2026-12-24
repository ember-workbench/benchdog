import type { TOC } from '@ember/component/template-only'
import { hash } from '@ember/helper'
import { LinkTo } from '@ember/routing'
import type { CodeHostKind, CodeLine } from '@benchdog-ts/core'

import CodeLink from './code-link.gts'
import type { StoredReleaseCode } from '../code-links.ts'

const eq = (a: unknown, b: unknown) => a === b
const plus = (a: number, b: number) => a + b
const events = (n: number) => (n === 1 ? '1 event' : `${n} events`)

interface Signature {
  Args: {
    file: string
    line: CodeLine
    releaseCode: StoredReleaseCode | null
    hosts: Record<string, CodeHostKind>
  }
}

/**
 * The detail of a line of the Code page (FR-18), in its inspector: its code link, its issues, its
 * newest trace and replay, and the context lines of its newest error. Benchdog does not read the
 * repository (DEC-4).
 */
const CodeLineDetail: TOC<Signature> = <template>
  {{! The inspector pane around it is the landmark, and its title is the line. }}
  <div class="bd-log-detail" data-test-line-detail>
    <p><CodeLink @file={{@file}} @line={{@line.line}} @release={{@releaseCode}} @hosts={{@hosts}} /></p>
    {{#if @line.issues.length}}
      {{! The issues of the line, as the box of the board. The error count is for the whole line. }}
      <p class="bd-issue-box" data-test-line-issue>
        {{#each @line.issues as |fp|}}
          <LinkTo @route="issue" @model={{fp}}>Issue · {{events @line.errors}}</LinkTo>
        {{/each}}
      </p>
    {{/if}}
    <p class="bd-span-links" data-test-line-links>
      {{#if @line.newestTraceId}}
        <LinkTo @route="trace" @model={{@line.newestTraceId}} @query={{hash span=null view=null from=null to=null}}>Newest trace</LinkTo>
      {{/if}}
      {{#if @line.newestReplayId}}
        <LinkTo @route="replay" @model={{@line.newestReplayId}} @query={{hash t=null tab=null row=null at=null}}>Newest replay</LinkTo>
      {{/if}}
    </p>
    {{#if @line.context}}
      <div class="bd-code" role="group" tabindex="0" aria-label="Code of the newest error of line {{@line.line}}">
        {{#each @line.context.lines as |text i|}}
          <div data-test-context-line data-line={{plus @line.context.start i}} data-hit={{if (eq (plus @line.context.start i) @line.context.hit) "true"}}><span>{{plus @line.context.start i}}</span><span>{{text}}</span></div>
        {{/each}}
      </div>
      <p class="bd-muted">The code comes from the context lines of the newest error. Benchdog does not read the repository.</p>
    {{/if}}
  </div>
</template>

export default CodeLineDetail
