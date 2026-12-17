import { bucket } from './bucket.js'

// ---- Capture rules (OBSERVE.md section 5.3) ----

/** A console level that the replay can record. */
export type ConsoleLevel = 'debug' | 'log' | 'info' | 'warn' | 'error'

/** The console levels, in order. */
export const CONSOLE_LEVELS: readonly ConsoleLevel[] = ['debug', 'log', 'info', 'warn', 'error']

/** The capture part of the Observe rules (OBSERVE.md section 5.3). Each field is optional. */
export interface CaptureRules {
  /** The console levels to record. Default: `log`, `info`, `warn` and `error`. */
  console?: ConsoleLevel[]
  /** The URL patterns whose requests get headers and bodies. Default: none. */
  networkAllow?: string[]
  /** The header names to record for an allowed URL. Default: none. */
  headers?: string[]
  /** Record the bodies of an allowed URL. Default: `false`. */
  bodies?: boolean
}

/** The capture rules with each default filled in. */
export type ResolvedCaptureRules = Required<CaptureRules>

/** The headers that the SDK never records, in ASCII lowercase (OBSERVE.md section 5.3). */
export const DENIED_HEADERS: readonly string[] = [
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'x-csrf-token',
  'x-xsrf-token',
  'forwarded',
  'x-forwarded-for',
  'x-real-ip',
]

/** The limits of the capture (OBSERVE.md section 5.3). */
export const CAPTURE_LIMITS = {
  /** The characters (code points) of one console argument. */
  consoleArgument: 5000,
  /** The depth of an object in a console argument. */
  consoleDepth: 4,
  /** The keys of one object in a console argument. */
  consoleKeys: 50,
  /** The console records of one page load. */
  consoleRecords: 1000,
  /** The characters (code points) of one request or response body. */
  body: 150_000,
} as const

/** The text that {@link cutText} adds after a cut. */
export const CUT_MARK = '… (cut)'

const asciiLower = (text: string): string => text.replace(/[A-Z]/g, c => c.toLowerCase())

/** The capture rules with the defaults, the headers in lowercase and no denied header. */
export function captureRules(capture: CaptureRules | undefined): ResolvedCaptureRules {
  const headers: string[] = []
  for (const name of (capture?.headers ?? []).map(asciiLower)) {
    if (!DENIED_HEADERS.includes(name) && !headers.includes(name)) headers.push(name)
  }
  return {
    console: CONSOLE_LEVELS.filter(l =>
      (capture?.console ?? ['log', 'info', 'warn', 'error']).includes(l),
    ),
    networkAllow: [...(capture?.networkAllow ?? [])],
    headers,
    bodies: capture?.bodies ?? false,
  }
}

const PATTERN = /^(https?):\/\/([A-Za-z0-9.-]+(?::[0-9]{1,5})?)(\/[^?#\s]*)?$/

/** The scheme and host in lowercase, and the path segments of a URL with no query or fragment. */
function urlParts(url: string): { origin: string; segments: string[] } | null {
  const m = PATTERN.exec(url.replace(/[?#].*$/s, ''))
  if (!m) return null
  const segments = (m[3] ?? '').split('/').slice(1)
  if (segments.at(-1) === '') segments.pop()
  return { origin: `${asciiLower(m[1]!)}://${asciiLower(m[2]!)}`, segments }
}

/**
 * `true` when a URL pattern is in the subset of OBSERVE.md section 5.3: `http` or `https`, a
 * host with no wildcard, and a path where a `*` is a whole segment. No query, no fragment.
 */
export function urlPatternValid(pattern: string): boolean {
  if (/[?#\s]/.test(pattern)) return false
  const parts = urlParts(pattern)
  if (!parts) return false
  return parts.segments.every(s => s === '*' || (s !== '' && !s.includes('*')))
}

/** `true` when the URL matches a valid pattern of the network allow list (section 5.3). */
export function networkAllowed(patterns: readonly string[], url: string): boolean {
  const target = urlParts(url)
  if (!target) return false
  return patterns.some(pattern => {
    if (!urlPatternValid(pattern)) return false
    const p = urlParts(pattern)!
    if (p.origin !== target.origin || p.segments.length > target.segments.length) return false
    return p.segments.every((s, i) => s === '*' || s === target.segments[i])
  })
}

/**
 * The headers to record for an allowed URL: the names in `capture.headers` that are not denied,
 * in lowercase and sorted. A name that is denied never passes, even when the list has it.
 */
export function captureHeaders(
  capture: CaptureRules | undefined,
  headers: Record<string, string>,
): Record<string, string> {
  const allowed = captureRules(capture).headers
  const out: Record<string, string> = {}
  for (const name of Object.keys(headers).sort()) {
    const lower = asciiLower(name)
    if (allowed.includes(lower)) out[lower] = headers[name]!
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
}

/** Cuts a text after `max` code points, and adds {@link CUT_MARK}. A shorter text stays. */
export function cutText(text: string, max: number): string {
  const points = Array.from(text)
  return points.length <= max ? text : points.slice(0, max).join('') + CUT_MARK
}

/**
 * The errors of the capture rules, for the API and the dashboard form. An empty list when they
 * are valid. The JSON Schema checks the types; this checks the rules that it cannot.
 */
export function captureErrors(capture: CaptureRules | undefined): string[] {
  return [
    ...(capture?.headers ?? [])
      .filter(name => DENIED_HEADERS.includes(asciiLower(name)))
      .map(name => `${name} is never recorded`),
    ...(capture?.networkAllow ?? [])
      .filter(pattern => !urlPatternValid(pattern))
      .map(
        pattern =>
          `${pattern} is not a URL pattern. Use an http or https URL with no query, and * only as a whole path segment.`,
      ),
    ...(capture?.console ?? [])
      .filter(level => !CONSOLE_LEVELS.includes(level))
      .map(level => `${level} is not a console level`),
  ]
}

/**
 * The replay sample decision of a session (OBSERVE.md section 5.3): `bucket(sessionId)` against
 * the rate. Each page load and each tab of the session gets the same decision.
 */
export function replaySampled(sessionId: string, rate: number): boolean {
  return bucket(sessionId) < Math.round(rate * 100_000)
}

/** `true` when a request failed: status 0 (no answer) or 400 and more. */
export const failedStatus = (status: number): boolean => status === 0 || status >= 400

// ---- Benchdog replay events (OBSERVE.md section 8.2) ----

/** The tag of a Benchdog event: an rrweb custom event (type 5) with this tag. */
export const BENCHDOG_EVENT_TAG = 'benchdog'

/** The rrweb plugin name of a console record. */
export const CONSOLE_PLUGIN = 'rrweb/console@1'

/** The initiator of a request event. */
export type RequestInitiator = 'fetch' | 'xhr' | 'document' | 'script' | 'css' | 'img' | 'other'

/** The payload of a Benchdog event (OBSERVE.md section 8.2). */
export type BenchdogEvent =
  | {
      kind: 'meta'
      sessionId: string
      pageLoad: number
      userAgent: string
      release?: string
      viewport?: { width: number; height: number }
      /** The OS version of the client hints (`15.1.0`): the user agent freezes it. */
      platformVersion?: string
    }
  | {
      kind: 'request'
      method: string
      url: string
      status: number
      /** The start, in ms since the Unix epoch (the page clock). */
      start: number
      duration: number
      requestSize: number
      responseSize: number
      initiator: RequestInitiator
      /** A `document` has the trace id and the span id of its Server-Timing `traceparent`. */
      traceId?: string
      spanId?: string
      /** Why a `document` has no trace, for the Network tab: `No trace: <noTrace>`. */
      noTrace?: string
      /** `recorded` when the URL is on the allow list, else `not-allowed`. */
      detail: 'recorded' | 'not-allowed'
      requestHeaders?: Record<string, string>
      responseHeaders?: Record<string, string>
      requestBody?: string
      responseBody?: string
    }
  | { kind: 'navigation'; url: string; route?: string }
  | {
      kind: 'interaction'
      action: 'click' | 'submit'
      selector: string
      traceId: string
      spanId: string
    }
  | { kind: 'state'; machine: string; from: string; to: string; event?: string }
  | { kind: 'flag'; key: string; value: unknown; variation?: string; experiment?: string }
  | { kind: 'error'; type: string; message: string; traceId?: string; spanId?: string }
  | {
      kind: 'signal'
      signal: 'rage' | 'dead' | 'error'
      selector: string
      count: number
      /** The time of the first click, in ms since the epoch. */
      time?: number
    }
  | { kind: 'visibility'; hidden: boolean }
  | { kind: 'console-dropped'; count: number }
  | { kind: 'stop'; reason: 'consent' | 'stop' }

/** The kind of a Benchdog event. */
export type BenchdogEventKind = BenchdogEvent['kind']

/** An rrweb event, as far as the replay rules read it. */
export interface ReplayEvent {
  type: number
  timestamp: number
  data?: unknown
}

/** The Benchdog event in an rrweb event, or `null` when it is another event. */
export function benchdogEvent(event: ReplayEvent): BenchdogEvent | null {
  if (event.type !== 5) return null
  const data = event.data as { tag?: unknown; payload?: unknown } | undefined
  if (data?.tag !== BENCHDOG_EVENT_TAG || !data.payload || typeof data.payload !== 'object') {
    return null
  }
  return data.payload as BenchdogEvent
}

/** The level of a console record (an rrweb plugin event), or `null` for another event. */
export function consoleLevel(event: ReplayEvent): string | null {
  if (event.type !== 6) return null
  const data = event.data as { plugin?: unknown; payload?: { level?: unknown } } | undefined
  if (data?.plugin !== CONSOLE_PLUGIN || typeof data.payload?.level !== 'string') return null
  return data.payload.level
}

/** The rrweb incremental sources of user input: move, click, scroll, input, touch, drag. */
const INPUT_SOURCES = [1, 2, 3, 5, 6, 12]

/** No user input for longer than this is inactivity (the player skips it). */
export const INACTIVITY_MS = 10_000

/** `true` when an rrweb event is user input (an incremental snapshot of an input source). */
export function isUserInput(event: ReplayEvent): boolean {
  const source = (event.data as { source?: unknown } | undefined)?.source
  return event.type === 3 && typeof source === 'number' && INPUT_SOURCES.includes(source)
}

/** The counts of a replay chunk (OBSERVE.md section 8.2). */
export interface ReplayChunkSummary {
  errors: number
  failedRequests: number
  rageClicks: number
  deadClicks: number
  consoleErrors: number
  activeMs: number
}

/** Adds one Benchdog event (a request, a signal or an error) to the counts. */
function tallyBenchdog(summary: ReplayChunkSummary, b: ReturnType<typeof benchdogEvent>): void {
  if (b?.kind === 'error') summary.errors++
  if (b?.kind === 'request' && failedStatus(b.status)) summary.failedRequests++
  if (b?.kind === 'signal' && b.signal === 'rage') summary.rageClicks++
  if (b?.kind === 'signal' && b.signal === 'dead') summary.deadClicks++
}

/** Adds one event to the counts of the Benchdog events and of the console errors. */
function tally(summary: ReplayChunkSummary, event: ReplayEvent): void {
  tallyBenchdog(summary, benchdogEvent(event))
  if (consoleLevel(event) === 'error') summary.consoleErrors++
}

/** The time between two inputs that counts as active, or 0 after a long pause or at the start. */
function activeGap(last: number | null, time: number): number {
  return last !== null && time - last <= INACTIVITY_MS ? time - last : 0
}

/** The counts of the events of one chunk, for the summary attributes of the chunk. */
export function replayChunkSummary(events: readonly ReplayEvent[]): ReplayChunkSummary {
  const summary: ReplayChunkSummary = {
    errors: 0,
    failedRequests: 0,
    rageClicks: 0,
    deadClicks: 0,
    consoleErrors: 0,
    activeMs: 0,
  }
  let last: number | null = null
  for (const event of [...events].sort((a, b) => a.timestamp - b.timestamp)) {
    tally(summary, event)
    if (!isUserInput(event)) continue
    summary.activeMs += activeGap(last, event.timestamp)
    last = event.timestamp
  }
  return summary
}

// ---- Frustration signals (OBSERVE.md section 8.3) ----

/** The numbers of the frustration signals. */
export const SIGNAL_LIMITS = {
  /** The clicks on one element for a rage click. */
  rageClicks: 5,
  /** The window of a rage click, in ms. */
  rageMs: 2000,
  /** A click on a control with no change in this time is a dead click. */
  deadMs: 7000,
  /** A click with an error in this time is an error click. */
  errorMs: 1000,
} as const

/** One input of {@link frustrationSignals}, in time order. */
export type SignalInput =
  | {
      kind: 'click'
      time: number
      selector: string
      /** The element is a control (a link, a button, a submit or `role=button`). */
      control: boolean
      /** The element or a parent has `data-benchdog-ignore-clicks`. */
      ignored: boolean
    }
  /** A DOM mutation, a scroll or a navigation. */
  | { kind: 'change'; time: number }
  | { kind: 'error'; time: number }

/** A frustration signal. `time` is the time of the first click. */
export interface FrustrationSignal {
  signal: 'rage' | 'dead' | 'error'
  selector: string
  time: number
  count: number
}

type ClickInput = Extract<SignalInput, { kind: 'click' }>

/** A run of clicks on one element, each within 2 s of the first click of the run. */
function rageSignals(clicks: readonly ClickInput[]): {
  signals: FrustrationSignal[]
  inRage: Set<number>
} {
  const signals: FrustrationSignal[] = []
  const inRage = new Set<number>()
  let i = 0
  while (i < clicks.length) {
    const first = clicks[i]!
    let j = i + 1
    while (
      j < clicks.length &&
      clicks[j]!.selector === first.selector &&
      clicks[j]!.time - first.time <= SIGNAL_LIMITS.rageMs
    ) {
      j++
    }
    if (j - i >= SIGNAL_LIMITS.rageClicks) {
      signals.push({ signal: 'rage', selector: first.selector, time: first.time, count: j - i })
      for (let k = i; k < j; k++) inRage.add(k)
      i = j
    } else {
      i++
    }
  }
  return { signals, inRage }
}

/** Is a click on a control with no change for 7 s, and the record long enough? */
function isDeadClick(click: ClickInput, changes: number[], end: number): boolean {
  return (
    click.control &&
    end - click.time >= SIGNAL_LIMITS.deadMs &&
    !changes.some(t => t >= click.time && t - click.time <= SIGNAL_LIMITS.deadMs)
  )
}

/**
 * The frustration signals of a list of clicks, changes and errors (OBSERVE.md section 8.3).
 * `end` is the time of the end of the record: a dead click needs 7 s after it. The result is
 * sorted by time, then by signal name.
 */
export function frustrationSignals(
  inputs: readonly SignalInput[],
  end: number,
): FrustrationSignal[] {
  const clicks = inputs.filter((i): i is ClickInput => i.kind === 'click' && !i.ignored)
  const changes = inputs.filter(i => i.kind === 'change').map(i => i.time)
  const errors = inputs.filter(i => i.kind === 'error').map(i => i.time)

  const { signals: out, inRage } = rageSignals(clicks)
  for (const [n, click] of clicks.entries()) {
    if (!inRage.has(n) && isDeadClick(click, changes, end)) {
      out.push({ signal: 'dead', selector: click.selector, time: click.time, count: 1 })
    }
    if (errors.some(t => t >= click.time && t - click.time <= SIGNAL_LIMITS.errorMs)) {
      out.push({ signal: 'error', selector: click.selector, time: click.time, count: 1 })
    }
  }
  return out.sort(
    (a, b) => a.time - b.time || (a.signal < b.signal ? -1 : a.signal > b.signal ? 1 : 0),
  )
}
