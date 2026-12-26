import Component from '@glimmer/component'
import type { TOC } from '@ember/component/template-only'
import { tracked } from '@glimmer/tracking'
import { on } from '@ember/modifier'
import { fn } from '@ember/helper'
import { service } from '@ember/service'
import type Owner from '@ember/owner'
import { Switch } from '@ember-joinery/ember'

import ReplayActivity from './replay-activity.gts'
import ReplayConsole from './replay-console.gts'
import ReplayNetwork from './replay-network.gts'
import ReplayElements from './replay-elements.gts'
import ReplayErrors from './replay-errors.gts'
import ReplayInfo from './replay-info.gts'
import type { ReplayClock } from '../replay-clock.ts'
import type ReplayTracesService from '../services/replay-traces.ts'
import { clockText } from '../replay-index.ts'
import type { ReplayRow } from '../replay-index.ts'
export { currentIndex, rowTone } from '../replay-panels.ts'
export type { PanelArgs } from '../replay-panels.ts'
import type { ReplayMeta } from '@benchdog-ts/core'

/** A tab of the inspector. */
export type InspectorTab = 'activity' | 'console' | 'network' | 'errors' | 'elements' | 'info'

const TABS: readonly { id: InspectorTab; label: string }[] = [
  { id: 'activity', label: 'Activity' },
  { id: 'console', label: 'Console' },
  { id: 'network', label: 'Network' },
  { id: 'errors', label: 'Errors' },
  { id: 'elements', label: 'Elements' },
  { id: 'info', label: 'Info' },
]

const eq = (a: unknown, b: unknown) => a === b

const TabList: TOC<{ Args: { inspector: ReplayInspector } }> = <template>
  <div class="bd-inspector-tabs" role="tablist" aria-label="Inspector" {{on "keydown" @inspector.tabKey}}>
    {{#each @inspector.tabs as |t|}}
      <button
        type="button"
        role="tab"
        id="bd-tab-{{t.id}}"
        aria-controls="bd-panel-{{t.id}}"
        aria-selected={{if (eq t.id @inspector.tab) "true" "false"}}
        tabindex={{if (eq t.id @inspector.tab) "0" "-1"}}
        data-test-tab={{t.id}}
        {{on "click" (fn @inspector.open t.id)}}
      >
        {{t.label}}
        {{#if t.count}}
          <span class="bd-count" data-tone={{if t.count.error "error"}}>{{t.count.n}}</span>
        {{/if}}
      </button>
    {{/each}}
  </div>
</template>

const Panel: TOC<{
  Args: {
    inspector: ReplayInspector
    clock: ReplayClock
    replayId: string
    meta: ReplayMeta | null
    row: string
  }
}> = <template>
  {{#if (eq @inspector.tab "activity")}}
    <ReplayActivity @clock={{@clock}} @selected={{@row}} @follow={{@inspector.follow}} @onSelect={{@inspector.select}} @onUserScroll={{@inspector.userScroll}} />
  {{else if (eq @inspector.tab "console")}}
    <ReplayConsole @clock={{@clock}} @selected={{@row}} @follow={{@inspector.follow}} @onSelect={{@inspector.select}} @onUserScroll={{@inspector.userScroll}} />
  {{else if (eq @inspector.tab "network")}}
    <ReplayNetwork @clock={{@clock}} @selected={{@row}} @follow={{@inspector.follow}} @onSelect={{@inspector.select}} @onUserScroll={{@inspector.userScroll}} />
  {{else if (eq @inspector.tab "errors")}}
    <ReplayErrors @clock={{@clock}} @replayId={{@replayId}} @selected={{@row}} @follow={{@inspector.follow}} @onSelect={{@inspector.select}} @onUserScroll={{@inspector.userScroll}} />
  {{else if (eq @inspector.tab "elements")}}
    <ReplayElements @clock={{@clock}} />
  {{else}}
    <ReplayInfo @clock={{@clock}} @meta={{@meta}} />
  {{/if}}
</template>

/**
 * The inspector of the replay page (FR-6 to FR-11): tabs with counts, and a panel for each one.
 * Each panel seeks the player on a row click, marks the current row, makes the rows after the
 * playhead grey, and follows the playhead while "Follow playback" is on. A scroll by the user
 * turns the follow off. "Show trace" adds the trace beside the replay (FR-18).
 */
export default class ReplayInspector extends Component<{
  Element: HTMLElement
  Args: {
    clock: ReplayClock
    replayId: string
    meta: ReplayMeta | null
    tab: string
    row: string
    onSelect: (target: { tab?: string; rowId?: string }) => void
  }
}> {
  @tracked follow = true
  @service('replay-traces') declare traces: ReplayTracesService

  constructor(owner: Owner, args: ReplayInspector['args']) {
    super(owner, args)
    this.traces.load(args.replayId)
  }

  get index() {
    return this.args.clock.index
  }

  get tab(): InspectorTab {
    return (TABS.find(t => t.id === this.args.tab)?.id ?? 'activity') as InspectorTab
  }

  get tabs() {
    const index = this.index
    const consoleErrors = index.console.filter(r => r.level === 'error').length
    const count: Record<InspectorTab, { n: number; error: boolean } | null> = {
      activity: { n: index.activity.length, error: false },
      console: { n: index.console.length, error: consoleErrors > 0 },
      network: { n: index.network.length, error: false },
      errors: { n: index.errors.length, error: index.errors.length > 0 },
      elements: null,
      info: null,
    }
    return TABS.map(t => ({ ...t, count: count[t.id] }))
  }

  open = (tab: InspectorTab) => this.args.onSelect({ tab })

  /** The APG tabs keys: Left and Right move to the next tab and open it, Home and End too. */
  tabKey = (event: KeyboardEvent) => {
    const at = TABS.findIndex(t => t.id === this.tab)
    const to = {
      ArrowRight: (at + 1) % TABS.length,
      ArrowLeft: (at - 1 + TABS.length) % TABS.length,
      Home: 0,
      End: TABS.length - 1,
    }[event.key]
    if (to === undefined) return
    event.preventDefault()
    const next = TABS[to]!
    this.open(next.id)
    const list = (event.currentTarget as HTMLElement)
    requestAnimationFrame(() => list.querySelector<HTMLElement>(`#bd-tab-${next.id}`)?.focus())
  }

  select = (row: ReplayRow) => {
    this.traces.follow()
    this.args.clock.pauseAt(row.time)
    this.args.onSelect({ tab: this.tab, rowId: row.id })
  }

  userScroll = () => (this.follow = false)
  setFollow = (on: boolean) => (this.follow = on)

  /** "Show trace": the trace panel beside the replay (FR-18). */
  setShowTrace = (on: boolean) => this.traces.setShown(on)

  get time() {
    return clockText(this.args.clock.time)
  }

  <template>
    <section class="bd-card bd-inspector" aria-label="Inspector" data-test-inspector ...attributes>
      <TabList @inspector={{this}} />
      <div class="bd-inspector-panel" role="tabpanel" id="bd-panel-{{this.tab}}" aria-labelledby="bd-tab-{{this.tab}}" data-test-panel={{this.tab}}>
        <Panel @inspector={{this}} @clock={{@clock}} @replayId={{@replayId}} @meta={{@meta}} @row={{@row}} />
      </div>
      <div class="bd-inspector-follow">
        <span>Rows after {{this.time}} are grey.</span>
        <span class="bd-inspector-switches">
          <label class="bd-replay-switch">
            <Switch @checked={{this.traces.shown}} @onCheckedChange={{this.setShowTrace}} data-test-show-trace />
            Show trace
          </label>
          <label class="bd-replay-switch">
            <Switch @checked={{this.follow}} @onCheckedChange={{this.setFollow}} data-test-follow />
            Follow playback
          </label>
        </span>
      </div>
    </section>
  </template>
}
