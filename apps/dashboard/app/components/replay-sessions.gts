import type { TOC } from '@ember/component/template-only'
import { hash } from '@ember/helper'
import { LinkTo } from '@ember/routing'
import type { ReplaySummary } from '@benchdog-ts/core'

import DataGrid from './data-grid.gts'
import RelativeTime from './relative-time.gts'

/** One row of the list: a session, or one page load of a session (FR-14). */
export interface SessionRow {
  id: string
  /** The replay that "Play" opens: the first page load of a session, or the page load. */
  replayId: string
  person: string
  entryUrl: string
  start: string
  durationMs: number
  pages: number
  signals: string
  /** The signals as badges: the text and the tone (`error` or `warn`). */
  signalList: { text: string; tone: string }[]
  device: string
  /** The name of the play link of the row. */
  playLabel: string
  children?: SessionRow[]
}

export const time = (iso: unknown) => `${String(iso).slice(0, 10)} ${String(iso).slice(11, 19)}`

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

type Counts = { errors: number; failedRequests: number; rageClicks: number; deadClicks: number }

const signalList = (r: Counts) =>
  [
    r.errors ? { text: plural(r.errors, 'error'), tone: 'error' } : null,
    r.failedRequests ? { text: plural(r.failedRequests, 'failed request'), tone: 'error' } : null,
    r.rageClicks ? { text: plural(r.rageClicks, 'rage click'), tone: 'warn' } : null,
    r.deadClicks ? { text: plural(r.deadClicks, 'dead click'), tone: 'warn' } : null,
  ].filter(s => s !== null)

const signalText = (r: Counts) =>
  signalList(r)
    .map(s => s.text)
    .join(' · ')

/** The path and the query of a URL, as the boards show the first page. */
export const pathOf = (url: string) => {
  try {
    const u = new URL(url)
    return `${u.pathname}${u.search}`
  } catch {
    return url
  }
}

const duration = (r: ReplaySummary) => Math.max(0, Date.parse(r.end) - Date.parse(r.start))

const personOf = (r: ReplaySummary) => r.userId || r.anonymousId || 'anonymous'

const pageRow = (r: ReplaySummary, inSession = false): SessionRow => ({
  id: r.replayId,
  replayId: r.replayId,
  person: personOf(r),
  entryUrl: r.entryUrl,
  start: r.start,
  durationMs: duration(r),
  pages: 1,
  signals: signalText(r),
  signalList: signalList(r),
  device: r.device,
  playLabel: inSession
    ? `Play page load ${r.pageLoad} of ${personOf(r)}`
    : `Play the replay of ${personOf(r)} at ${time(r.start)}`,
})

/** The row of a session with more than one page load. `loads` is in the order of the page loads. */
function sessionRow(key: string, loads: ReplaySummary[]): SessionRow {
  const first = loads[0]!
  const start = loads.reduce((s, r) => (r.start < s ? r.start : s), first.start)
  const end = loads.reduce((e, r) => (r.end > e ? r.end : e), first.end)
  const sum = (f: (r: ReplaySummary) => number) => loads.reduce((n, r) => n + f(r), 0)
  const counts = {
    errors: sum(r => r.errors),
    failedRequests: sum(r => r.failedRequests),
    rageClicks: sum(r => r.rageClicks),
    deadClicks: sum(r => r.deadClicks),
  }
  return {
    id: key,
    replayId: first.replayId,
    person: personOf(first),
    entryUrl: first.entryUrl,
    start,
    durationMs: Date.parse(end) - Date.parse(start),
    pages: loads.length,
    signals: signalText(counts),
    signalList: signalList(counts),
    device: first.device,
    playLabel: `Play the session of ${personOf(first)} at ${time(start)}`,
    children: loads.map(r => pageRow(r, true)),
  }
}

/**
 * The replays grouped into sessions: one row for each session, the newest first. A session with
 * more than one page load has a row for each page load under it.
 */
export function sessionRows(replays: readonly ReplaySummary[]): SessionRow[] {
  const groups = new Map<string, ReplaySummary[]>()
  for (const r of replays) {
    const key = r.sessionId || `replay:${r.replayId}`
    groups.set(key, [...(groups.get(key) ?? []), r])
  }
  const rows: SessionRow[] = []
  for (const [key, list] of groups) {
    const loads = [...list].sort((a, b) => a.pageLoad - b.pageLoad || (a.start < b.start ? -1 : 1))
    rows.push(loads.length === 1 ? pageRow(loads[0]!) : sessionRow(key, loads))
  }
  return rows.sort((a, b) => (a.start > b.start ? -1 : a.start < b.start ? 1 : 0))
}

export const clock = (ms: unknown) => {
  const s = Math.round(Number(ms) / 1000)
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
}
const replay = (r: SessionRow) => r.replayId
const person = (r: SessionRow) => r.person
const entryPath = (r: SessionRow) => pathOf(r.entryUrl)
const start = (r: SessionRow) => r.start
const durationMs = (r: SessionRow) => r.durationMs
const pages = (r: SessionRow) => r.pages
const signals = (r: SessionRow) => r.signals
const device = (r: SessionRow) => r.device
const rowId = (r: SessionRow) => r.id
const children = (r: SessionRow) => r.children

/** `selected` for the row in the inspector. */
const toneOf = (selected: string | undefined) => (r: SessionRow) =>
  selected && r.id === selected ? 'selected' : undefined

/**
 * The sessions of the replays as a grid: a session with more than one page load opens (FR-14).
 * The person links to the row in the inspector of the Replays page (console WI-4).
 */
const ReplaySessions: TOC<{
  Element: HTMLElement
  Args: {
    replays: readonly ReplaySummary[]
    /** The id of the row in the inspector, or `''`. */
    selected?: string
    onSelect?: (id: string) => void
  }
}> = <template>
  <DataGrid
    @label="Replays"
    @rows={{sessionRows @replays}}
    @rowId={{rowId}}
    @subRows={{children}}
    @maxRows={{15}}
    @onRowActivate={{@onSelect}}
    @rowTone={{toneOf @selected}}
    ...attributes
    as |g|
  >
    {{! The play link of a row: it opens the replay page. }}
    <g.Column @id="play" @label="Play" @value={{replay}} @minSize={{80}}>
      <:cell as |c|><LinkTo @route="replay" @model={{c.data.replayId}} @query={{hash t=null tab=null row=null at=null}} aria-label={{c.data.playLabel}} data-test-play-link>▶ Play</LinkTo></:cell>
    </g.Column>
    <g.Column @id="person" @at="title" @label="User" @value={{person}} @flex={{2}} @minSize={{112}}>
      <:cell as |c|><LinkTo @route="replays" @query={{hash sel=c.data.id}} class="bd-mono" data-test-person>{{c.text}}</LinkTo></:cell>
    </g.Column>
    <g.Column @id="url" @at="meta" @label="First page" @value={{entryPath}} @flex={{3}} @minSize={{160}} @cellKind="cheap">
      <:cell as |c|><span class="bd-mono" title={{c.data.entryUrl}} data-test-entry-path>{{c.text}}</span></:cell>
    </g.Column>
    <g.Column @id="duration" @at="end" @label="Duration" @value={{durationMs}} @format={{clock}} @sortable={{true}} @align="end" @minSize={{96}} />
    <g.Column @id="pages" @label="Pages" @value={{pages}} @align="end" @minSize={{72}} />
    <g.Column @id="signals" @label="Signals" @value={{signals}} @flex={{2}} @minSize={{176}}>
      <:cell as |c|>
        <span class="bd-signals" data-test-session-signals>{{#each c.data.signalList as |sig|}}<span class="bd-signal" data-tone={{sig.tone}}>{{sig.text}}</span> {{/each}}</span>
      </:cell>
    </g.Column>
    <g.Column @id="start" @at="sub" @label="Started" @value={{start}} @sortable={{true}} @minSize={{96}}>
      <:cell as |c|><RelativeTime @iso={{c.data.start}} /></:cell>
    </g.Column>
    <g.Column @id="device" @label="Device" @value={{device}} @minSize={{140}} />
  </DataGrid>
</template>

export default ReplaySessions
