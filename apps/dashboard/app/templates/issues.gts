import type { TOC } from '@ember/component/template-only'
import { array } from '@ember/helper'
import { LinkTo } from '@ember/routing'
import type { AuditEntry } from '@benchdog-ts/core'

import { AUDIT_UNKNOWN } from '../components/flag-list.gts'
import IssueList from '../components/issue-list.gts'
import IssueResolve from '../components/issue-resolve.gts'
import IssueState, { issueStateLabel, issueTone } from '../components/issue-state.gts'
import IssueTopFrame from '../components/issue-top-frame.gts'
import KeyHints, { LIST_KEYS } from '../components/key-hints.gts'
import ListInspector from '../components/list-inspector.gts'
import PageToolbar from '../components/page-toolbar.gts'
import QueryBar from '../components/query-bar.gts'
import RelativeTime from '../components/relative-time.gts'
import TurnOffFlag from '../components/turn-off-flag.gts'
import type IssuesController from '../controllers/issues.ts'
import type { Issue } from '../services/api.ts'
import { changeText } from '../suspect-changes.ts'

const ids = (issues: Issue[]) => issues.map(i => i.fingerprint)
const find = (issues: Issue[], fingerprint: string) => issues.find(i => i.fingerprint === fingerprint)
const releases = (i: Issue) => i.releases.map(r => r.release).join(', ')
const eq = (a: unknown, b: unknown) => a === b
const newestFlag = (changes: AuditEntry[]) => changes[0]?.flag ?? ''
const get = <T,>(record: Record<string, T> | null, key: string) => record?.[key]
const notNull = (value: unknown) => value !== null
const isUnknown = (known: boolean) => !known
const tabs = (i: Issue) => [
  { id: 'overview', label: 'Overview' },
  { id: 'releases', label: `Releases · ${i.releases.length}` },
]

const IssueReleases: TOC<{ Args: { issue: Issue } }> = <template>
  <dl class="bd-kv" data-test-issue-releases>
    {{#each @issue.releases as |r|}}
      <dt class="bd-mono">{{r.release}}</dt>
      <dd><RelativeTime @iso={{r.lastSeen}} /> · first <RelativeTime @iso={{r.firstSeen}} /></dd>
    {{/each}}
  </dl>
</template>

/** The flag changes before the first event of the issue (FR-7). */
const SuspectChange: TOC<{ Args: { suspects: AuditEntry[] | undefined; known: boolean } }> = <template>
  {{#if (isUnknown @known)}}
    <section class="bd-callout" aria-labelledby="bd-suspect-title" data-test-suspect-change-unknown>
      <h3 class="bd-eyebrow bd-suspect-title" id="bd-suspect-title">Suspect change</h3>
      <p><span class="bd-muted" title={{AUDIT_UNKNOWN}}>Not known</span></p>
    </section>
  {{else if @suspects.length}}
    <section class="bd-callout" aria-labelledby="bd-suspect-title" data-test-suspect-change>
      <h3 class="bd-eyebrow bd-suspect-title" id="bd-suspect-title">Suspect change</h3>
      {{#each @suspects as |change|}}
        <p class="bd-suspect-row">
          <span class="bd-mono">{{change.flag}} {{changeText change}}</span>
          <span class="bd-muted"><RelativeTime @iso={{change.at}} /></span>
        </p>
        <LinkTo @route="flag" @model={{change.flag}}>Open the flag</LinkTo>
      {{/each}}
      <p class="bd-muted">A flag change in the 60 minutes before the first event. It is a lead, not a cause.</p>
    </section>
  {{/if}}
</template>

const IssueSummary: TOC<{ Args: { issue: Issue } }> = <template>
  <dl class="bd-kv" data-test-issue-summary>
    <dt>State</dt><dd><IssueState @state={{@issue.state}} /></dd>
    <dt>Events</dt><dd>{{@issue.count}}</dd>
    <dt>First seen</dt><dd><RelativeTime @iso={{@issue.firstSeen}} /></dd>
    <dt>Last seen</dt><dd><RelativeTime @iso={{@issue.lastSeen}} /></dd>
    <dt>Releases</dt><dd class="bd-mono">{{releases @issue}}</dd>
  </dl>
</template>

/** The newest suspect change only, as on the board. The each makes a new form for each issue, so a
 * reason does not go to the flag of another issue. */
const TurnOff: TOC<{ Args: { issue: Issue; suspects: AuditEntry[] | undefined } }> = <template>
  {{#if @suspects.length}}
    {{#each (array @issue.fingerprint) as |_|}}<TurnOffFlag @flag={{newestFlag @suspects}} />{{/each}}
  {{/if}}
</template>

const IssueTab: TOC<{
  Args: {
    issue: Issue
    suspects: AuditEntry[] | undefined
    known: boolean
    tab: string
  }
}> = <template>
  {{#if (eq @tab "releases")}}
    <IssueReleases @issue={{@issue}} />
  {{else}}
    <SuspectChange @suspects={{@suspects}} @known={{@known}} />
    <IssueSummary @issue={{@issue}} />
    <IssueTopFrame @fingerprint={{@issue.fingerprint}} />
  {{/if}}
</template>

/**
 * The issues, with the selected issue in the inspector (the console workspace PRD, FR-1 to FR-3,
 * FR-10 to FR-13). The chips and the query filter the issues in the browser. The issue page shows
 * its events, its stack and its state.
 */
const IssuesPage: TOC<{
  Args: { model: IssuesController['model']; controller: IssuesController }
}> = <template>
  <ListInspector
    @label="Issue"
    @selected={{@controller.sel}}
    @ids={{ids @controller.issues}}
    @onSelect={{@controller.select}}
    @onClose={{@controller.close}}
    @onOpen={{@controller.open}}
  >
    <:list>
      <PageToolbar @title="Issues" @sub="last 14 days">
        <LinkTo @route="releases" class="bd-button-link"><span class="bd-phone-hidden">Releases and source maps</span><span class="bd-phone-only">Releases</span></LinkTo>
      </PageToolbar>
      <QueryBar
        @label="Filter issues"
        @placeholder="Type, message or release"
        @query={{@controller.q}}
        @onQuery={{@controller.setQuery}}
        @chips={{@controller.chips}}
        @active={{@controller.state}}
        @onChip={{@controller.setState}}
      />
      {{#if @controller.issues.length}}
        <IssueList @issues={{@controller.issues}} @suspects={{@controller.suspects}} @selected={{@controller.sel}} @onSelect={{@controller.select}} />
      {{else}}
        <p class="bd-muted bd-list-empty" data-test-no-issues>No issues.</p>
      {{/if}}
      <KeyHints @keys={{LIST_KEYS}} />
    </:list>
    <:pane as |pane Header|>
      {{#let (find @model.issues @controller.sel) as |issue|}}
        {{#if issue}}
          {{#let (get @controller.suspects issue.fingerprint) as |suspects|}}
          <Header
            @badge={{issueStateLabel issue.state}}
            @tone={{issueTone issue.state}}
            @tabs={{tabs issue}}
            @tab={{@controller.tab}}
            @onTabChange={{@controller.setTab}}
          >
            <:title><span class="bd-mono">{{issue.type}}</span> {{issue.message}}</:title>
            <:actions>
              <IssueResolve @issue={{issue}} />
              <TurnOff @issue={{issue}} @suspects={{suspects}} />
              <LinkTo @route="issue" @model={{issue.fingerprint}} class="bd-button-link">Open the issue page</LinkTo>
            </:actions>
            <:tab as |tab|>
              <IssueTab
                @issue={{issue}}
                @suspects={{suspects}}
                @known={{(notNull @controller.suspects)}}
                @tab={{tab}}
              />
            </:tab>
          </Header>
          {{/let}}
        {{else}}
          <Header @title="Issue" />
          <pane.Body><p class="bd-muted" data-test-no-selection>This issue is not in the list.</p></pane.Body>
        {{/if}}
      {{/let}}
    </:pane>
  </ListInspector>
</template>

export default IssuesPage
