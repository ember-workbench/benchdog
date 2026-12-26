import type { TOC } from '@ember/component/template-only'
import Component from '@glimmer/component'
import { tracked } from '@glimmer/tracking'
import { array, concat, hash } from '@ember/helper'
import { on } from '@ember/modifier'
import { LinkTo } from '@ember/routing'
import { service } from '@ember/service'
import type RouterService from '@ember/routing/router-service'
import { Button } from '@ember-joinery/ember'

import PageToolbar from '../components/page-toolbar.gts'
import ReplayInspector from '../components/replay-inspector.gts'
import ReplayPlayer from '../components/replay-player.gts'
import ReplaySplit from '../components/replay-split.gts'
import ReplayTracePanel from '../components/replay-trace-panel.gts'
import type ReplayTracesService from '../services/replay-traces.ts'
import { clockText } from '../replay-index.ts'
import type ReplayController from '../controllers/replay.ts'
import { playNextOnOpen } from '../routes/replay.ts'
import type { ReplayModel } from '../routes/replay.ts'

type Loaded = Extract<ReplayModel, { gone: false }>

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

const ReplayActions: TOC<{ Args: { page: ReplayView } }> = <template>
  <div class="bd-replay-actions">
    {{#if @page.previous}}
      <LinkTo @route="replay" @model={{@page.previous.replayId}} @query={{hash t=null tab=null row=null at=null}} class="bd-link-button" title="Page load {{@page.previous.pageLoad}} in this session" data-test-previous-page>← Previous</LinkTo>
    {{/if}}
    {{#if @page.next}}
      <LinkTo @route="replay" @model={{@page.next.replayId}} @query={{hash t=null tab=null row=null at=null}} class="bd-link-button" title="Page load {{@page.next.pageLoad}} in this session" data-test-next-page>Next →</LinkTo>
    {{/if}}
    <Button @variant="outline" data-test-copy-link {{on "click" @page.copyLink}}>{{@page.copyText}}</Button>
    <span class="bd-muted" role="status" data-test-copied>{{@page.copied}}</span>
  </div>
</template>

const ReplayFacts: TOC<{ Args: { page: ReplayView } }> = <template>
  <ul class="bd-replay-facts" aria-label="About this replay" data-test-replay-facts>
    <li><b>{{@page.started}}</b> · {{@page.duration}}</li>
    {{#if @page.meta.pageLoad}}
      <li data-test-fact="page-load">Page load <b>{{@page.meta.pageLoad}} of {{@page.pageLoads.length}}</b> in session <span class="bd-mono">{{@page.meta.sessionId}}</span></li>
    {{/if}}
    {{#if @page.meta.device}}
      <li>{{@page.meta.device}}{{#if @page.viewport}} · {{@page.viewport}}{{/if}}</li>
    {{/if}}
    {{#if @page.meta.release}}
      <li>Release <span class="bd-mono">{{@page.meta.release}}</span></li>
    {{/if}}
    {{#if @page.counts.length}}
      <li>{{#each @page.counts as |c|}}<span class="bd-signal" data-tone={{c.tone}}>{{c.text}}</span> {{/each}}</li>
    {{/if}}
  </ul>
</template>

/**
 * The replay page: the facts of the replay, the buttons for the page loads of its session, a
 * link at the current time, and the split view of the player and the inspector (FR-17).
 */
class ReplayView extends Component<{ Args: { model: Loaded; controller: ReplayController } }> {
  @service declare router: RouterService
  @service('replay-traces') declare traces: ReplayTracesService
  @tracked copied = ''

  get clock() {
    return this.args.model.clock
  }

  get meta() {
    return this.args.model.meta
  }

  get person() {
    return this.meta?.userId || this.meta?.anonymousId || 'anonymous'
  }

  get started() {
    const iso = new Date(this.clock.index.start).toISOString()
    return `${iso.slice(0, 10)} ${iso.slice(11, 19)}`
  }

  get duration() {
    return clockText(this.clock.duration).replace(/\.\d$/, '')
  }

  get pageLoads() {
    return this.meta?.pageLoads ?? []
  }

  get position() {
    const at = this.pageLoads.findIndex(p => p.replayId === this.args.model.replayId)
    return at
  }

  get previous() {
    return this.position > 0 ? this.pageLoads[this.position - 1] : undefined
  }

  get next() {
    return this.position >= 0 ? this.pageLoads[this.position + 1] : undefined
  }

  get viewport() {
    const v = this.clock.index.viewport
    return v ? `${v.width}×${v.height}` : ''
  }

  get counts() {
    const index = this.clock.index
    const failed = index.network.filter(r => r.level).length
    const rage = index.signals.filter(r => r.text.startsWith('Rage')).length
    const dead = index.signals.filter(r => r.text.startsWith('Dead')).length
    return [
      index.errors.length ? { tone: 'error', text: plural(index.errors.length, 'error') } : null,
      failed ? { tone: 'warn', text: plural(failed, 'failed request') } : null,
      rage ? { tone: 'error', text: plural(rage, 'rage click') } : null,
      dead ? { tone: 'warn', text: plural(dead, 'dead click') } : null,
    ].filter(Boolean) as { tone: string; text: string }[]
  }

  get copyText() {
    return `Copy link at ${clockText(this.clock.time).replace(/\.\d$/, '')}`
  }

  /** A link to this replay at the time now, with the open tab (FR-5). */
  copyLink = async () => {
    const t = (Math.round(this.clock.time / 100) / 10).toString()
    const tab = this.args.controller.tab
    const path = this.router.urlFor('replay', this.args.model.replayId, {
      queryParams: { t, tab: tab || null, row: null, at: null },
    })
    const base = window.location.href.split('#')[0]!
    const link = window.location.hash ? `${base}#${path}` : `${window.location.origin}${path}`
    try {
      await navigator.clipboard.writeText(link)
      this.copied = 'The link is copied.'
    } catch {
      this.copied = link
    }
  }

  playNext = () => {
    if (!this.next) return
    playNextOnOpen()
    void this.router.transitionTo('replay', this.next.replayId, {
      queryParams: { t: null, tab: null, row: null, at: null },
    })
  }

  <template>
    <div class="bd-replay-page" data-test-replay-page>
      <PageToolbar @title={{concat "Replay of " this.person}}>
        <:crumb><LinkTo @route="replays">Replays</LinkTo></:crumb>
        <:sub>{{#if this.meta.pageLoad}}page {{this.meta.pageLoad}} of {{this.pageLoads.length}}{{/if}}</:sub>
        <:default>
          <ReplayActions @page={{this}} />
        </:default>
      </PageToolbar>
      <ReplayFacts @page={{this}} />
      <ReplaySplit @trace={{this.traces.shown}} class="bd-replay-body">
        <:player>
          <ReplayPlayer
            @events={{@model.events}}
            @gaps={{@model.gaps}}
            @clock={{this.clock}}
            @truncated={{@model.truncated}}
            @fitHeight={{true}}
            @onSelect={{@controller.select}}
          />
          {{! As on the board: the button shows the whole time, not only at the end. }}
          {{#if this.next}}
            <p class="bd-replay-next"><Button @variant="default" data-test-play-next {{on "click" this.playNext}}>Play the next page load</Button></p>
          {{/if}}
        </:player>
        <:inspector>
          <ReplayInspector
            @clock={{this.clock}}
            @replayId={{@model.replayId}}
            @meta={{@model.meta}}
            @tab={{@controller.tab}}
            @row={{@controller.row}}
            @onSelect={{@controller.select}}
          />
        </:inspector>
        <:trace>
          <ReplayTracePanel @clock={{this.clock}} @row={{@controller.row}} />
        </:trace>
      </ReplaySplit>
    </div>
  </template>
}

/** The loaded replay, or `null` for a replay that is gone (404). */
const loaded = (model: ReplayModel): Loaded | null => (model.gone ? null : model)

const ReplayPage: TOC<{ Args: { model: ReplayModel; controller: ReplayController } }> = <template>
  {{#let (loaded @model) as |replay|}}
    {{#if replay}}
      {{! A new view for each replay, so "Next" loads the traces of the new replay. }}
      {{#each (array replay.replayId) key="@identity"}}
        <ReplayView @model={{replay}} @controller={{@controller}} />
      {{/each}}
    {{else}}
      <PageToolbar @title="Replay">
        <:crumb><LinkTo @route="replays">Replays</LinkTo></:crumb>
        <:sub><span class="bd-mono">{{@model.replayId}}</span></:sub>
      </PageToolbar>
      <p class="bd-card bd-card-padded" data-test-stage-message>This replay was deleted or is older than 30 days</p>
    {{/if}}
  {{/let}}
</template>

export default ReplayPage
