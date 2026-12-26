import {
  BENCHDOG_EVENT_TAG,
  CONSOLE_PLUGIN,
  INACTIVITY_MS,
  failedStatus,
  isUserInput,
} from '@benchdog-ts/core'
import type { BenchdogEvent, ReplayEvent } from '@benchdog-ts/core'

/** The kind of a row of the inspector. */
export type RowKind =
  | 'navigation'
  | 'click'
  | 'input'
  | 'state'
  | 'flag'
  | 'request'
  | 'error'
  | 'signal'
  | 'visibility'
  | 'console'

/** One row of the inspector: a time in the replay and what happened then. */
export interface ReplayRow {
  /** Unique in the replay. A request with a span uses its span id (the `row` query param). */
  id: string
  kind: RowKind
  /** Replay time in ms. */
  time: number
  /** The text of the row, as plain text. */
  text: string
  level?: 'error' | 'warn'
  traceId?: string
  spanId?: string
  /** The Harnessed selector of a click, an input or a signal. */
  selector?: string
  /** The Benchdog event or the console record of the row. */
  payload?: BenchdogEvent | ConsoleRecord
}

/** A console record of the rrweb console plugin. */
export interface ConsoleRecord {
  kind: 'console'
  level: string
  payload: string[]
  trace: string[]
}

/** The kind of a marker of the timeline. */
export type MarkerKind = 'navigation' | 'input' | 'failed' | 'error' | 'signal'

/** A marker of the timeline. */
export interface Marker {
  kind: MarkerKind
  time: number
  text: string
  rowId: string
}

/** A time span of the replay, in ms of replay time. */
export interface Period {
  from: number
  to: number
}

/** A gap in the data: the chunks between two times are missing. Absolute ms times. */
export interface DataGap {
  from: number
  to: number
}

/** The text of a console argument: a JSON string shows as its value, other JSON as JSON. */
export function consoleText(payload: readonly string[]): string {
  return payload
    .map(arg => {
      try {
        const value: unknown = JSON.parse(arg)
        return typeof value === 'string' ? value : arg
      } catch {
        return arg
      }
    })
    .join(' ')
}

/** The path of a URL of the page's origin, or the host and the path of another origin. */
export function requestName(url: string, origin: string): string {
  try {
    const u = new URL(url)
    return u.origin === origin ? `${u.pathname}${u.search}` : `${u.host}${u.pathname}`
  } catch {
    return url
  }
}

/** `mm:ss.s`. */
export function clockText(ms: number): string {
  const tenths = Math.max(0, Math.floor(ms / 100))
  const minutes = Math.floor(tenths / 600)
  const seconds = (tenths % 600) / 10
  return `${String(minutes).padStart(2, '0')}:${seconds.toFixed(1).padStart(4, '0')}`
}

/** A time in words for a screen reader: `35 seconds`, `1 minute 42 seconds`. */
export function timeWords(ms: number): string {
  const total = Math.floor(ms / 1000)
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  const part = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
  if (!minutes) return part(seconds, 'second')
  return seconds ? `${part(minutes, 'minute')} ${part(seconds, 'second')}` : part(minutes, 'minute')
}

/** A serialized node of an rrweb snapshot, as far as the index reads it. */
interface SnapshotNode {
  id: number
  type: number
  tagName?: string
  attributes?: Record<string, string | number | boolean | null>
  childNodes?: SnapshotNode[]
}

interface NodeInfo {
  tag: string
  attrs: Record<string, string>
  parent: number | null
}

/** The data of a meta event of rrweb (type 4). */
interface PageData {
  href?: string
  width?: number
  height?: number
}

/** The data of an incremental event of rrweb (type 3), as far as the index reads it. */
interface IncrementalData {
  source?: number
  type?: number
  id?: number
  adds?: { parentId: number; node: SnapshotNode }[]
  width?: number
  height?: number
}

/** The data of a plugin event of rrweb (type 6). */
interface PluginData {
  plugin?: string
  payload?: { level: string; payload: string[]; trace: string[] }
}

type EventOf<K extends BenchdogEvent['kind']> = Extract<BenchdogEvent, { kind: K }>

const isBenchdog = (e: ReplayEvent) =>
  e.type === 5 && (e.data as { tag?: string })?.tag === BENCHDOG_EVENT_TAG

/** The origin of a URL, or `''` when it is not a URL. */
function originOf(url: string | undefined): string {
  try {
    return new URL(url ?? '').origin
  } catch {
    return ''
  }
}

const viewportOf = (page: PageData | undefined) =>
  page?.width && page.height ? { width: page.width, height: page.height } : null

const consoleLevelOf = (level: string): { level?: 'error' | 'warn' } =>
  level === 'error' || level === 'warn' ? { level } : {}

const traceOf = (p: { traceId?: string; spanId?: string }) =>
  p.traceId ? { traceId: p.traceId, spanId: p.spanId } : {}

const byTime = (a: { time: number }, b: { time: number }) => a.time - b.time

/** Reads the events of a replay in time order, one time, and collects what the index shows. */
class EventReader {
  readonly activity: ReplayRow[] = []
  readonly console: ReplayRow[] = []
  readonly network: ReplayRow[] = []
  readonly errors: ReplayRow[] = []
  readonly signals: ReplayRow[] = []
  readonly inactive: Period[] = []
  readonly hidden: Period[] = []
  readonly flags: EventOf<'flag'>[] = []
  readonly urls: { time: number; url: string }[] = []
  readonly sizes: { time: number; width: number; height: number }[] = []
  meta: EventOf<'meta'> | null = null
  stop: string | null = null

  readonly #nodes = new Map<number, NodeInfo>()
  readonly #traceCounts = new Map<string, number>()
  #count = 0
  #lastInput: number | null = null
  #lastInputRow: ReplayRow | null = null
  #hiddenAt: number | null = null

  constructor(
    readonly start: number,
    readonly origin: string,
    /** With no Benchdog events, the index reads the clicks and the pages of rrweb. */
    readonly hasBenchdogEvents: boolean,
  ) {}

  #id(prefix: string): string {
    return `${prefix}-${++this.#count}`
  }

  read(e: ReplayEvent): void {
    const t = e.timestamp - this.start
    if (e.type === 4) this.#page(e.data as PageData, t)
    if (e.type === 2) walkSnapshot((e.data as { node: SnapshotNode }).node, null, this.#nodes)
    if (e.type === 3) this.#incremental(e, t)
    if (e.type === 6) this.#console(e.data as PluginData, t)
    if (isBenchdog(e)) this.#benchdog((e.data as { payload: BenchdogEvent }).payload, t)
  }

  /** Ends the last hidden period, and adds the count of the requests to the text of each click. */
  finish(duration: number): void {
    if (this.#hiddenAt !== null) this.hidden.push({ from: this.#hiddenAt, to: duration })
    // A click with the requests of its trace: "Click [data-test-place-order] → 2 requests".
    for (const row of this.activity) {
      const count = this.#requestsOf(row)
      if (count) row.text += ` → ${count} request${count === 1 ? '' : 's'}`
    }
    for (const rows of [this.activity, this.console, this.network, this.errors, this.signals]) {
      rows.sort(byTime)
    }
  }

  #requestsOf(row: ReplayRow): number {
    return row.kind === 'click' && row.traceId ? (this.#traceCounts.get(row.traceId) ?? 0) : 0
  }

  #page(d: PageData, t: number): void {
    if (d.href) this.urls.push({ time: t, url: d.href })
    this.#size(d, t)
    if (!this.hasBenchdogEvents && d.href && t > 0) {
      this.activity.push({
        id: this.#id('nav'),
        kind: 'navigation',
        time: t,
        text: `Navigate ${d.href}`,
      })
    }
  }

  #size(d: { width?: number; height?: number }, t: number): void {
    if (d.width && d.height) this.sizes.push({ time: t, width: d.width, height: d.height })
  }

  #incremental(e: ReplayEvent, t: number): void {
    const d = e.data as IncrementalData
    if (d.source === 0)
      for (const add of d.adds ?? []) walkSnapshot(add.node, add.parentId, this.#nodes)
    if (d.source === 4) this.#size(d, t)
    if (isUserInput(e)) this.#userInput(t)
    if (d.id === undefined) return
    if (d.source === 2 && d.type === 2) this.#oldClick(d.id, t)
    if (d.source === 5) this.#input(d.id, t)
  }

  #userInput(t: number): void {
    if (this.#lastInput !== null && t - this.#lastInput > INACTIVITY_MS) {
      this.inactive.push({ from: this.#lastInput, to: t })
    }
    this.#lastInput = t
  }

  /** An rrweb click (MouseInteraction type 2) of an older SDK. */
  #oldClick(node: number, t: number): void {
    if (this.hasBenchdogEvents) return
    const selector = selectorOf(this.#nodes, node)
    this.activity.push({
      id: this.#id('click'),
      kind: 'click',
      time: t,
      text: `Click ${selector}`,
      selector,
    })
  }

  /** One row for each run of input in one element. */
  #input(node: number, t: number): void {
    const selector = selectorOf(this.#nodes, node)
    const last = this.#lastInputRow
    if (last?.selector === selector && t - last.time < 2000) return
    this.#lastInputRow = {
      id: this.#id('input'),
      kind: 'input',
      time: t,
      text: `Input ${selector} · value masked`,
      selector,
    }
    this.activity.push(this.#lastInputRow)
  }

  #console(d: PluginData, t: number): void {
    if (d.plugin !== CONSOLE_PLUGIN || !d.payload) return
    this.console.push({
      id: this.#id('console'),
      kind: 'console',
      time: t,
      text: consoleText(d.payload.payload),
      ...consoleLevelOf(d.payload.level),
      payload: { kind: 'console', ...d.payload },
    })
  }

  #benchdog(p: BenchdogEvent, t: number): void {
    switch (p.kind) {
      case 'meta':
        this.meta = p
        break
      case 'stop':
        this.stop = p.reason
        break
      case 'navigation':
        this.#navigation(p, t)
        break
      case 'interaction':
        this.#interaction(p, t)
        break
      default:
        this.#pageEvent(p, t)
    }
  }

  #pageEvent(p: BenchdogEvent, t: number): void {
    switch (p.kind) {
      case 'request':
        this.#request(p)
        break
      case 'error':
        this.#error(p, t)
        break
      case 'signal':
        this.#signal(p, t)
        break
      case 'visibility':
        this.#visibility(p, t)
        break
      default:
        this.#appEvent(p, t)
    }
  }

  #appEvent(p: BenchdogEvent, t: number): void {
    if (p.kind === 'state') {
      this.activity.push({
        id: this.#id('state'),
        kind: 'state',
        time: t,
        text: `State ${p.machine}: ${p.to}`,
        payload: p,
      })
    } else if (p.kind === 'flag') {
      if (!this.flags.some(f => f.key === p.key)) this.flags.push(p)
      this.activity.push({
        id: this.#id('flag'),
        kind: 'flag',
        time: t,
        text: `Flag ${p.key} = ${String(p.variation ?? p.value)}`,
        payload: p,
      })
    }
  }

  #navigation(p: EventOf<'navigation'>, t: number): void {
    this.urls.push({ time: t, url: p.url })
    this.activity.push({
      id: this.#id('nav'),
      kind: 'navigation',
      time: t,
      text: `Navigate ${requestName(p.url, this.origin) || p.url}${p.route ? ` · route ${p.route}` : ''}`,
      payload: p,
    })
  }

  #interaction(p: EventOf<'interaction'>, t: number): void {
    this.activity.push({
      id: p.spanId,
      kind: 'click',
      time: t,
      text: `${p.action === 'submit' ? 'Submit' : 'Click'} ${p.selector}`,
      selector: p.selector,
      traceId: p.traceId,
      spanId: p.spanId,
      payload: p,
    })
  }

  #request(p: EventOf<'request'>): void {
    const row: ReplayRow = {
      id: p.spanId ?? this.#id('request'),
      kind: 'request',
      time: p.start - this.start,
      text: `${p.method} ${requestName(p.url, this.origin)} ${p.status || 'failed'}`,
      ...(failedStatus(p.status) ? { level: 'warn' as const } : {}),
      ...traceOf(p),
      payload: p,
    }
    this.network.push(row)
    if (p.initiator === 'fetch' || p.initiator === 'xhr') this.activity.push(row)
    if (p.traceId) this.#traceCounts.set(p.traceId, (this.#traceCounts.get(p.traceId) ?? 0) + 1)
  }

  #error(p: EventOf<'error'>, t: number): void {
    const row: ReplayRow = {
      id: `error-${Math.round(t)}`,
      kind: 'error',
      time: t,
      text: `${p.type}: ${p.message}`,
      level: 'error',
      ...traceOf(p),
      payload: p,
    }
    this.errors.push(row)
    this.activity.push(row)
  }

  #signal(p: EventOf<'signal'>, t: number): void {
    const time = p.time ? p.time - this.start : t
    const name = { rage: 'Rage click', dead: 'Dead click', error: 'Error click' }[p.signal]
    const row: ReplayRow = {
      id: `signal-${p.signal}-${Math.round(time)}`,
      kind: 'signal',
      time,
      text: `${name} ${p.selector}${p.count > 1 ? ` × ${p.count}` : ''}`,
      level: p.signal === 'dead' ? 'warn' : 'error',
      selector: p.selector,
      payload: p,
    }
    this.signals.push(row)
    this.activity.push(row)
  }

  #visibility(p: EventOf<'visibility'>, t: number): void {
    if (p.hidden) this.#hiddenAt = t
    else if (this.#hiddenAt !== null) {
      this.hidden.push({ from: this.#hiddenAt, to: t })
      this.#hiddenAt = null
    }
    this.activity.push({
      id: this.#id('visibility'),
      kind: 'visibility',
      time: t,
      text: p.hidden ? 'Tab hidden' : 'Tab shown',
      payload: p,
    })
  }
}

const markerOf =
  (kind: MarkerKind) =>
  (row: ReplayRow): Marker => ({ kind, time: row.time, text: row.text, rowId: row.id })

const activityMarkers = (row: ReplayRow): Marker[] => {
  if (row.kind === 'navigation') return [markerOf('navigation')(row)]
  return row.kind === 'click' || row.kind === 'input' ? [markerOf('input')(row)] : []
}

/**
 * The rows, the markers and the time spans of one replay, from its events. The player builds it
 * one time, when the replay loads; each panel reads it with the time of the clock.
 */
export class ReplayIndex {
  /** The time of the first event (ms since the epoch). */
  readonly start: number
  /** The replay time of the last event, in ms. */
  readonly duration: number
  /** The viewport of the first meta event, or `null`. */
  readonly viewport: { width: number; height: number } | null
  readonly hasSnapshot: boolean
  /** `true` when the SDK wrote Benchdog events (0.6 and later). */
  readonly hasBenchdogEvents: boolean
  /** The reason of the stop event, or `null`. */
  readonly stopReason: string | null
  readonly activity: ReplayRow[]
  readonly console: ReplayRow[]
  readonly network: ReplayRow[]
  readonly errors: ReplayRow[]
  readonly signals: ReplayRow[]
  /** Periods of more than 10 s with no user input: the player can skip them. */
  readonly inactive: Period[]
  /** Periods with the tab hidden. */
  readonly hidden: Period[]
  /** Periods with no data (missing chunks). */
  readonly gaps: Period[]
  /** The meta event of the SDK, or `null`. */
  readonly meta: EventOf<'meta'> | null
  /** The flags that the page checked, in order, one time each. */
  readonly flags: EventOf<'flag'>[]
  private readonly urls: { time: number; url: string }[]
  private readonly sizes: { time: number; width: number; height: number }[]

  constructor(events: readonly unknown[], gaps: readonly DataGap[] = []) {
    const list = (events as ReplayEvent[])
      .filter(e => e && typeof e.timestamp === 'number')
      .sort((a, b) => a.timestamp - b.timestamp)
    const start = list[0]?.timestamp ?? 0
    this.start = start
    this.duration = list.length ? list.at(-1)!.timestamp - start : 0
    const page = list.find(e => e.type === 4)?.data as PageData | undefined
    this.viewport = viewportOf(page)
    this.hasSnapshot = list.some(e => e.type === 2)
    this.hasBenchdogEvents = list.some(isBenchdog)

    const reader = new EventReader(start, originOf(page?.href), this.hasBenchdogEvents)
    for (const e of list) reader.read(e)
    reader.finish(this.duration)
    this.activity = reader.activity
    this.console = reader.console
    this.network = reader.network
    this.errors = reader.errors
    this.signals = reader.signals
    this.inactive = reader.inactive
    this.hidden = reader.hidden
    this.meta = reader.meta
    this.flags = reader.flags
    this.urls = reader.urls
    this.sizes = reader.sizes
    this.stopReason = reader.stop
    this.gaps = gaps.map(gap => ({ from: gap.from - start, to: gap.to - start }))
  }

  /** The URL of the page at a replay time. */
  urlAt(time: number): string {
    let url = this.urls[0]?.url ?? ''
    for (const u of this.urls) if (u.time <= time) url = u.url
    return url
  }

  /** The viewport at a replay time. */
  viewportAt(time: number): { width: number; height: number } | null {
    let size = this.viewport
    for (const s of this.sizes) if (s.time <= time) size = { width: s.width, height: s.height }
    return size
  }

  /** The markers of the timeline, in time order. */
  get markers(): Marker[] {
    return [
      ...this.activity.flatMap(activityMarkers),
      ...this.network.filter(row => row.level).map(markerOf('failed')),
      ...this.errors.map(markerOf('error')),
      ...this.signals.map(markerOf('signal')),
    ].sort(byTime)
  }

  /**
   * The signals in time order: the errors, the failed requests and the frustration signals, with
   * the tab of their row. "Next signal" goes to them.
   */
  get signalRows(): { row: ReplayRow; tab: 'errors' | 'network' | 'activity' }[] {
    return [
      ...this.errors.map(row => ({ row, tab: 'errors' as const })),
      ...this.network.filter(r => r.level).map(row => ({ row, tab: 'network' as const })),
      ...this.signals.map(row => ({ row, tab: 'activity' as const })),
    ].sort((a, b) => a.row.time - b.row.time)
  }

  /** The row with this id in any list, or `undefined`. */
  row(id: string): ReplayRow | undefined {
    return [...this.activity, ...this.network, ...this.console, ...this.errors].find(
      r => r.id === id,
    )
  }

  /** The click count on an element with this selector. */
  clicksOn(selector: string): number {
    return this.activity.filter(r => r.kind === 'click' && r.selector === selector).length
  }

  /** The inactive period at a time, or `undefined`. */
  inactiveAt(time: number): Period | undefined {
    return this.inactive.find(p => time >= p.from && time < p.to)
  }
}

/** The attributes of a snapshot node as text, with no `null` and no `false`. */
function attributesOf(node: SnapshotNode): Record<string, string> {
  const attrs: Record<string, string> = {}
  for (const [k, v] of Object.entries(node.attributes ?? {})) {
    if (v !== null && v !== false) attrs[k] = String(v)
  }
  return attrs
}

function walkSnapshot(node: SnapshotNode, parent: number | null, nodes: Map<number, NodeInfo>) {
  const element = node.type === 2
  const tag = element ? String(node.tagName ?? '').toLowerCase() : ''
  nodes.set(node.id, { tag, attrs: element ? attributesOf(node) : {}, parent })
  for (const child of node.childNodes ?? []) walkSnapshot(child, node.id, nodes)
}

/** The `data-test-*` selector of a node or of its nearest parent that has one, or `null`. */
function testSelector(nodes: Map<number, NodeInfo>, id: number): string | null {
  let info = nodes.get(id)
  while (info) {
    const test = Object.entries(info.attrs).find(([k]) => k.startsWith('data-test-'))
    if (test) return `[${test[0]}${test[1] ? `="${test[1]}"` : ''}]`
    info = info.parent === null ? undefined : nodes.get(info.parent)
  }
  return null
}

/** The Harnessed selector of a node, as the RUM names elements (`elementName`). */
function selectorOf(nodes: Map<number, NodeInfo>, id: number): string {
  const test = testSelector(nodes, id)
  if (test !== null) return test
  const info = nodes.get(id)
  if (!info?.tag) return 'unknown'
  const label = info.attrs['aria-label']
  if (label) return `${info.tag} "${label}"`
  return info.attrs.id ? `${info.tag}#${info.attrs.id}` : info.tag
}
