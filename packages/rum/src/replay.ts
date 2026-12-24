import {
  BENCHDOG_EVENT_TAG,
  CAPTURE_LIMITS,
  CONSOLE_PLUGIN,
  captureHeaders,
  captureRules,
  cutText,
  frustrationSignals,
  networkAllowed,
  redact,
  replayChunkSummary,
  replayMasked,
  replaySampled,
} from '@benchdog-ts/core'
import type {
  BenchdogEvent,
  CaptureRules,
  FrustrationSignal,
  ObserveRules,
  ReplayElement,
  ReplayEvent,
  RequestInitiator,
  SignalInput,
} from '@benchdog-ts/core'

import { elementName } from './element.js'
import { serverTrace } from './index.js'
import { on, randomHex } from './page.js'
import type { Rum, RumRequest, RumSignal } from './index.js'

/** The options of rrweb's `record` that the replay sets. */
export interface RecordOptions {
  emit(event: unknown): void
  maskAllInputs: boolean
  maskTextSelector: string
  maskTextFn(text: string, element: HTMLElement | null): string
  maskInputFn(text: string, element: HTMLElement): string
  /** The rrweb record plugins: the console plugin when the capture rules record a level. */
  plugins?: unknown[]
}

/** rrweb's `record`, or a fake for tests. It gives the function that stops the recording. */
export type RecordFn = ((options: RecordOptions) => (() => void) | undefined) & {
  /** Writes a custom event into the stream (rrweb `record.addCustomEvent`). */
  addCustomEvent?: (tag: string, payload: unknown) => void
}

/** The options of the rrweb console plugin that the replay sets. */
export interface ConsolePluginOptions {
  level: string[]
  lengthThreshold: number
  stringifyOptions: { stringLengthLimit: number; numOfKeysLimit: number; depthOfLimit: number }
}

/** Options for {@link startReplay}. */
export interface ReplayOptions {
  /** The unmask list (OBSERVE.md section 5): `rules.unmask` of the client payload. */
  unmask?: string[]
  /** The capture rules (OBSERVE.md section 5.3): `rules.capture` of the client payload. */
  capture?: CaptureRules
  /** The redaction rules for console text, URLs, headers and bodies. Default: the RUM rules. */
  rules?: ObserveRules
  /** The share of sessions (or page loads) to record, from 0 to 1. Default 0.1. */
  sampleRate?: number
  /**
   * `session` (default): one decision for each session, from `bucket(session.id)`, so all the
   * page loads of a sampled session record. `page`: one random decision for each page load.
   */
  sampleBy?: 'session' | 'page'
  /** Detect rage, dead and error clicks (OBSERVE.md section 8.3). Default `true`. */
  signals?: boolean
  /** Send a chunk this often. Default 5000. */
  chunkMs?: number
  /** rrweb's `record`. Default: `@rrweb/record`, which loads only now (it is not in the RUM budget). */
  record?: RecordFn
  /** The rrweb console plugin. Default: `@rrweb/rrweb-plugin-console-record`, loaded only now. */
  consolePlugin?: (options: ConsolePluginOptions) => unknown
  /** A number from 0 to 1, for the sample by page. Default `Math.random`. */
  random?: () => number
  /** The id of the replay. Default: 16 random bytes as hex. */
  id?: string
  /** The clock. Default `Date.now`. */
  now?: () => number
  /**
   * The Resource Timing entries of other resources, and the navigation entry of the document.
   * Default: a `PerformanceObserver`.
   */
  observeResources?: (report: (entries: PerformanceResourceTiming[]) => void) => () => void
}

/** A session replay that records. */
export interface Replay {
  readonly id: string
  /** The page load number of this replay in its session, from 1. */
  readonly pageLoad: number
  /** Sends the events that are not sent yet. */
  flush(): void
  /** Stops the recording, and sends the last events. */
  stop(): void
}

/** The elements from the root to `element`, for `replayMasked`. */
export function elementPath(element: Element | null): ReplayElement[] {
  const path: ReplayElement[] = []
  for (let e = element; e; e = e.parentElement) {
    const attrs: Record<string, string> = {}
    for (const a of e.attributes) attrs[a.name] = a.value
    path.unshift({ tag: e.tagName.toLowerCase(), attrs })
  }
  return path
}

const hide = (text: string) => text.replace(/\S/g, '*')

/**
 * The rrweb options that mask all text and all input values, except in the elements that the
 * unmask list or `data-benchdog-unmask` shows (OBSERVE.md section 5.2). rrweb sends each text
 * node and each input value through the functions, so the rule of the spec decides.
 */
export function maskOptions(unmask: string[]): Omit<RecordOptions, 'emit' | 'plugins'> {
  const masked = (element: Element | null) => replayMasked(unmask, elementPath(element))
  return {
    maskAllInputs: true,
    maskTextSelector: '*',
    maskTextFn: (text, element) => (masked(element) ? hide(text) : text),
    maskInputFn: (text, element) => (masked(element) ? hide(text) : text),
  }
}

/** The elements that a dead click can be on (OBSERVE.md section 8.3). */
const CONTROL = 'a, button, input[type=submit], input[type=button], [role=button]'

/**
 * Detects rage, dead and error clicks with the rules of OBSERVE.md section 8.3. It keeps the
 * inputs of the last 10 s, and reports each signal one time, when it can no longer change.
 */
export class SignalDetector {
  private inputs: SignalInput[] = []
  private readonly seen = new Set<string>()

  constructor(private readonly report: (signal: FrustrationSignal) => void) {}

  click(time: number, target: Element | null): void {
    this.inputs.push({
      kind: 'click',
      time,
      selector: elementName(target),
      control: Boolean(target?.closest?.(CONTROL)),
      ignored: Boolean(target?.closest?.('[data-benchdog-ignore-clicks]')),
    })
  }

  /** A DOM mutation, a scroll or a navigation. */
  change(time: number): void {
    const last = this.inputs.at(-1)
    if (last?.kind === 'change' && last.time === time) return
    this.inputs.push({ kind: 'change', time })
  }

  error(time: number): void {
    this.inputs.push({ kind: 'error', time })
  }

  /** Reports the signals that are final at `now`. */
  check(now: number): void {
    for (const s of frustrationSignals(this.inputs, now)) {
      const wait = s.signal === 'rage' ? 2000 : s.signal === 'error' ? 1000 : 0
      const key = `${s.signal} ${s.time} ${s.selector}`
      if (now - s.time <= wait || this.seen.has(key)) continue
      this.seen.add(key)
      this.report(s)
    }
    this.inputs = this.inputs.filter(i => now - i.time < 10_000)
  }
}

/** The key of the page load counter of a session in `localStorage`. */
const PAGE_KEY = 'benchdog.replay.page'

/** The page load number of this page in the session: 1 for the first. */
function nextPageLoad(session: string): number {
  try {
    const store = globalThis.localStorage
    const saved = JSON.parse(store.getItem(PAGE_KEY) ?? '{}') as { s?: string; n?: number }
    const n = saved.s === session ? (saved.n ?? 0) + 1 : 1
    store.setItem(PAGE_KEY, JSON.stringify({ s: session, n }))
    return n
  } catch {
    return 1
  }
}

/** The text of a request or response body for the event: text, or its type and size. */
async function bodyText(body: unknown): Promise<string | undefined> {
  if (body === undefined || body === null) return undefined
  if (typeof body === 'string') return body
  if (body instanceof URLSearchParams) return body.toString()
  const size =
    (body as { size?: number; byteLength?: number }).size ??
    (body as { byteLength?: number }).byteLength
  const type = (body as object).constructor?.name ?? 'Body'
  return `[${type} ${size ?? '?'} bytes]`
}

type Capture = ReturnType<typeof captureRules>
type RequestEvent = Extract<BenchdogEvent, { kind: 'request' }>
type PageWindow = typeof globalThis & Window

/** A Benchdog event in the rrweb stream. */
const customEvent = (timestamp: number, payload: BenchdogEvent) => ({
  type: 5,
  timestamp,
  data: { tag: BENCHDOG_EVENT_TAG, payload },
})

/**
 * The events in order. A console record or a request waits for the async redaction: it is a
 * promise until then, and `take` gives only the events before the first promise.
 */
interface EventBuffer {
  push(event: unknown): void
  take(): unknown[]
  /** The events and the promises that wait. */
  readonly events: unknown[]
  clear(): void
}

function createBuffer(): EventBuffer {
  const events: unknown[] = []
  const settle = (event: unknown, value?: unknown) => {
    const at = events.indexOf(event)
    if (at < 0) return
    if (value === undefined) events.splice(at, 1)
    else events[at] = value
  }
  return {
    push(event) {
      events.push(event)
      if (event instanceof Promise)
        void event.then(
          value => settle(event, value),
          () => settle(event),
        )
    },
    take() {
      let n = events.findIndex(e => e instanceof Promise)
      if (n < 0) n = events.length
      return events.splice(0, n)
    },
    events,
    clear() {
      events.length = 0
    },
  }
}

/** Redacts the text and the URLs of the replay with the rules. */
interface Cleaner {
  clean(text: string, max: number): Promise<string>
  cleanUrl(href: string): Promise<string>
}

/** The JSON value of a text, or the text itself. */
function parseJson(text: string): { value: unknown; json: boolean } {
  try {
    return { value: JSON.parse(text), json: true }
  } catch {
    return { value: text, json: false }
  }
}

function createCleaner(rules: ObserveRules, win: PageWindow): Cleaner {
  return {
    /** Redacts a text with the rules: as JSON when it is JSON, so the key rules apply too. */
    async clean(text, max) {
      const { value, json } = parseJson(text)
      const out = (await redact({ v: value }, rules)).v
      return cutText(json ? JSON.stringify(out ?? null) : typeof out === 'string' ? out : '', max)
    },
    /** The URL with each query value redacted, as the rules say. */
    async cleanUrl(href) {
      const url = new URL(href, win.location?.origin ?? 'http://localhost')
      if (!url.search) return url.href
      const query = Object.fromEntries(url.searchParams)
      const out = await redact(query, rules)
      url.search = new URLSearchParams(
        Object.entries(out).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]),
      ).toString()
      return url.href
    },
  }
}

interface Redaction {
  capture: Capture
  cleaner: Cleaner
}

/** The allowed headers of a request or response, redacted. */
async function cleanHeaders({ capture, cleaner }: Redaction, headers: Record<string, string>) {
  return Object.fromEntries(
    await Promise.all(
      Object.entries(captureHeaders(capture, headers)).map(
        async ([k, v]) => [k, await cleaner.clean(v, CAPTURE_LIMITS.body)] as const,
      ),
    ),
  )
}

/** The longest wait for the body of a response, in ms. */
const BODY_WAIT = 5000

/** Adds the redacted bodies of a request to its event. */
async function cleanBodies(cleaner: Cleaner, r: RumRequest, event: RequestEvent) {
  const req = await bodyText(r.requestBody)
  // A stream can have no end: the events after this one wait for it.
  const late = new Promise<undefined>(resolve => setTimeout(resolve, BODY_WAIT))
  const res = await Promise.race([r.responseBody?.(), late]).catch(() => undefined)
  if (req !== undefined) event.requestBody = await cleaner.clean(req, CAPTURE_LIMITS.body)
  if (res !== undefined) event.responseBody = await cleaner.clean(res, CAPTURE_LIMITS.body)
}

/** The event of a request. Headers and bodies only for the URLs of the allow list. */
async function buildRequest(redaction: Redaction, r: RumRequest): Promise<BenchdogEvent> {
  const { capture, cleaner } = redaction
  const url = await cleaner.cleanUrl(r.url)
  const allowed = networkAllowed(capture.networkAllow, r.url)
  const event: RequestEvent = {
    kind: 'request',
    method: r.method,
    url,
    status: r.status,
    start: r.start,
    duration: r.duration,
    requestSize: r.requestSize,
    responseSize: r.responseSize,
    initiator: r.initiator,
    ...(r.traceId ? { traceId: r.traceId, spanId: r.spanId } : {}),
    detail: allowed ? 'recorded' : 'not-allowed',
  }
  if (!allowed) return event
  event.requestHeaders = await cleanHeaders(redaction, r.requestHeaders ?? {})
  event.responseHeaders = await cleanHeaders(redaction, r.responseHeaders ?? {})
  if (capture.bodies) await cleanBodies(cleaner, r, event)
  return event
}

/** A record of the rrweb console plugin. */
interface ConsoleEvent {
  type: number
  timestamp: number
  data: { plugin: string; payload: { level: string; payload: string[]; trace: string[] } }
}

/** The console records that came in, and the records that the limit dropped. */
interface ConsoleStats {
  count: number
  dropped: number
}

/** Redacts a console record, and keeps it in order. Counts and drops the records over the limit. */
function consoleHandler(buffer: EventBuffer, cleaner: Cleaner, stats: ConsoleStats) {
  return (event: ConsoleEvent) => {
    stats.count++
    if (stats.count > CAPTURE_LIMITS.consoleRecords) {
      stats.dropped++
      return
    }
    const { payload } = event.data
    buffer.push(
      Promise.all(
        payload.payload.map(arg => cleaner.clean(arg, CAPTURE_LIMITS.consoleArgument)),
      ).then(args => ({
        ...event,
        data: { ...event.data, payload: { ...payload, payload: args } },
      })),
    )
  }
}

/** The state of one running replay. */
interface ReplayRun {
  readonly rum: Rum
  readonly id: string
  readonly pageLoad: number
  readonly now: () => number
  readonly win: PageWindow
  seq: number
  stopRecord?: (() => void) | undefined
  timer?: ReturnType<typeof setInterval> | undefined
  detector?: SignalDetector | null
  readonly cleanups: (() => void)[]
  readonly buffer: EventBuffer
  readonly consoleStats: ConsoleStats
}

function createRun(rum: Rum, options: ReplayOptions, session: string): ReplayRun {
  return {
    rum,
    id: options.id ?? randomHex(16),
    pageLoad: session ? nextPageLoad(session) : 1,
    now: options.now ?? Date.now,
    win: globalThis as PageWindow,
    seq: 0,
    cleanups: [],
    buffer: createBuffer(),
    consoleStats: { count: 0, dropped: 0 },
  }
}

/** Writes a Benchdog event into the stream. */
function write(run: ReplayRun, payload: BenchdogEvent, time = run.now()) {
  run.buffer.push(customEvent(time, payload))
}

/** Sends one chunk of events, with its summary attributes. */
function sendChunk(run: ReplayRun, list: unknown[]) {
  const { rum, win, seq } = run
  const summary = replayChunkSummary(list as ReplayEvent[])
  rum.replayChunk(run.id, seq, list, {
    'benchdog.replay.page': run.pageLoad,
    ...(seq === 0
      ? {
          'benchdog.replay.url': rum.pageUrl(),
          'user_agent.original': win.navigator?.userAgent ?? '',
        }
      : {}),
    'benchdog.replay.errors': summary.errors,
    'benchdog.replay.failed_requests': summary.failedRequests,
    'benchdog.replay.rage_clicks': summary.rageClicks,
    'benchdog.replay.dead_clicks': summary.deadClicks,
    'benchdog.replay.console_errors': summary.consoleErrors,
    'benchdog.replay.active_ms': summary.activeMs,
    'benchdog.replay.bytes': new TextEncoder().encode(JSON.stringify(list)).length,
    'benchdog.replay.console_dropped': run.consoleStats.dropped,
  })
  run.seq++
}

/**
 * A user can take back replay consent. Then the events that are not sent go away, and one
 * last chunk says why the recording stopped.
 */
function stopForConsent(run: ReplayRun) {
  run.buffer.clear()
  const payload: BenchdogEvent = { kind: 'stop', reason: 'consent' }
  run.rum.replayStop(run.id, run.seq, customEvent(run.now(), payload))
  run.seq++
  stopRun(run)
}

/** Sends the events that are not sent yet. With `final`, it adds the last events first. */
function flushRun(run: ReplayRun, final = false) {
  if (run.rum.decision('replay') !== 'full') return stopForConsent(run)
  run.detector?.check(run.now())
  if (final) {
    const { dropped } = run.consoleStats
    if (dropped) write(run, { kind: 'console-dropped', count: dropped })
    write(run, { kind: 'stop', reason: 'stop' })
  }
  sendRest(run)
}

/** Sends the events that are ready, when the user still consents. */
function sendRest(run: ReplayRun) {
  const list = run.buffer.take()
  if (run.rum.decision('replay') === 'full' && list.length) sendChunk(run, list)
}

function stopRun(run: ReplayRun) {
  clearInterval(run.timer)
  for (const cleanup of run.cleanups.splice(0)) cleanup()
  run.stopRecord?.()
  run.stopRecord = undefined
  run.rum.setReplay(null)
}

/** Writes a signal of the RUM core into the stream. */
function handleSignal(run: ReplayRun, redaction: Redaction, signal: RumSignal) {
  const { cleaner } = redaction
  const time = run.now()
  const { buffer, detector } = run
  switch (signal.kind) {
    case 'request':
      buffer.push(
        buildRequest(redaction, signal).then(payload =>
          customEvent(signal.start + signal.duration, payload),
        ),
      )
      return
    case 'error':
      detector?.error(time)
      buffer.push(
        cleaner
          .clean(signal.message, CAPTURE_LIMITS.consoleArgument)
          .then(message => customEvent(time, { ...signal, message })),
      )
      return
    case 'navigation':
      detector?.change(time)
      buffer.push(cleaner.cleanUrl(signal.url).then(url => customEvent(time, { ...signal, url })))
      return
    default:
      write(run, signal, time)
  }
}

/** Clicks, changes and the tab, for the signals and the visibility events. */
function listenPage(run: ReplayRun) {
  const { detector, win, now } = run
  on(
    run,
    'click',
    (event: Event) => detector?.click(now(), event.target as Element | null),
    win,
    true,
  )
  on(run, 'scroll', () => detector?.change(now()), win, true)
  on(
    run,
    'visibilitychange',
    () => write(run, { kind: 'visibility', hidden: win.document?.visibilityState === 'hidden' }),
    win.document ?? null,
  )
  if (detector && typeof MutationObserver !== 'undefined' && win.document) {
    const mutations = new MutationObserver(() => detector.change(now()))
    mutations.observe(win.document, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    })
    run.cleanups.push(() => mutations.disconnect())
  }
}

const INITIATORS: Record<string, RequestInitiator> = {
  navigation: 'document',
  script: 'script',
  link: 'css',
  css: 'css',
  img: 'img',
  image: 'img',
}

/** The request event of a resource of Resource Timing. */
function resourceEvent(e: PerformanceResourceTiming, url: string) {
  const start = performance.timeOrigin + e.startTime
  // The document has the trace of its Server-Timing traceparent, or the reason (FR-8).
  const isDocument = e.initiatorType === 'navigation'
  const trace = isDocument ? serverTrace(e) : undefined
  return customEvent(Math.round(start + e.duration), {
    kind: 'request',
    method: 'GET',
    url,
    status: (e as { responseStatus?: number }).responseStatus || 200,
    start: Math.round(start),
    duration: Math.round(e.duration),
    requestSize: 0,
    responseSize: e.encodedBodySize ?? 0,
    initiator: INITIATORS[e.initiatorType] ?? 'other',
    detail: 'not-allowed',
    ...(trace ?? (isDocument ? { noTrace: 'the server sent no Server-Timing' } : {})),
  })
}

type ObserveResources = NonNullable<ReplayOptions['observeResources']>

/** The default `observeResources`: a `PerformanceObserver` of resources and navigation. */
const observeResourceTiming: ObserveResources = report => {
  try {
    const observer = new PerformanceObserver(list =>
      report(list.getEntries() as PerformanceResourceTiming[]),
    )
    observer.observe({ type: 'resource', buffered: true })
    observer.observe({ type: 'navigation', buffered: true })
    return () => observer.disconnect()
  } catch {
    return () => undefined
  }
}

/**
 * Writes the document (its navigation entry) and other resources (scripts, CSS, images) from
 * Resource Timing. The page requests of `fetch` and XHR come from the RUM core instead.
 */
function watchResources(run: ReplayRun, cleaner: Cleaner, observe: ObserveResources) {
  return observe(entries => {
    for (const e of entries) {
      if (e.initiatorType === 'fetch' || e.initiatorType === 'xmlhttprequest') continue
      if (run.rum.isCollector(e.name)) continue
      run.buffer.push(cleaner.cleanUrl(e.name).then(url => resourceEvent(e, url)))
    }
  })
}

/** The options of the rrweb console plugin for the console levels of the capture rules. */
const consolePluginOptions = (capture: Capture): ConsolePluginOptions => ({
  level: capture.console,
  // The replay counts the records itself, to send the count of the others.
  lengthThreshold: Number.MAX_SAFE_INTEGER,
  stringifyOptions: {
    stringLengthLimit: CAPTURE_LIMITS.consoleArgument,
    numOfKeysLimit: CAPTURE_LIMITS.consoleKeys,
    depthOfLimit: CAPTURE_LIMITS.consoleDepth,
  },
})

/** `true` when the replay is not in the sample: the sample of the session, or of the page load. */
function outOfSample(options: ReplayOptions, session: string): boolean {
  const rate = options.sampleRate ?? 0.1
  const byPage = (options.sampleBy ?? 'session') === 'page' || !session
  return byPage ? (options.random ?? Math.random)() >= rate : !replaySampled(session, rate)
}

/** Loads rrweb, and the console plugin when the capture rules record a console level. */
async function loadRecorder(options: ReplayOptions, capture: Capture) {
  const record: RecordFn =
    options.record ?? ((await import('@rrweb/record')).record as unknown as RecordFn)
  const consolePlugin =
    capture.console.length === 0
      ? undefined
      : (options.consolePlugin ??
        ((await import('@rrweb/rrweb-plugin-console-record')).getRecordConsolePlugin as (
          o: ConsolePluginOptions,
        ) => unknown))
  return { record, consolePlugin }
}

/** The client hints of the platform. The user agent freezes the OS version (macOS 10.15). */
async function platformHints() {
  return await (
    globalThis.navigator as {
      userAgentData?: { getHighEntropyValues?(h: string[]): Promise<{ platformVersion?: string }> }
    }
  )?.userAgentData
    ?.getHighEntropyValues?.(['platformVersion'])
    .catch(() => undefined)
}

/** The detector of the signals, or `null` with `signals: false`. It writes each signal. */
function createDetector(run: ReplayRun, options: ReplayOptions) {
  if (options.signals === false) return null
  return new SignalDetector(s =>
    write(
      run,
      { kind: 'signal', signal: s.signal, selector: s.selector, count: s.count, time: s.time },
      s.time,
    ),
  )
}

/** The first event of the stream: the page, the browser and the session. */
function metaEvent(run: ReplayRun, session: string, platformVersion: string | undefined) {
  const { win, rum } = run
  return {
    kind: 'meta',
    sessionId: session,
    pageLoad: run.pageLoad,
    userAgent: win.navigator?.userAgent ?? '',
    ...(rum.release ? { release: rum.release } : {}),
    ...(win.innerWidth ? { viewport: { width: win.innerWidth, height: win.innerHeight } } : {}),
    ...(platformVersion ? { platformVersion } : {}),
  } satisfies BenchdogEvent
}

/** The options of rrweb: the events go into the buffer, and the console plugin runs. */
function recordOptions(
  run: ReplayRun,
  options: ReplayOptions,
  { capture, cleaner }: Redaction,
  consolePlugin: ((o: ConsolePluginOptions) => unknown) | undefined,
): RecordOptions {
  const onConsole = consoleHandler(run.buffer, cleaner, run.consoleStats)
  return {
    emit: event => {
      const e = event as { type: number; data?: { plugin?: string } }
      if (e.type === 6 && e.data?.plugin === CONSOLE_PLUGIN) onConsole(event as ConsoleEvent)
      else run.buffer.push(event)
    },
    ...maskOptions(options.unmask ?? []),
    ...(consolePlugin ? { plugins: [consolePlugin(consolePluginOptions(capture))] } : {}),
  }
}

/** Connects the replay to the RUM core, the page, Resource Timing, the timer and the page hide. */
function connect(run: ReplayRun, options: ReplayOptions, redaction: Redaction) {
  const { capture, cleaner } = redaction
  const { rum } = run
  run.cleanups.push(
    rum.listen(
      signal => handleSignal(run, redaction, signal),
      url =>
        networkAllowed(capture.networkAllow, url) && (capture.bodies || capture.headers.length > 0),
    ),
  )
  listenPage(run)
  run.cleanups.push(watchResources(run, cleaner, options.observeResources ?? observeResourceTiming))
  run.timer = setInterval(() => flushRun(run), options.chunkMs ?? 5000)
  on(run, 'pagehide', () => {
    flushRun(run)
    rum.flush()
  })
}

/**
 * Starts a session replay of the page with rrweb, when the user consents to replay and the
 * session (or the page load) is in the sample. Else it gives `null` and loads nothing. The chunks
 * go out through the RUM core, and the spans and errors of the page carry the replay id.
 *
 * The replay also writes Benchdog events into the stream (OBSERVE.md section 8.2): the console
 * (with the rrweb console plugin), the requests, the navigations, the state changes, the flag
 * checks, the errors, the frustration signals and the visibility of the tab.
 */
export async function startReplay(rum: Rum, options: ReplayOptions = {}): Promise<Replay | null> {
  if (rum.decision('replay') !== 'full') return null
  const session = rum.session()
  if (outOfSample(options, session)) return null
  const capture = captureRules(options.capture)
  const { record, consolePlugin } = await loadRecorder(options, capture)
  const hints = await platformHints()
  const run = createRun(rum, options, session)
  const redaction = { capture, cleaner: createCleaner(options.rules ?? rum.rules, run.win) }
  run.detector = createDetector(run, options)

  rum.setReplay(run.id)
  run.stopRecord = record(recordOptions(run, options, redaction, consolePlugin))
  write(run, metaEvent(run, session, hints?.platformVersion))
  connect(run, options, redaction)
  return {
    id: run.id,
    pageLoad: run.pageLoad,
    flush: () => flushRun(run),
    stop() {
      flushRun(run, true)
      stopRun(run)
      // The events that still wait for the redaction, with the stop event, go out after it.
      void Promise.allSettled(run.buffer.events).then(() => sendRest(run))
    },
  }
}
