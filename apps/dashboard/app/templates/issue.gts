import Component from '@glimmer/component'
import type { TOC } from '@ember/component/template-only'
import { cached, tracked } from '@glimmer/tracking'
import { concat, hash } from '@ember/helper'
import { LinkTo } from '@ember/routing'
import { service } from '@ember/service'
import type RouterService from '@ember/routing/router-service'
import { Form } from '@ember-formwright/ember'
import type { CodeHostKind, IssueState } from '@benchdog-ts/core'

import DataGrid from '../components/data-grid.gts'
import IssueEventView from '../components/issue-event.gts'
import IssueStateMark from '../components/issue-state.gts'
import KeyHints from '../components/key-hints.gts'
import ListInspector from '../components/list-inspector.gts'
import PageToolbar from '../components/page-toolbar.gts'
import RelativeTime from '../components/relative-time.gts'
import { eventId } from '../controllers/issue.ts'
import type IssueController from '../controllers/issue.ts'
import { IssueStatusDraft, validateIssueStatus } from '../observe.ts'
import type ApiService from '../services/api.ts'
import type { Issue, IssueEventDetail } from '../services/api.ts'
import type SessionService from '../services/session.ts'
import ErrorAlert from '../components/error-alert.gts'

const STATES: IssueState[] = ['open', 'resolved', 'ignored']

/** The tabs of the event in the inspector (console WI-11). */
const EVENT_TABS = [
  { id: 'stack', label: 'Stack' },
  { id: 'breadcrumbs', label: 'Breadcrumbs' },
  { id: 'trace', label: 'Trace' },
  { id: 'tags', label: 'Tags' },
]

/** The keys of the issue page: the inspector shows an event, and the page has no ↵. */
const KEYS = [
  { keys: ['J', 'K'], does: 'move' },
  { keys: ['Esc'], does: 'closes' },
]

/** The state of the select for an issue: a regressed issue is open. */
const formState = (issue: Issue): IssueState => (issue.state === 'regressed' ? 'open' : issue.state)

const time = (e: IssueEventDetail) => e.timestamp.slice(0, 19).replace('T', ' ')
const release = (e: IssueEventDetail) => e.release
const serviceOf = (e: IssueEventDetail) => e.serviceName
// Not `path`: in a template, a value in scope with the name of an element (`<path>`) replaces that element.
const pathOf = (e: IssueEventDetail) => e.path
const traceOf = (e: IssueEventDetail) => e.traceId
// The user of an event (FR-5 of the console API data PRD): `user.id`, else —.
const userOf = (e: IssueEventDetail) => e.userId || '—'
// The browser of an event (FR-6 of the console API data PRD): `Safari 18`, else —. An older host
// gives no `browser`.
const browserOf = (e: IssueEventDetail) => e.browser || '—'
/** The browser shares of an issue: `Safari 18 67% · Chrome 131 33%`, or `''` with no browser. */
const sharesOf = (issue: Issue): string => {
  const browsers = issue.browsers ?? []
  const total = browsers.reduce((sum, b) => sum + b.count, 0)
  return browsers.map(b => `${b.browser} ${Math.round((b.count / total) * 100)}%`).join(' · ')
}
// A count of users: `null` (no identity) and `undefined` (an older host) give no text (NFR-1).
const isCount = (value: unknown) => typeof value === 'number'
const ids = (events: IssueEventDetail[]) => events.map(eventId)
const find = (events: IssueEventDetail[], id: string) => events.find(e => eventId(e) === id)
/** `selected` for the row of the event in the inspector. */
const toneOf = (selected: string) => (e: IssueEventDetail) => (eventId(e) === selected ? 'selected' : undefined)

const EventLinks: TOC<{ Args: { event: IssueEventDetail } }> = <template>
  {{#if @event.replayId}}<LinkTo @route="replay" @model={{@event.replayId}} @query={{hash at=@event.timestamp tab="errors" t=null row=null}}>replay</LinkTo> · {{/if}}
  {{#if @event.traceId}}<LinkTo @route="trace" @model={{@event.traceId}}>trace</LinkTo>{{/if}}
</template>

const EventGrid: TOC<{ Args: { page: IssuePage; model: IssuePage['args']['model']; controller: IssueController } }> = <template>
  <section class="bd-card bd-issue-events">
    <DataGrid
      @label="Events"
      @rows={{@model.events}}
      @rowId={{eventId}}
      @onRowActivate={{@controller.select}}
      @rowTone={{@page.rowTone}}
      as |g|
    >
      <g.Column @id="time" @at="title" @label="Time" @value={{time}} @sortable={{true}} @minSize={{184}}>
        <:cell as |c|><LinkTo @route="issue" @model={{@model.issue.fingerprint}} @query={{hash sel=(eventId c.data)}}>{{c.text}}</LinkTo></:cell>
      </g.Column>
      <g.Column @id="release" @at="fact" @label="Release" @value={{release}} @sortable={{true}} @minSize={{104}} @cellKind="cheap">
        <:cell as |c|><span class="bd-mono">{{c.text}}</span></:cell>
      </g.Column>
      <g.Column @id="user" @at="meta" @label="User" @value={{userOf}} @sortable={{true}} @minSize={{120}} @cellKind="cheap">
        <:cell as |c|><span class="bd-mono">{{c.text}}</span></:cell>
      </g.Column>
      <g.Column @id="browser" @label="Browser" @value={{browserOf}} @sortable={{true}} @minSize={{120}} @cellKind="cheap" />
      <g.Column @id="service" @at="meta" @label="Service" @value={{serviceOf}} @sortable={{true}} @minSize={{120}} />
      <g.Column @id="path" @at="meta" @label="Path" @value={{pathOf}} @sortable={{true}} @flex={{2}} @minSize={{160}} @cellKind="cheap">
        <:cell as |c|><span class="bd-mono">{{c.text}}</span></:cell>
      </g.Column>
      <g.Column @id="links" @at="end" @label="Links" @value={{traceOf}} @minSize={{128}}>
        <:cell as |c|>
          <EventLinks @event={{c.data}} />
        </:cell>
      </g.Column>
    </DataGrid>
  </section>
</template>

const IssueMeta: TOC<{ Args: { issue: Issue; releases: string } }> = <template>
  <p class="bd-issue-meta" data-test-issue-summary>
    <span class="bd-mono">{{@issue.type}}</span> · {{@issue.state}} · {{@issue.count}} events{{#if (isCount @issue.users)}} · {{@issue.users}} users{{/if}} · first <RelativeTime @iso={{@issue.firstSeen}} /> · last <RelativeTime @iso={{@issue.lastSeen}} /> · releases <span class="bd-mono">{{@releases}}</span>
  </p>
  {{#if (sharesOf @issue)}}
    <p class="bd-issue-meta" data-test-issue-browsers>Browsers: {{sharesOf @issue}}</p>
  {{/if}}
  {{#if @issue.status.release}}
    <p data-test-fixed-in>Fixed in release <span class="bd-mono">{{@issue.status.release}}</span>.</p>
  {{/if}}
</template>

/** Links to the event before and after. They change "sel", as a click on a row does. */
const EventStep: TOC<{ Args: { page: IssuePage; fingerprint: string } }> = <template>
  {{#if @page.previous}}
    <LinkTo @route="issue" @model={{@fingerprint}} @query={{hash sel=@page.previous}} class="bd-icon-button" aria-label="Previous event" title="Previous event (K)">
      <svg class="bd-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="m12 5-5 5 5 5" /></svg>
    </LinkTo>
  {{/if}}
  {{#if @page.next}}
    <LinkTo @route="issue" @model={{@fingerprint}} @query={{hash sel=@page.next}} class="bd-icon-button" aria-label="Next event" title="Next event (J)">
      <svg class="bd-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="m8 5 5 5-5 5" /></svg>
    </LinkTo>
  {{/if}}
</template>

export default class IssuePage extends Component<{
  Args: {
    model: { issue: Issue; events: IssueEventDetail[]; codeHosts?: Record<string, CodeHostKind> }
    controller: IssueController
  }
}> {
  @service declare api: ApiService
  @service declare session: SessionService
  @service declare router: RouterService
  @tracked error = ''
  /** One more after each save, so the form starts again from the new state. */
  @tracked saves = 0
  #draft: { key: string; draft: IssueStatusDraft } | undefined

  /** The draft of the state form: it starts at the state of the issue, as the header shows it. */
  get draft() {
    const { issue } = this.args.model
    const key = `${issue.fingerprint} ${issue.state} ${this.saves}`
    // eslint-disable-next-line ember/no-side-effects -- only this getter reads the field: it is a cache
    if (this.#draft?.key !== key) this.#draft = { key, draft: new IssueStatusDraft(formState(issue)) }
    return this.#draft.draft
  }

  @cached
  get ids() {
    return ids(this.args.model.events)
  }

  /**
   * The tone of each event row. Cached: a new function at each render updates the grid, and the
   * grid then measures again, so the page renders with no end.
   */
  @cached
  get rowTone() {
    return toneOf(this.args.controller.selected)
  }

  /** The newer event before the selected one, for the Previous button. */
  get previous() {
    const at = this.ids.indexOf(this.args.controller.selected)
    return at > 0 ? this.ids[at - 1] : undefined
  }

  /** The older event after the selected one, for the Next button. */
  get next() {
    const at = this.ids.indexOf(this.args.controller.selected)
    return at >= 0 ? this.ids[at + 1] : undefined
  }

  get releases() {
    return this.args.model.issue.releases.map(r => r.release).join(', ') || 'none'
  }

  save = async (m: IssueStatusDraft) => {
    this.error = ''
    try {
      const { fingerprint } = this.args.model.issue
      await this.api.putIssueState(this.session.environment, fingerprint, m.state ?? 'open', m.release.trim(), m.reason)
      this.saves++
      await this.router.refresh()
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e)
    }
  }

  <template>
    {{! The issue in the centre, with its events. The inspector shows the selected event (console WI-4, WI-11). }}
    <ListInspector
      @label="Error event"
      @selected={{@controller.selected}}
      @ids={{this.ids}}
      @onSelect={{@controller.select}}
      @onClose={{@controller.close}}
    >
      <:list>
        <PageToolbar @title={{concat @model.issue.type " " @model.issue.message}} @keepSub={{true}}>
          <:crumb><LinkTo @route="issues">Issues</LinkTo></:crumb>
          <:sub><IssueStateMark @state={{@model.issue.state}} /></:sub>
        </PageToolbar>
        <div class="bd-issue-head">
          <IssueMeta @issue={{@model.issue}} @releases={{this.releases}} />
          <ErrorAlert @error={{this.error}} data-test-error />
          <section class="bd-issue-state" aria-label="State of the issue">
            <Form @model={{this.draft}} @name="issue-state" @validator={{validateIssueStatus}} @onSubmit={{this.save}} as |f|>
              <f.Field @for="state" @control="select" @label="State" @options={{STATES}} />
              <f.Field @for="release" @label="Fixed in release" @placeholder="Only for a resolved issue" />
              <f.Field @for="reason" @label="Reason" @placeholder="Why does the state change?" />
              <f.Submit>Save the state</f.Submit>
            </Form>
          </section>
          <h2 class="bd-eyebrow">Events · newest first</h2>
        </div>
        <EventGrid @page={{this}} @model={{@model}} @controller={{@controller}} />
        <KeyHints @keys={{KEYS}} />
      </:list>
      <:pane as |pane Header|>
        {{#let (find @model.events @controller.selected) as |event|}}
          {{#if event}}
            <Header @title={{concat "Event " (time event)}} @tabs={{EVENT_TABS}} @tab={{@controller.tab}} @onTabChange={{@controller.setTab}}>
              <:actions>
                {{! Links: they change "sel", as a click on a row does. }}
                <EventStep @page={{this}} @fingerprint={{@model.issue.fingerprint}} />
              </:actions>
              <:tab as |tab|>
                <IssueEventView @event={{event}} @codeHosts={{@model.codeHosts}} @section={{tab}} />
              </:tab>
            </Header>
          {{else}}
            <Header @title="Error event" />
            <pane.Body><p class="bd-muted" data-test-no-selection>This event is not in the last 10 events.</p></pane.Body>
          {{/if}}
        {{/let}}
      </:pane>
    </ListInspector>
  </template>
}
