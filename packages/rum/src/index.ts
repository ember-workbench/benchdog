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
      ...(m[1] ? { function: m[1] } : {}),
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

/**
 * Starts the RUM core: page views, errors, web vitals, fetch and XHR spans, interaction spans,
 * breadcrumbs and typed events. It sends OTLP/HTTP JSON to the Collector, and applies consent
 * (OBSERVE.md section 3) and the redaction rules (section 4) before a record leaves the page.
 */
export function createRum(options: RumOptions): Rum {
  const win = globalThis as typeof globalThis & Window
  const random = options.random ?? defaultRandom
  const endpoint = options.endpoint.replace(/\/$/, '')
  const origin = win.location?.origin ?? ''
  const originalFetch = win.fetch?.bind(win)
  // The file of the RUM core: its frames are not a code origin.
  // shortcut: an app bundled in one file with the RUM core gets no code origin, upgrade with a
  // column range of the core when an app needs it.
  const own = parseStack(new Error().stack ?? '', origin)[0]?.file
  const resource = {
    attributes: otlpAttributes({
      'service.name': options.service,
      'deployment.environment.name': options.environment,
      ...(options.release ? { 'service.version': options.release } : {}),
      'telemetry.sdk.name': 'benchdog-rum',
    }),
  }
  const send =
    options.transport ??
    ((path: string, body: string) => {
      if (hiding && win.navigator?.sendBeacon) {
        win.navigator.sendBeacon(
          `${endpoint}${path}`,
          new Blob([body], { type: 'application/json' }),
        )
      } else {
        void originalFetch?.(`${endpoint}${path}`, {
          method: 'POST',
          keepalive: true,
          headers: { 'content-type': 'application/json' },
          body,
        }).catch(() => undefined)
      }
    })

  let hiding = false
  const pending = new Set<Promise<void>>()
  const spans: Span[] = []
  const logs: Log[] = []
  const crumbs: string[] = []
  const cleanups: (() => void)[] = []
  let interaction: Span | undefined
  let routeSpan: Span | undefined
  let interactionTimer: ReturnType<typeof setTimeout> | undefined
  let replayId: string | null = null
  const listeners = new Set<{
    listener: (signal: RumSignal) => void
    detail?: ((url: string) => boolean) | undefined
  }>()
  const tell = (signal: RumSignal) => {
    for (const l of listeners) l.listener(signal)
  }
  const wantsDetail = (url: string) => [...listeners].some(l => l.detail?.(url))
  const replayAttributes = (): Record<string, unknown> =>
    replayId ? { 'benchdog.replay': true, 'benchdog.replay.id': replayId } : {}

  /** What consent lets through for a kind, and the ids for a `full` record. */
  const gate = (kind: string): Record<string, string> | null => {
    const decision = options.consent?.decision(kind) ?? 'full'
    if (decision === 'drop') return null
    if (decision === 'anonymous') return {}
    const id = options.consent?.identity()
    return {
      ...(id?.actor ? { 'user.id': id.actor } : {}),
      ...(id?.anonymousId ? { 'benchdog.anonymous_id': id.anonymousId } : {}),
      ...(id?.session ? { 'session.id': id.session } : {}),
    }
  }

  const log = (kind: string, attributes: Record<string, unknown>, extra: Log = {}) => {
    const ids = gate(kind)
    if (!ids) return
    logs.push({
      timeUnixNano: ns(Date.now()),
      ...extra,
      attributes: otlpAttributes({ 'benchdog.kind': kind, ...attributes, ...ids }),
    })
  }

  const breadcrumb = (message: string) => {
    crumbs.push(message)
    if (crumbs.length > 30) crumbs.shift()
  }

  /** The span that new spans are children of: the route span, else the interaction. */
  const active = () => routeSpan ?? interaction

  const startSpan = (
    name: string,
    kind: number,
    attributes: Record<string, unknown>,
    parent: (TraceRef & { children: number }) | null | undefined = active(),
  ): Span => {
    // The code origin of an interaction (FR-12): the handler is on the stack when it starts the
    // first child span. One stack capture for each interaction.
    if (parent && parent === interaction && !interaction.coded && options.codeOrigin !== false) {
      interaction.coded = true
      const frame = parseStack(new Error().stack ?? '', origin).find(
        f => f.file !== own && inApp(f.file!),
      )
      if (frame) {
        Object.assign(interaction.attributes, {
          ...(frame.function ? { 'code.function.name': frame.function } : {}),
          'code.file.path': frame.file,
          'code.line.number': frame.line,
          'code.column.number': frame.column,
        })
      }
    }
    const span: Span = {
      traceId: parent?.traceId ?? random(16),
      spanId: random(8),
      ...(parent ? { parentSpanId: parent.spanId } : {}),
      name,
      kind,
      start: Date.now(),
      attributes: { ...attributes, ...replayAttributes() },
      children: 0,
    }
    if (parent) parent.children++
    return span
  }

  const endSpan = (span: Span) => {
    span.end = Date.now()
    if (gate('span')) spans.push(span)
    for (const open of [routeSpan, interaction]) {
      if (open && span.parentSpanId === open.spanId) open.children--
    }
  }

  const endInteraction = () => {
    if (interaction) endSpan(interaction)
    interaction = undefined
    clearTimeout(interactionTimer)
  }

  // ---- Interactions ----
  const onInteraction = (event: Event) => {
    // A click on a submit button also submits its form: that is the same action.
    if (event.type === 'submit' && interaction && Date.now() - interaction.start < 1000) return
    endInteraction()
    const name = `${event.type} ${elementName(event.target as Element | null)}`
    breadcrumb(name)
    interaction = startSpan(name, KIND_INTERNAL, {})
    tell({
      kind: 'interaction',
      action: event.type as 'click' | 'submit',
      selector: elementName(event.target as Element | null),
      traceId: interaction.traceId,
      spanId: interaction.spanId,
    })
    // The interaction ends one second later, after its last child, or at the next one.
    const check = () => {
      if (interaction && interaction.children > 0) interactionTimer = setTimeout(check, 250)
      else endInteraction()
    }
    interactionTimer = setTimeout(check, 1000)
  }
  for (const type of ['click', 'submit']) {
    win.addEventListener?.(type, onInteraction, true)
    cleanups.push(() => win.removeEventListener?.(type, onInteraction, true))
  }

  // ---- Fetch and XHR ----
  const allowed = (url: URL) =>
    url.origin === origin ||
    (options.propagate ?? []).some(p =>
      typeof p === 'string' ? p === url.origin : p.test(url.href),
    )

  const spanFor = (method: string, href: string) => {
    const url = new URL(href, origin || 'http://localhost')
    const same = url.origin === origin
    return {
      url,
      span: startSpan(`${method} ${same ? url.pathname : url.host}`, KIND_CLIENT, {
        'http.request.method': method,
        'url.full': `${url.origin}${url.pathname}`,
        ...(same ? {} : { 'server.address': url.host }),
      }),
    }
  }

  const finish = (
    span: Span,
    status: number,
    request?: Omit<RumRequest, 'kind' | 'status' | 'start' | 'duration' | 'traceId' | 'spanId'>,
  ) => {
    if (status) span.attributes['http.response.status_code'] = status
    span.error = !status || status >= 500
    breadcrumb(`${span.name} ${status || 'failed'}`)
    endSpan(span)
    if (request) {
      tell({
        kind: 'request',
        ...request,
        status,
        start: span.start,
        duration: span.end! - span.start,
        traceId: span.traceId,
        spanId: span.spanId,
      })
    }
  }

  const size = (body: unknown): number =>
    typeof body === 'string'
      ? body.length
      : ((body as { size?: number; byteLength?: number } | null)?.size ??
        (body as { byteLength?: number } | null)?.byteLength ??
        0)

  if (originalFetch) {
    const wrapped = (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : undefined
      const method = (init?.method ?? request?.method ?? 'GET').toUpperCase()
      const href = request ? request.url : String(input)
      if (href.startsWith(endpoint)) return originalFetch(input, init)
      const { url, span } = spanFor(method, href)
      const headers = new Headers(init?.headers ?? request?.headers)
      if (allowed(url)) headers.set('traceparent', `00-${span.traceId}-${span.spanId}-01`)
      const detail = listeners.size > 0 && wantsDetail(url.href)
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
          const copy = detail ? response.clone() : undefined
          finish(span, response.status, {
            ...base,
            responseSize: Number(response.headers.get('content-length') ?? 0) || 0,
            ...(copy
              ? {
                  responseHeaders: Object.fromEntries(response.headers),
                  responseBody: () => copy.text(),
                }
              : {}),
          })
          return response
        },
        (error: unknown) => {
          finish(span, 0, { ...base, responseSize: 0 })
          throw error
        },
      )
    }
    win.fetch = wrapped as typeof fetch
    cleanups.push(() => {
      win.fetch = originalFetch
    })
  }

  const XHR = win.XMLHttpRequest?.prototype
  if (XHR) {
    const { open, send: xhrSend, setRequestHeader } = XHR
    const calls = new WeakMap<
      XMLHttpRequest,
      { method: string; href: string; headers: Record<string, string> }
    >()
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
      if (call && !call.href.startsWith(endpoint)) {
        const { url, span } = spanFor(call.method, call.href)
        if (allowed(url))
          this.setRequestHeader('traceparent', `00-${span.traceId}-${span.spanId}-01`)
        const detail = listeners.size > 0 && wantsDetail(url.href)
        this.addEventListener('loadend', () => {
          const text =
            this.responseType === '' || this.responseType === 'text' ? this.responseText : ''
          finish(span, this.status, {
            method: call.method,
            url: url.href,
            requestSize: size(body),
            responseSize: text.length,
            initiator: 'xhr',
            ...(detail
              ? {
                  requestHeaders: call.headers,
                  requestBody: body ?? undefined,
                  responseHeaders: Object.fromEntries(
                    this.getAllResponseHeaders()
                      .trim()
                      .split(/[\r\n]+/)
                      .filter(Boolean)
                      .map(line => {
                        const at = line.indexOf(':')
                        return [line.slice(0, at).trim().toLowerCase(), line.slice(at + 1).trim()]
                      }),
                  ),
                  responseBody: async () => text,
                }
              : {}),
          })
        })
      }
      return xhrSend.call(this, body)
    }
    XHR.setRequestHeader = function (this: XMLHttpRequest, name: string, value: string) {
      const call = calls.get(this)
      if (call) call.headers[name.toLowerCase()] = value
      return setRequestHeader.call(this, name, value)
    }
    cleanups.push(() => {
      XHR.open = open
      XHR.send = xhrSend
      XHR.setRequestHeader = setRequestHeader
    })
  }

  // ---- Errors ----
  const report = (error: unknown) => {
    const e = error instanceof Error ? error : new Error(String(error))
    const frames = parseStack(e.stack ?? '', origin)
    const current = active()
    const trace = current ? { traceId: current.traceId, spanId: current.spanId } : {}
    tell({ kind: 'error', type: e.name, message: e.message, ...trace })
    const done: Promise<void> = Promise.all([
      redact({ message: e.message, stack: e.stack ?? '' }, options.rules ?? {}),
      fingerprint({ type: e.name, message: e.message, frames }),
    ]).then(([clean, print]) =>
      log(
        'error',
        {
          'exception.type': e.name,
          'exception.message': clean.message,
          'exception.stacktrace': clean.stack,
          'benchdog.fingerprint': print,
          'benchdog.breadcrumbs': JSON.stringify(crumbs),
          'url.path': win.location?.pathname ?? '',
          ...(replayId ? { 'benchdog.replay.id': replayId } : {}),
          // The browser name and major version only, not the raw user agent (OBSERVE.md 8.4).
          ...browserAttributes(win.navigator?.userAgent ?? ''),
        },
        { severityText: 'ERROR', severityNumber: 17, ...trace },
      ),
    )
    pending.add(done)
    void done.finally(() => pending.delete(done))
  }
  const onError = (event: ErrorEvent) => report(event.error ?? event.message)
  const onRejection = (event: PromiseRejectionEvent) => report(event.reason)
  win.addEventListener?.('error', onError)
  win.addEventListener?.('unhandledrejection', onRejection)
  cleanups.push(() => {
    win.removeEventListener?.('error', onError)
    win.removeEventListener?.('unhandledrejection', onRejection)
  })

  // ---- Web vitals ----
  const vitals: Record<string, number> = {}
  const observe =
    options.observe ??
    ((type, callback) => {
      try {
        const observer = new PerformanceObserver(list =>
          callback(list.getEntries() as unknown as Record<string, number>[]),
        )
        observer.observe({ type, buffered: true })
        cleanups.push(() => observer.disconnect())
      } catch {
        // The browser does not have this entry type.
      }
    })
  observe('largest-contentful-paint', entries => {
    for (const e of entries) vitals.LCP = e.startTime!
  })
  observe('layout-shift', entries => {
    for (const e of entries) if (!e.hadRecentInput) vitals.CLS = (vitals.CLS ?? 0) + e.value!
  })
  observe('event', entries => {
    for (const e of entries) vitals.INP = Math.max(vitals.INP ?? 0, e.duration!)
  })
  let vitalsSent = false
  const sendVitals = () => {
    if (vitalsSent) return
    vitalsSent = true
    for (const name of ['LCP', 'CLS', 'INP']) {
      const value = vitals[name]
      if (value !== undefined) {
        log('web_vital', {
          'web_vital.name': name,
          'web_vital.value': Math.round(value * 1e4) / 1e4,
        })
      }
    }
  }

  // ---- The page load span, in the trace of the document (FR-8) ----
  observe('navigation', entries => {
    for (const e of entries as unknown as PerformanceNavigationTiming[]) {
      const server = serverTrace(e)
      const t0 = win.performance?.timeOrigin ?? 0
      const span = startSpan(
        `page load ${new URL(e.name, origin || 'http://localhost').pathname}`,
        KIND_INTERNAL,
        {},
        server ? { ...server, children: 0 } : null,
      )
      span.start = t0 + e.startTime
      endSpan(span)
      if (e.loadEventEnd) span.end = t0 + e.loadEventEnd
    }
  })

  // ---- Page views and navigation ----
  const pageView = () => log('page_view', { 'url.path': win.location?.pathname ?? '' })
  pageView()
  const onPopState = () => {
    breadcrumb(`navigate ${win.location.pathname}`)
    tell({ kind: 'navigation', url: win.location.href })
    pageView()
  }
  win.addEventListener?.('popstate', onPopState)
  cleanups.push(() => win.removeEventListener?.('popstate', onPopState))

  // ---- Sending ----
  const flush = () => {
    endInteraction()
    if (spans.length) {
      const batch = spans.splice(0)
      send(
        '/v1/traces',
        JSON.stringify({
          resourceSpans: [
            {
              resource,
              scopeSpans: [
                {
                  scope: { name: 'benchdog-rum' },
                  spans: batch.map(s => ({
                    traceId: s.traceId,
                    spanId: s.spanId,
                    ...(s.parentSpanId ? { parentSpanId: s.parentSpanId } : {}),
                    name: s.name,
                    kind: s.kind,
                    startTimeUnixNano: ns(s.start),
                    endTimeUnixNano: ns(s.end ?? s.start),
                    attributes: otlpAttributes(s.attributes),
                    status: { code: s.error ? 2 : 0 },
                  })),
                },
              ],
            },
          ],
        }),
      )
    }
    if (logs.length) {
      const batch = logs.splice(0)
      send(
        '/v1/logs',
        JSON.stringify({
          resourceLogs: [
            { resource, scopeLogs: [{ scope: { name: 'benchdog-rum' }, logRecords: batch }] },
          ],
        }),
      )
    }
  }

  const onHide = () => {
    hiding = true
    sendVitals()
    flush()
    hiding = false
  }
  const onVisibility = () => {
    if (win.document?.visibilityState === 'hidden') onHide()
  }
  win.addEventListener?.('pagehide', onHide)
  win.document?.addEventListener('visibilitychange', onVisibility)
  cleanups.push(() => {
    win.removeEventListener?.('pagehide', onHide)
    win.document?.removeEventListener('visibilitychange', onVisibility)
  })
  const every = options.flushIntervalMs ?? 5000
  if (every > 0) {
    const timer = setInterval(flush, every)
    cleanups.push(() => clearInterval(timer))
  }

  const tracker = createTracker({
    send: (record: EventRecord) => void logs.push(record as unknown as Log),
    ...(options.schema ? { schema: options.schema } : {}),
    ...(options.rules ? { rules: options.rules } : {}),
    ...(options.consent
      ? { consent: () => options.consent!.state(), identity: () => options.consent!.identity() }
      : {}),
  })

  return {
    route(to, from) {
      if (routeSpan) endSpan(routeSpan)
      const span = startSpan(
        `route ${to}`,
        KIND_INTERNAL,
        { 'route.to': to, ...(from ? { 'route.from': from } : {}) },
        interaction,
      )
      routeSpan = span
      breadcrumb(`navigate ${to}`)
      tell({ kind: 'navigation', url: win.location?.href ?? '', route: to })
      pageView()
      return () => {
        if (routeSpan !== span) return
        routeSpan = undefined
        endSpan(span)
      }
    },
    flagChecked(key, variation) {
      const span = active()
      if (span) span.attributes[`feature_flag.${key}`] = variation
      tell({ kind: 'flag', key, value: variation, ...(variation ? { variation } : {}) })
    },
    watchMachine(name, machine) {
      let from = machine.configuration.join(' ')
      return machine.subscribe(m => {
        const to = m.configuration.join(' ')
        breadcrumb(`state ${name}: ${to}`)
        tell({ kind: 'state', machine: name, from, to })
        from = to
      })
    },
    decision: kind => options.consent?.decision(kind) ?? 'full',
    setReplay(id) {
      replayId = id
    },
    replayChunk(id, seq, events, attributes = {}) {
      log(
        'replay',
        { ...attributes, 'benchdog.replay.id': id, 'benchdog.replay.seq': seq },
        { eventName: 'benchdog.replay', body: { stringValue: JSON.stringify(events) } },
      )
    },
    replayStop(id, seq, event) {
      // No consent check: the record has no person ids and no page data, only the reason.
      logs.push({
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
      listeners.add(entry)
      return () => void listeners.delete(entry)
    },
    session: () => options.consent?.identity().session ?? '',
    pageUrl: () => win.location?.href ?? '',
    isCollector: url => url.startsWith(endpoint),
    release: options.release,
    rules: options.rules ?? {},
    track: (name, properties) => tracker.track(name, properties),
    error: report,
    breadcrumb,
    tracker,
    flush,
    settled: async () => {
      await Promise.all(pending)
    },
    stop() {
      endInteraction()
      for (const cleanup of cleanups.splice(0)) cleanup()
    },
  }
}
