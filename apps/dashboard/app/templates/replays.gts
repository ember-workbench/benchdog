import Component from '@glimmer/component'
import { tracked } from '@glimmer/tracking'
import { fn, hash } from '@ember/helper'
import { on } from '@ember/modifier'
import { LinkTo } from '@ember/routing'
import { service } from '@ember/service'
import { waitForPromise } from '@ember/test-waiters'
import type RouterService from '@ember/routing/router-service'
import { Button, Input } from '@ember-joinery/ember'
import type { TOC } from '@ember/component/template-only'

import ListInspector from '../components/list-inspector.gts'
import KeyHints, { LIST_KEYS } from '../components/key-hints.gts'
import ReplayLinked from '../components/replay-linked.gts'
import ReplaySessions, { clock, pathOf, sessionRows, time } from '../components/replay-sessions.gts'
import type { SessionRow } from '../components/replay-sessions.gts'
import Segmented from '../components/segmented.gts'
import type ReplaysController from '../controllers/replays.ts'
import type { ReplayListData } from '../services/api.ts'
import { concat } from '@ember/helper'
import PageToolbar from '../components/page-toolbar.gts'

/** The guide page of session replay. */
const GUIDE = 'https://ember-workbench.dev/benchdog/guide/observe/replay.md'

const SIGNALS = [
  { value: '', label: 'All' },
  { value: 'error', label: 'With errors' },
  { value: 'failed', label: 'Failed requests' },
  { value: 'rage', label: 'Rage clicks' },
  { value: 'dead', label: 'Dead clicks' },
]
const RANGES = [
  { value: '1h', label: '1 h' },
  { value: '1', label: '24 hours' },
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
]
const MIN_DURATIONS = [
  { value: '', label: 'Any duration' },
  { value: '10000', label: '10 s or more' },
  { value: '30000', label: '30 s or more' },
  { value: '60000', label: '1 minute or more' },
  { value: '300000', label: '5 minutes or more' },
]
const eq = (a: unknown, b: unknown) => a === b
const inc = (n: number) => n + 1
const hasErrors = (r: SessionRow) => /\d+ errors?\b/.test(r.signals)
/** The replays of a row: each page load of a session, or the one page load. */
const replayIds = (r: SessionRow) => (r.children ?? [r]).map(c => c.replayId)

const Filters: TOC<{ Args: { page: ReplaysView; controller: ReplaysController } }> = <template>
  <section class="bd-replay-filters" aria-label="Filters">
    <Input type="search" placeholder="User, URL or replay id" aria-label="Search replays" value={{@controller.q}} {{on "change" @page.search}} />
    <Segmented aria-label="Signals" @value={{@controller.signal}} @options={{SIGNALS}} @onChange={{@page.setSignal}} />
    <label class="bd-inline-field">
      <span class="bd-visually-hidden">Minimum duration</span>
      <select aria-label="Minimum duration" class="bd-select" {{on "change" @page.setMin}}>
        {{#each MIN_DURATIONS as |o|}}
          <option value={{o.value}} selected={{eq o.value @controller.min}}>{{o.label}}</option>
        {{/each}}
      </select>
    </label>
  </section>
</template>

const PageLoads: TOC<{ Args: { loads: SessionRow[] | undefined } }> = <template>
  {{#if @loads}}
    <h3 class="bd-eyebrow">Page loads</h3>
    <ol class="bd-page-loads" data-test-page-loads>
      {{#each @loads as |load i|}}
        <li>
          <LinkTo @route="replay" @model={{load.replayId}} @query={{hash t=null tab=null row=null at=null}}>Page load {{inc i}}</LinkTo>
          <span class="bd-mono">{{pathOf load.entryUrl}}</span>
          {{#each load.signalList as |sig|}}<span class="bd-signal" data-tone={{sig.tone}}>{{sig.text}}</span>{{/each}}
          <span class="bd-mono bd-muted">{{clock load.durationMs}}</span>
        </li>
      {{/each}}
    </ol>
  {{/if}}
</template>

const ReplayFacts: TOC<{ Args: { row: SessionRow } }> = <template>
  <dl class="bd-kv" data-test-replay-info>
    <dt>Start</dt><dd>{{time @row.start}}</dd>
    <dt>Duration</dt><dd>{{clock @row.durationMs}}</dd>
    <dt>Entry URL</dt><dd class="bd-mono">{{@row.entryUrl}}</dd>
    <dt>Signals</dt><dd data-test-replay-signals>{{if @row.signals @row.signals "None"}}</dd>
  </dl>
</template>

const ReplayLinks: TOC<{ Args: { row: SessionRow; onCopy: (row: SessionRow) => void } }> = <template>
  <p class="bd-inspector-links">
    <LinkTo @route="replay" @model={{@row.replayId}} @query={{hash t=null tab=null row=null at=null}} class="bd-button-link bd-button-primary">Play</LinkTo>
    <Button @variant="outline" type="button" {{on "click" (fn @onCopy @row)}}>Copy link</Button>
    {{#if (hasErrors @row)}}
      <LinkTo @route="replay" @model={{@row.replayId}} @query={{hash tab="errors" t=null row=null at=null}}>Open the errors</LinkTo>
    {{/if}}
    <LinkTo @route="replay" @model={{@row.replayId}} @query={{hash tab="network" t=null row=null at=null}}>Open the requests and traces</LinkTo>
  </p>
</template>

const SessionPane: TOC<{ Args: { row: SessionRow; page: ReplaysView } }> = <template>
  <p class="bd-muted bd-inspector-sub">{{@row.device}} · {{@row.pages}} page load{{if (eq @row.pages 1) "" "s"}}</p>
  <PageLoads @loads={{@row.children}} />
  <ReplayFacts @row={{@row}} />
  <ReplayLinked @replayIds={{replayIds @row}} />
  <ReplayLinks @row={{@row}} @onCopy={{@page.copyLink}} />
  <p class="bd-muted" role="status" data-test-copied>{{@page.copied}}</p>
</template>

/** The Replays page (FR-14): the sessions with their page loads, with filters. */
class ReplaysView extends Component<{ Args: { model: ReplayListData; controller: ReplaysController } }> {
  @service declare router: RouterService
  @tracked copied = ''

  get rows() {
    return sessionRows(this.args.model.replays)
  }

  /** The sessions and their page loads in list order, for J and K. */
  get flat() {
    return this.rows.flatMap(r => [r, ...(r.children ?? [])])
  }

  get ids() {
    return this.flat.map(r => r.id)
  }

  /** The row in the inspector: it has all the data of the pane (NFR-3). */
  get selected() {
    return this.flat.find(r => r.id === this.args.controller.sel)
  }

  /** Opens the replay of the selected row: the first page load of a session. */
  open = () => {
    const row = this.selected
    if (row) {
      void this.router.transitionTo('replay', row.replayId, {
        queryParams: { t: null, tab: null, row: null, at: null },
      })
    }
  }

  get rangeText() {
    return { '1h': 'the last hour', '1': 'the last 24 hours', '7': 'the last 7 days', '30': 'the last 30 days' }[
      this.args.controller.days
    ] ?? 'the last 7 days'
  }

  get filtered() {
    const c = this.args.controller
    return Boolean(c.q || c.signal || c.min)
  }

  get matchText() {
    const n = this.args.model.sessions
    return `${this.rows.length} of ${n} session${n === 1 ? '' : 's'} match`
  }

  /** Copies the link of the replay page of a row (the first page load of a session). */
  copyLink = (row: SessionRow) => waitForPromise(this.#copy(row))

  async #copy(row: SessionRow) {
    const path = this.router.urlFor('replay', row.replayId)
    const base = window.location.href.split('#')[0]!
    const link = window.location.hash ? `${base}#${path}` : `${window.location.origin}${path}`
    try {
      await navigator.clipboard.writeText(link)
      this.copied = 'The link is copied.'
    } catch {
      this.copied = link
    }
  }

  search = (event: Event) => this.args.controller.set('q', (event.target as HTMLInputElement).value)
  setSignal = (value: string) => this.args.controller.set('signal', value)
  setDays = (value: string) => this.args.controller.set('days', value)
  setMin = (event: Event) => this.args.controller.set('min', (event.target as HTMLSelectElement).value)

  <template>
    <ListInspector
      @label="Replay"
      @selected={{@controller.sel}}
      @ids={{this.ids}}
      @onSelect={{@controller.select}}
      @onClose={{@controller.close}}
      @onOpen={{this.open}}
    >
      <:list>
        <PageToolbar @title="Replays" @sub={{concat "sessions with a replay in " this.rangeText}}>
          <Segmented aria-label="Time range" @value={{@controller.days}} @options={{RANGES}} @onChange={{this.setDays}} />
        </PageToolbar>
        <Filters @page={{this}} @controller={{@controller}} />
        {{#if this.filtered}}
          <p class="bd-muted" role="status" data-test-match-count>{{this.matchText}}</p>
        {{/if}}
        {{#if this.rows.length}}
          <section class="bd-card bd-replay-list">
            <ReplaySessions @replays={{@model.replays}} @selected={{@controller.sel}} @onSelect={{@controller.select}} />
          </section>
        {{else if this.filtered}}
          <p class="bd-muted" data-test-no-replays>No session matches the filters.</p>
        {{else}}
          <p class="bd-muted" data-test-no-replays>No replays in {{this.rangeText}}. <a href={{GUIDE}}>Read the Replay guide page</a> to record replays.</p>
        {{/if}}
        <p class="bd-muted bd-page-note">A page records only with replay consent and a sample hit. It masks all text and inputs except the unmask list.</p>
        <KeyHints @keys={{LIST_KEYS}} />
      </:list>
      <:pane as |pane Header|>
        {{#let this.selected as |row|}}
          {{#if row}}
            <Header>
              <:title>{{if row.children "Session" "Replay"}} of <span class="bd-mono">{{row.person}}</span></:title>
            </Header>
            <pane.Body class="bd-inspector-body">
              <SessionPane @row={{row}} @page={{this}} />
            </pane.Body>
          {{else}}
            <Header @title="Replay" />
            <pane.Body><p class="bd-muted" data-test-no-selection>This replay is not in the list.</p></pane.Body>
          {{/if}}
        {{/let}}
      </:pane>
    </ListInspector>
  </template>
}

const ReplaysPage: TOC<{ Args: { model: ReplayListData; controller: ReplaysController } }> = <template>
  <ReplaysView @model={{@model}} @controller={{@controller}} />
</template>

export default ReplaysPage
