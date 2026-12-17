import {
  browserAttributes,
  createTracker,
  fingerprint,
  inApp,
  otlpAttributes,
  redact,
} from '@benchdog-ts/core'
import type { EventRecord, EventsFile, IssueFrame, ObserveRules, Tracker } from '@benchdog-ts/core'
import type { Consent } from '@benchdog-ts/client'

import { elementName } from './element.js'

export { elementName } from './element.js'

/** Options for {@link createRum}. */
export interface RumOptions {
  /** The OTLP/HTTP base URL of the Collector, for example `https://otel.shop.example`. */
  endpoint: string
  /** `service.name` of the records. */
  service: string
  /** `deployment.environment.name`: the Benchdog environment. */
  environment: string
  /** `service.version`: the release, for source maps and regressions. */
  release?: string
  /** The consent service. Without it, each record goes out in full. */
  consent?: Consent
  /** Origins (or patterns) that get `traceparent`, besides the page origin. */
  propagate?: (string | RegExp)[]
  /** The Observe rules: the core redacts error messages and event properties. */
  rules?: ObserveRules
  /** The events file: `track()` checks each event. */
  schema?: EventsFile
  /** Send a batch this often. `0` sends only on `flush()` and when the page hides. Default 5000. */
  flushIntervalMs?: number
  /** Sends one OTLP JSON body. Default: `sendBeacon` when the page hides, else `fetch`. */
  transport?: (path: '/v1/traces' | '/v1/logs', body: string) => void
  /** Random hex of `bytes` bytes. Default: `crypto.getRandomValues`. */
  random?: (bytes: number) => string
  /** Observes performance entries. Default: `PerformanceObserver` (buffered). */
  observe?: (type: string, report: (entries: Record<string, number>[]) => void) => void
  /**
   * Put the code origin of the handler (`code.*`) on each interaction span. Default `true`.
   * `false` turns it off (FR-12).
   */
  codeOrigin?: boolean
}

/** A request that ended, for the replay (OBSERVE.md section 8.2). */
export interface RumRequest {
  kind: 'request'
  method: string
  url: string
  /** 0 when the request had no answer. */
  status: number
  /** The start, in ms since the epoch. */
  start: number
  duration: number
  requestSize: number
  responseSize: number
  initiator: 'fetch' | 'xhr'
  traceId: string
  spanId: string
  /** The headers and the bodies: only when the `detail` test of the listener said yes. */
  requestHeaders?: Record<string, string>
  responseHeaders?: Record<string, string>
  requestBody?: unknown
  responseBody?: () => Promise<string>
}

/** What the RUM core tells a listener (the replay) while the page runs. */
export type RumSignal =
  | RumRequest
  | {
      kind: 'interaction'
      action: 'click' | 'submit'
      selector: string
      traceId: string
      spanId: string
    }
  | { kind: 'navigation'; url: string; route?: string }
  | { kind: 'state'; machine: string; from: string; to: string }
  | { kind: 'flag'; key: string; value: string | null; variation?: string }
  | { kind: 'error'; type: string; message: string; traceId?: string; spanId?: string }

/** The RUM core of a page. */
export interface Rum {
  /** Checks, redacts and sends one typed event (with consent). */
  track(
    name: string,
    properties?: Record<string, unknown>,
  ): Promise<'sent' | 'rejected' | 'dropped'>
  /** Sends an error that the app caught. */
  error(error: unknown): void
  /** Adds a breadcrumb. The next errors carry the last 30. */
  breadcrumb(message: string): void
  /** The tracker of `track()`, for `createExposureLogger`. */
  readonly tracker: Tracker
  /** Sends the records now. */
  flush(): void
  /**
   * Starts a route span (a child of the interaction, if there is one), and sends a page view.
   * The router calls it when a transition starts. Call the result when the transition ends.
   */
  route(to: string, from?: string): () => void
  /** Adds the variation of a flag check to the active span: `feature_flag.<key>`. */
  flagChecked(key: string, variation: string | null): void
  /** Adds a breadcrumb for each state change of a Switchyard machine (an interpreter). */
  watchMachine(
    name: string,
    machine: {
      configuration: string[]
      subscribe(listener: (m: { configuration: string[] }) => void): () => void
    },
  ): () => void
  /** What consent lets through for one kind of record (`full`, `anonymous` or `drop`). */
  decision(kind: string): 'full' | 'anonymous' | 'drop'
  /**
   * Sets the session replay of the page (`@benchdog-ts/rum/replay` calls it). The new spans and
   * errors then carry `benchdog.replay.id`, and the Collector keeps their traces.
   */
  setReplay(id: string | null): void
  /** Sends one chunk of rrweb events of a replay (with replay consent), with its attributes. */
  replayChunk(
    id: string,
    seq: number,
    events: unknown[],
    attributes?: Record<string, string | number>,
  ): void
  /**
   * Sends the last chunk of a replay after the user took back replay consent: only the stop
   * event, with the replay id and no person ids.
   */
  replayStop(id: string, seq: number, event: unknown): void
  /**
   * Calls the listener for each request, interaction, navigation, state change, flag check and
   * error. `detail(url)` says if a request needs its headers and bodies. Gives the remove function.
   */
  listen(listener: (signal: RumSignal) => void, detail?: (url: string) => boolean): () => void
  /** The `session.id` of the consent service, or `''`. */
  session(): string
  /** The URL of the page now. */
  pageUrl(): string
  /** `true` for a URL of the Collector endpoint: the core does not record its own requests. */
  isCollector(url: string): boolean
  /** The release (`service.version`), or `undefined`. */
  readonly release: string | undefined
  /** The Observe rules of the core. */
  readonly rules: ObserveRules
  /** Waits for the error reports that are not done (the fingerprint is async). For tests. */
  settled(): Promise<void>
  /** Removes the instrumentation. */
  stop(): void
}

interface Span {
  traceId: string
  spanId: string
  parentSpanId?: string
  name: string
  kind: number
  start: number
  end?: number
  attributes: Record<string, unknown>
  error?: boolean
  children: number
  /** `true` when the code origin of the span was looked for. */
  coded?: boolean
}

/** The trace id and the span id of a span: a parent. */
export interface TraceRef {
  traceId: string
  spanId: string
}

type Log = Record<string, unknown>

const KIND_INTERNAL = 1
const KIND_CLIENT = 3
const ns = (ms: number) => `${BigInt(Math.round(ms * 1000)) * 1000n}`

const defaultRandom = (bytes: number) =>
  Array.from(globalThis.crypto.getRandomValues(new Uint8Array(bytes)), b =>
    b.toString(16).padStart(2, '0'),
  ).join('')

/** The frames of a V8 or Firefox stack, innermost first. */
export function parseStack(stack: string, origin: string): IssueFrame[] {
  const frames: IssueFrame[] = []
  for (const line of stack.split('\n')) {
    const m =
      /^\s*at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/.exec(line) ??
      /^(.*?)@(.+?):(\d+):(\d+)$/.exec(line)
    if (!m) continue
    const file = m[2]!
    frames.push({
      // A computed key: a bare `function` key confuses the complexity tool.
      ...(m[1] ? { ['function']: m[1] } : {}),
      file,
      line: Number(m[3]),
      column: Number(m[4]),
      inApp:
        !file.includes('/node_modules/') && (file.startsWith(origin) || !/^[a-z]+:\/\//.test(file)),
    })
  }
  return frames
}

/**
 * The server span of the document: the `traceparent` entry of the `serverTiming` of its
 * navigation entry (FR-8), or `undefined`. A cross-origin document with no
 * `Timing-Allow-Origin` has an empty `serverTiming`.
 */
export function serverTrace(entry: {
  serverTiming?: readonly { name: string; description: string }[]
}): TraceRef | undefined {
  for (const t of entry.serverTiming ?? []) {
    const m =
      t.name === 'traceparent' &&
      /^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/.exec(t.description)
    // An id of only zeros is not valid (W3C Trace Context).
    if (m && /[^0]/.test(m[1]!) && /[^0]/.test(m[2]!)) return { traceId: m[1]!, spanId: m[2]! }
  }
  return undefined
}

interface Listener {
  listener: (signal: RumSignal) => void
  detail?: ((url: string) => boolean) | undefined
}

type Observe = NonNullable<RumOptions['observe']>

type XhrCall = { method: string; href: string; headers: Record<string, string> }

interface Core {
  readonly options: RumOptions
  readonly win: typeof globalThis & Window
  readonly random: (bytes: number) => string
  readonly endpoint: string
  readonly origin: string
  readonly originalFetch: typeof fetch | undefined
  /** The file of the RUM core: its frames are not a code origin. */
  readonly own: string | undefined
  readonly resource: { attributes: ReturnType<typeof otlpAttributes> }
  hiding?: boolean
  readonly pending: Set<Promise<void>>
  readonly spans: Span[]
  readonly logs: Log[]
  readonly crumbs: string[]
  readonly cleanups: (() => void)[]
  interaction?: Span | undefined
  routeSpan?: Span | undefined
  interactionTimer?: ReturnType<typeof setTimeout> | undefined
  replayId?: string | null
  readonly listeners: Set<Listener>
}

function createCore(options: RumOptions): Core {
  const win = globalThis as typeof globalThis & Window
  const origin = win.location?.origin ?? ''
  return {
    options,
    win,
    random: options.random ?? defaultRandom,
    endpoint: options.endpoint.endsWith('/') ? options.endpoint.slice(0, -1) : options.endpoint,
    origin,
    originalFetch: win.fetch?.bind(win),
    // shortcut: an app bundled in one file with the RUM core gets no code origin, upgrade with a
    // column range of the core when an app needs it.
    own: parseStack(new Error().stack ?? '', origin)[0]?.file,
    resource: {
      attributes: otlpAttributes({
        'service.name': options.service,
        'deployment.environment.name': options.environment,
        ...(options.release ? { 'service.version': options.release } : {}),
        'telemetry.sdk.name': 'benchdog-rum',
      }),
    },
    pending: new Set(),
    spans: [],
    logs: [],
    crumbs: [],
    cleanups: [],
    listeners: new Set(),
  }
}

/** Adds a listener to a target, and the removal to the cleanups. */
function on(
  c: Core,
  type: string,
  handler: (event: never) => void,
  { capture, target = c.win }: { capture?: boolean; target?: EventTarget | undefined } = {},
) {
  target?.addEventListener?.(type, handler as EventListener, capture)
  c.cleanups.push(() => target?.removeEventListener?.(type, handler as EventListener, capture))
}

function send(c: Core, path: '/v1/traces' | '/v1/logs', body: string) {
  if (c.options.transport) {
    c.options.transport(path, body)
  } else if (c.hiding && c.win.navigator?.sendBeacon) {
    c.win.navigator.sendBeacon(
      `${c.endpoint}${path}`,
      new Blob([body], { type: 'application/json' }),
    )
  } else {
    void c
      .originalFetch?.(`${c.endpoint}${path}`, {
        method: 'POST',
        keepalive: true,
        headers: { 'content-type': 'application/json' },
        body,
      })
      .catch(() => undefined)
  }
}

function tell(c: Core, signal: RumSignal) {
  for (const l of c.listeners) l.listener(signal)
}

/** `true` when a listener wants the headers and the bodies of the request. */
function detailFor(c: Core, href: string) {
  return [...c.listeners].some(l => l.detail?.(href))
}

/** What consent lets through for a kind, and the ids for a `full` record. */
function gate(c: Core, kind: string): Record<string, string> | null {
  const decision = c.options.consent?.decision(kind) ?? 'full'
  if (decision === 'drop') return null
  if (decision === 'anonymous') return {}
  const id = c.options.consent?.identity()
  return {
    ...(id?.actor ? { 'user.id': id.actor } : {}),
    ...(id?.anonymousId ? { 'benchdog.anonymous_id': id.anonymousId } : {}),
    ...(id?.session ? { 'session.id': id.session } : {}),
  }
}

function log(c: Core, kind: string, attributes: Record<string, unknown>, extra?: Log) {
  const ids = gate(c, kind)
  if (!ids) return
  c.logs.push({
    timeUnixNano: ns(Date.now()),
    ...extra,
    attributes: otlpAttributes({ 'benchdog.kind': kind, ...attributes, ...ids }),
  })
}

function breadcrumb(c: Core, message: string) {
  c.crumbs.push(message)
  if (c.crumbs.length > 30) c.crumbs.shift()
}

/** The span that new spans are children of: the route span, else the interaction. */
function active(c: Core) {
  return c.routeSpan ?? c.interaction
}

/** The code origin of an interaction (FR-12), from the stack of the handler. */
function markCodeOrigin(c: Core, parent: object | null | undefined) {
  const { interaction } = c
  if (!interaction || parent !== interaction || interaction.coded) return
  if (c.options.codeOrigin === false) return
  interaction.coded = true
  const frame = parseStack(new Error().stack ?? '', c.origin).find(
    f => f.file !== c.own && inApp(f.file!),
  )
  if (!frame) return
  Object.assign(interaction.attributes, {
    ...(frame.function ? { 'code.function.name': frame.function } : {}),
    'code.file.path': frame.file,
    'code.line.number': frame.line,
    'code.column.number': frame.column,
  })
}

interface SpanInit {
  name: string
  kind: number
  attributes?: Record<string, unknown>
}

function startSpan(
  c: Core,
  { name, kind, attributes }: SpanInit,
  parent: (TraceRef & { children: number }) | null | undefined = active(c),
): Span {
  // The handler is on the stack when it starts the first child span: one capture for each
  // interaction.
  markCodeOrigin(c, parent)
  const span: Span = {
    traceId: parent?.traceId ?? c.random(16),
    spanId: c.random(8),
    ...(parent ? { parentSpanId: parent.spanId } : {}),
    name,
    kind,
    start: Date.now(),
    attributes: {
      ...attributes,
      ...(c.replayId ? { 'benchdog.replay': true, 'benchdog.replay.id': c.replayId } : {}),
    },
    children: 0,
  }
  if (parent) parent.children++
  return span
}

function endSpan(c: Core, span: Span) {
  span.end = Date.now()
  if (gate(c, 'span')) c.spans.push(span)
  for (const open of [c.routeSpan, c.interaction]) {
    if (open && span.parentSpanId === open.spanId) open.children--
  }
}

function endInteraction(c: Core) {
  if (c.interaction) endSpan(c, c.interaction)
  c.interaction = undefined
  clearTimeout(c.interactionTimer)
}

function onInteraction(c: Core, event: Event) {
  const { interaction } = c
  // A click on a submit button also submits its form: that is the same action.
  if (event.type === 'submit' && interaction && Date.now() - interaction.start < 1000) return
  endInteraction(c)
  const selector = elementName(event.target as Element | null)
  const name = `${event.type} ${selector}`
  breadcrumb(c, name)
  const started = startSpan(c, { name, kind: KIND_INTERNAL })
  c.interaction = started
  tell(c, {
    kind: 'interaction',
    action: event.type as 'click' | 'submit',
    selector,
    traceId: started.traceId,
    spanId: started.spanId,
  })
  // The interaction ends one second later, after its last child, or at the next one.
  const check = () => {
    if (c.interaction && c.interaction.children > 0) {
      c.interactionTimer = setTimeout(check, 250)
    } else endInteraction(c)
  }
  c.interactionTimer = setTimeout(check, 1000)
}

/** `true` when the URL gets `traceparent`: the page origin and the allow list. */
function allowed(c: Core, url: URL) {
  return (
    url.origin === c.origin ||
    (c.options.propagate ?? []).some(p =>
      typeof p === 'string' ? p === url.origin : p.test(url.href),
    )
  )
}

function spanFor(c: Core, method: string, href: string) {
  const url = new URL(href, c.origin || 'http://localhost')
  const same = url.origin === c.origin
  return {
    url,
    span: startSpan(c, {
      name: `${method} ${same ? url.pathname : url.host}`,
      kind: KIND_CLIENT,
      attributes: {
        'http.request.method': method,
        'url.full': `${url.origin}${url.pathname}`,
        ...(same ? {} : { 'server.address': url.host }),
      },
    }),
  }
}

function finish(c: Core, span: Span, status: number, request: FinishedRequest) {
  if (status) span.attributes['http.response.status_code'] = status
  span.error = !status || status >= 500
  breadcrumb(c, `${span.name} ${status || 'failed'}`)
  endSpan(c, span)
  tell(c, {
    kind: 'request',
    ...request,
    status,
    start: span.start,
    duration: span.end! - span.start,
    traceId: span.traceId,
    spanId: span.spanId,
  })
}

function report(c: Core, error: unknown) {
  const e = error instanceof Error ? error : new Error(String(error))
  const frames = parseStack(e.stack ?? '', c.origin)
  const current = active(c)
  const trace = current ? { traceId: current.traceId, spanId: current.spanId } : {}
  tell(c, { kind: 'error', type: e.name, message: e.message, ...trace })
  const done: Promise<void> = Promise.all([
    redact({ message: e.message, stack: e.stack ?? '' }, c.options.rules ?? {}),
    fingerprint({ type: e.name, message: e.message, frames }),
  ]).then(([clean, print]) =>
    log(
      c,
      'error',
      {
        'exception.type': e.name,
        'exception.message': clean.message,
        'exception.stacktrace': clean.stack,
        'benchdog.fingerprint': print,
        'benchdog.breadcrumbs': JSON.stringify(c.crumbs),
        'url.path': c.win.location?.pathname ?? '',
        ...(c.replayId ? { 'benchdog.replay.id': c.replayId } : {}),
        // The browser name and major version only, not the raw user agent (OBSERVE.md 8.4).
        ...browserAttributes(c.win.navigator?.userAgent ?? ''),
      },
      { severityText: 'ERROR', severityNumber: 17, ...trace },
    ),
  )
  c.pending.add(done)
  void done.finally(() => c.pending.delete(done))
}

function pageView(c: Core) {
  log(c, 'page_view', { 'url.path': c.win.location?.pathname ?? '' })
}

/** Sends the spans and the logs that wait. */
function flush(c: Core) {
  endInteraction(c)
  const { resource } = c
  if (c.spans.length) {
    const spans = c.spans.splice(0).map(spanJson)
    send(
      c,
      '/v1/traces',
      JSON.stringify({
        resourceSpans: [{ resource, scopeSpans: [{ scope: { name: 'benchdog-rum' }, spans }] }],
      }),
    )
  }
  if (c.logs.length) {
    const logRecords = c.logs.splice(0)
    send(
      c,
      '/v1/logs',
      JSON.stringify({
        resourceLogs: [{ resource, scopeLogs: [{ scope: { name: 'benchdog-rum' }, logRecords }] }],
      }),
    )
  }
}

type FinishedRequest = Omit<
  RumRequest,
  'kind' | 'status' | 'start' | 'duration' | 'traceId' | 'spanId'
>

const spanJson = (s: Span) => ({
  traceId: s.traceId,
  spanId: s.spanId,
  ...(s.parentSpanId ? { parentSpanId: s.parentSpanId } : {}),
  name: s.name,
  kind: s.kind,
  startTimeUnixNano: ns(s.start),
  endTimeUnixNano: ns(s.end ?? s.start),
  attributes: otlpAttributes(s.attributes),
  status: { code: s.error ? 2 : 0 },
})

const size = (body: unknown): number =>
  typeof body === 'string'
    ? body.length
    : ((body as { size?: number; byteLength?: number } | null)?.size ??
      (body as { byteLength?: number } | null)?.byteLength ??
      0)

/** The answer of a fetch for the listener: its size, and its headers and body when wanted. */
function fetchAnswer(response: Response, detail: boolean) {
  const copy = detail ? response.clone() : undefined
  return {
    responseSize: Number(response.headers.get('content-length') ?? 0) || 0,
    ...(copy
      ? {
          responseHeaders: Object.fromEntries(response.headers),
          responseBody: () => copy.text(),
        }
      : {}),
  }
}

function installFetch(core: Core) {
  const { originalFetch } = core
  if (!originalFetch) return
  const wrapped = (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : undefined
    const method = (init?.method ?? request?.method ?? 'GET').toUpperCase()
    const href = request ? request.url : String(input)
    if (href.startsWith(core.endpoint)) return originalFetch(input, init)
    const { url, span } = spanFor(core, method, href)
    const headers = new Headers(init?.headers ?? request?.headers)
    if (allowed(core, url)) headers.set('traceparent', `00-${span.traceId}-${span.spanId}-01`)
    const detail = detailFor(core, url.href)
    const body = init?.body ?? undefined
    const base = {
      method,
      url: url.href,
      requestSize: size(body),
      initiator: 'fetch' as const,
      ...(detail ? { requestHeaders: Object.fromEntries(headers), requestBody: body } : {}),
    }
    return originalFetch(input, { ...init, headers }).then(
      response => {
        finish(core, span, response.status, { ...base, ...fetchAnswer(response, detail) })
        return response
      },
      (error: unknown) => {
        finish(core, span, 0, { ...base, responseSize: 0 })
        throw error
      },
    )
  }
  core.win.fetch = wrapped as typeof fetch
  core.cleanups.push(() => {
    core.win.fetch = originalFetch
  })
}

/** The headers of `getAllResponseHeaders()`, by lower case name. */
function xhrResponseHeaders(xhr: XMLHttpRequest) {
  return Object.fromEntries(
    xhr
      .getAllResponseHeaders()
      .trim()
      .split(/[\r\n]+/)
      .filter(Boolean)
      .map(line => {
        const at = line.indexOf(':')
        return [line.slice(0, at).trim().toLowerCase(), line.slice(at + 1).trim()]
      }),
  )
}

/** Makes the span of an XHR that starts now, and ends it when the XHR ends. */
function traceXhr(
  core: Core,
  xhr: XMLHttpRequest,
  call: XhrCall,
  body: Document | XMLHttpRequestBodyInit | null | undefined,
) {
  const { url, span } = spanFor(core, call.method, call.href)
  if (allowed(core, url))
    xhr.setRequestHeader('traceparent', `00-${span.traceId}-${span.spanId}-01`)
  const detail = detailFor(core, url.href)
  xhr.addEventListener('loadend', () => {
    const text = xhr.responseType === '' || xhr.responseType === 'text' ? xhr.responseText : ''
    finish(core, span, xhr.status, {
      method: call.method,
      url: url.href,
      requestSize: size(body),
      responseSize: text.length,
      initiator: 'xhr',
      ...(detail
        ? {
            requestHeaders: call.headers,
            requestBody: body ?? undefined,
            responseHeaders: xhrResponseHeaders(xhr),
            responseBody: async () => text,
          }
        : {}),
    })
  })
}

function installXhr(core: Core) {
  const XHR = core.win.XMLHttpRequest?.prototype
  if (!XHR) return
  const { open, send, setRequestHeader } = XHR
  const calls = new WeakMap<XMLHttpRequest, XhrCall>()
  XHR.open = function (
    this: XMLHttpRequest,
    method: string,
    url: string | URL,
    ...rest: unknown[]
  ) {
    calls.set(this, { method: method.toUpperCase(), href: String(url), headers: {} })
    return (open as (...a: unknown[]) => void).call(this, method, url, ...rest)
  } as typeof XHR.open
  XHR.send = function (this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null) {
    const call = calls.get(this)
    if (call && !call.href.startsWith(core.endpoint)) traceXhr(core, this, call, body)
    return send.call(this, body)
  }
  XHR.setRequestHeader = function (this: XMLHttpRequest, name: string, value: string) {
    const call = calls.get(this)
    if (call) call.headers[name.toLowerCase()] = value
    return setRequestHeader.call(this, name, value)
  }
  core.cleanups.push(() => {
    XHR.open = open
    XHR.send = send
    XHR.setRequestHeader = setRequestHeader
  })
}

/** The listeners of the page: interactions, errors and the back button. */
function installListeners(core: Core) {
  for (const type of ['click', 'submit']) {
    on(core, type, (event: Event) => onInteraction(core, event), { capture: true })
  }
  on(core, 'error', (event: ErrorEvent) => report(core, event.error ?? event.message))
  on(core, 'unhandledrejection', (event: PromiseRejectionEvent) => report(core, event.reason))
  on(core, 'popstate', () => {
    breadcrumb(core, `navigate ${core.win.location.pathname}`)
    tell(core, { kind: 'navigation', url: core.win.location.href })
    pageView(core)
  })
}

/** The default `observe`: a buffered `PerformanceObserver`. */
function performanceObserve(core: Core): Observe {
  return (type, callback) => {
    try {
      const observer = new PerformanceObserver(list =>
        callback(list.getEntries() as unknown as Record<string, number>[]),
      )
      observer.observe({ type, buffered: true })
      core.cleanups.push(() => observer.disconnect())
    } catch {
      // The browser does not have this entry type.
    }
  }
}

/** Observes the web vitals and the page load. Gives the function that logs the vitals, one time. */
function installObservers(core: Core, observe: Observe): () => void {
  const vitals: Record<string, number> = {}
  observe('largest-contentful-paint', entries => {
    for (const e of entries) vitals.LCP = e.startTime!
  })
  observe('layout-shift', entries => {
    for (const e of entries) if (!e.hadRecentInput) vitals.CLS = (vitals.CLS ?? 0) + e.value!
  })
  observe('event', entries => {
    for (const e of entries) vitals.INP = Math.max(vitals.INP ?? 0, e.duration!)
  })
  // The page load span, in the trace of the document (FR-8).
  observe('navigation', entries => {
    for (const e of entries as unknown as PerformanceNavigationTiming[]) {
      const server = serverTrace(e)
      const t0 = core.win.performance?.timeOrigin ?? 0
      const name = `page load ${new URL(e.name, core.origin || 'http://localhost').pathname}`
      const span = startSpan(
        core,
        { name, kind: KIND_INTERNAL },
        server ? { ...server, children: 0 } : null,
      )
      span.start = t0 + e.startTime
      endSpan(core, span)
      if (e.loadEventEnd) span.end = t0 + e.loadEventEnd
    }
  })
  let sent = false
  return () => {
    if (sent) return
    sent = true
    for (const name of ['LCP', 'CLS', 'INP']) {
      const value = vitals[name]
      if (value === undefined) continue
      log(core, 'web_vital', {
        'web_vital.name': name,
        'web_vital.value': Math.round(value * 1e4) / 1e4,
      })
    }
  }
}

function installSending(core: Core, sendVitals: () => void) {
  const onHide = () => {
    core.hiding = true
    sendVitals()
    flush(core)
    core.hiding = false
  }
  on(core, 'pagehide', onHide)
  const onVisibility = () => {
    if (core.win.document?.visibilityState === 'hidden') onHide()
  }
  on(core, 'visibilitychange', onVisibility, { target: core.win.document })
  const every = core.options.flushIntervalMs ?? 5000
  if (every > 0) {
    const timer = setInterval(() => flush(core), every)
    core.cleanups.push(() => clearInterval(timer))
  }
}

/** The part of the API that the app calls: routes, flags, machines, tracking. */
function appApi(core: Core): Pick<Rum, 'route' | 'flagChecked' | 'watchMachine' | 'stop'> {
  return {
    route(to, from) {
      if (core.routeSpan) endSpan(core, core.routeSpan)
      const attributes = { 'route.to': to, ...(from ? { 'route.from': from } : {}) }
      const span = startSpan(
        core,
        { name: `route ${to}`, kind: KIND_INTERNAL, attributes },
        core.interaction,
      )
      core.routeSpan = span
      breadcrumb(core, `navigate ${to}`)
      tell(core, { kind: 'navigation', url: core.win.location?.href ?? '', route: to })
      pageView(core)
      return () => {
        if (core.routeSpan !== span) return
        core.routeSpan = undefined
        endSpan(core, span)
      }
    },
    flagChecked(key, variation) {
      const span = active(core)
      if (span) span.attributes[`feature_flag.${key}`] = variation
      tell(core, { kind: 'flag', key, value: variation, ...(variation ? { variation } : {}) })
    },
    watchMachine(name, machine) {
      let from = machine.configuration.join(' ')
      return machine.subscribe(m => {
        const to = m.configuration.join(' ')
        breadcrumb(core, `state ${name}: ${to}`)
        tell(core, { kind: 'state', machine: name, from, to })
        from = to
      })
    },
    stop() {
      endInteraction(core)
      for (const cleanup of core.cleanups.splice(0)) cleanup()
    },
  }
}

/** The part of the API that the replay calls. */
function replayApi(
  core: Core,
): Pick<
  Rum,
  | 'decision'
  | 'setReplay'
  | 'replayChunk'
  | 'replayStop'
  | 'listen'
  | 'session'
  | 'pageUrl'
  | 'isCollector'
> {
  const { options } = core
  return {
    decision: kind => options.consent?.decision(kind) ?? 'full',
    setReplay(id) {
      core.replayId = id
    },
    replayChunk(id, seq, events, attributes) {
      log(
        core,
        'replay',
        { ...attributes, 'benchdog.replay.id': id, 'benchdog.replay.seq': seq },
        { eventName: 'benchdog.replay', body: { stringValue: JSON.stringify(events) } },
      )
    },
    replayStop(id, seq, event) {
      // No consent check: the record has no person ids and no page data, only the reason.
      core.logs.push({
        timeUnixNano: ns(Date.now()),
        eventName: 'benchdog.replay',
        body: { stringValue: JSON.stringify([event]) },
        attributes: otlpAttributes({
          'benchdog.kind': 'replay',
          'benchdog.replay.id': id,
          'benchdog.replay.seq': seq,
        }),
      })
    },
    listen(listener, detail) {
      const entry = { listener, detail }
      core.listeners.add(entry)
      return () => void core.listeners.delete(entry)
    },
    session: () => options.consent?.identity().session ?? '',
    pageUrl: () => core.win.location?.href ?? '',
    isCollector: url => url.startsWith(core.endpoint),
  }
}

/**
 * Starts the RUM core: page views, errors, web vitals, fetch and XHR spans, interaction spans,
 * breadcrumbs and typed events. It sends OTLP/HTTP JSON to the Collector, and applies consent
 * (OBSERVE.md section 3) and the redaction rules (section 4) before a record leaves the page.
 */
export function createRum(options: RumOptions): Rum {
  const core = createCore(options)
  installListeners(core)
  installFetch(core)
  installXhr(core)
  const observe = options.observe ?? performanceObserve(core)
  const sendVitals = installObservers(core, observe)
  pageView(core)
  installSending(core, sendVitals)
  const tracker = createTracker({
    send: (record: EventRecord) => void core.logs.push(record as unknown as Log),
    ...(options.schema ? { schema: options.schema } : {}),
    ...(options.rules ? { rules: options.rules } : {}),
    ...(options.consent
      ? { consent: () => options.consent!.state(), identity: () => options.consent!.identity() }
      : {}),
  })
  return {
    ...appApi(core),
    ...replayApi(core),
    release: options.release,
    rules: options.rules ?? {},
    track: (name, properties) => tracker.track(name, properties),
    error: e => report(core, e),
    breadcrumb: message => breadcrumb(core, message),
    tracker,
    flush: () => flush(core),
    settled: async () => {
      await Promise.all(core.pending)
    },
  }
}
