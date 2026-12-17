import '@harnessed-ts/should/register'

import { ComponentHarness, Harness, testId } from '@harnessed-ts/core'
import type { EnvConfig, Selector } from '@harnessed-ts/core'
import { createConsent } from '@benchdog-ts/client'
import type { Consent } from '@benchdog-ts/client'
import { afterEach, describe, it, vi } from 'vitest'

import { createRum } from '../src/index.js'
import type { Rum, RumOptions } from '../src/index.js'

type Attr = { key: string; value: Record<string, unknown> }
interface Span {
  traceId: string
  spanId: string
  parentSpanId?: string
  name: string
  kind: number
  attributes: Attr[]
  status?: { code: number }
}
interface Log {
  eventName?: string
  severityText?: string
  body?: { stringValue?: string }
  attributes: Attr[]
}

const value = (attrs: Attr[], key: string) => {
  const v = attrs.find(a => a.key === key)?.value
  return v ? Object.values(v)[0] : undefined
}

/** A RUM core in jsdom, with a transport, a fetch and a performance observer in memory. */
class RumHarness extends ComponentHarness {
  static start(options: Partial<RumOptions> = {}, consent?: Consent): RumHarness {
    const harness = new RumHarness({ driver: 'none' })
    let id = 0
    globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).startsWith('http://collector.test')) harness.posts.push(String(url))
      if (new Headers(init?.headers).get('x-fail')) throw new TypeError('network down')
      harness.fetched.push(new Headers(init?.headers).get('traceparent') ?? '-')
      return new Response('{}', {
        status: Number(new Headers(init?.headers).get('x-status') ?? 200),
      })
    }) as typeof fetch
    harness.rum = createRum({
      endpoint: 'http://collector.test',
      service: 'shop',
      environment: 'production',
      consent: consent ?? granted(),
      transport: (path, body) => void harness.sent.push({ path, body: JSON.parse(body) }),
      random: bytes => (++id).toString(16).padStart(bytes * 2, '0'),
      observe: (type, report) => void (harness.observers[type] = report),
      flushIntervalMs: 0,
      ...options,
    })
    return harness
  }

  rum!: Rum
  sent: { path: string; body: Record<string, unknown> }[] = []
  fetched: string[] = []
  observers: Record<string, (entries: Record<string, number>[]) => void> = {}

  private spans(): Span[] {
    return this.sent
      .filter(s => s.path === '/v1/traces')
      .flatMap(
        s => (s.body as { resourceSpans: { scopeSpans: { spans: Span[] }[] }[] }).resourceSpans,
      )
      .flatMap(r => r.scopeSpans.flatMap(s => s.spans))
  }

  private logs(): Log[] {
    return this.sent
      .filter(s => s.path === '/v1/logs')
      .flatMap(
        s => (s.body as { resourceLogs: { scopeLogs: { logRecords: Log[] }[] }[] }).resourceLogs,
      )
      .flatMap(r => r.scopeLogs.flatMap(s => s.logRecords))
  }

  async flush(): Promise<void> {
    await new Promise(resolve => setTimeout(resolve, 0))
    await this.rum.settled()
    this.rum.flush()
  }

  /** Each span as `<name> <kind> <parent or root> <status code> <http status or ->`. */
  async spanList(): Promise<string[]> {
    await this.flush()
    const spans = this.spans()
    return spans.map(s => {
      const parent = spans.find(p => p.spanId === s.parentSpanId)
      return `${s.name} ${s.kind} ${parent ? `child of ${parent.name}` : 'root'} ${s.status?.code ?? 0} ${String(value(s.attributes, 'http.response.status_code') ?? '-')}`
    })
  }

  /** `true` when each span has the trace id of the first one. */
  async oneTrace(): Promise<boolean> {
    await this.flush()
    const spans = this.spans()
    return spans.length > 0 && spans.every(s => s.traceId === spans[0]!.traceId)
  }

  /** Each log record as `<kind> <key=value of the asked keys>`, of one kind when it is given. */
  async logList(keys: string[], kind?: string): Promise<string[]> {
    await this.flush()
    return this.logs()
      .filter(l => !kind || (l.eventName || value(l.attributes, 'benchdog.kind')) === kind)
      .map(l =>
        [
          l.eventName || String(value(l.attributes, 'benchdog.kind')),
          ...keys.map(k => `${k}=${String(value(l.attributes, k) ?? '-')}`),
        ].join(' '),
      )
  }

  /** The fingerprint of the first error. */
  async fingerprint(): Promise<string> {
    await this.flush()
    const error = this.logs().find(l => value(l.attributes, 'benchdog.kind') === 'error')
    return String(error ? value(error.attributes, 'benchdog.fingerprint') : '')
  }

  async resource(): Promise<Record<string, unknown>> {
    await this.flush()
    const [first] = this.sent
    const r = Object.values(first?.body ?? {})[0] as
      | { resource: { attributes: Attr[] } }[]
      | undefined
    return Object.fromEntries(
      (r?.[0]?.resource.attributes ?? []).map(a => [a.key, Object.values(a.value)[0]]),
    )
  }

  async traceparents(): Promise<string[]> {
    return this.fetched.map(t =>
      t === '-' ? '-' : t.replace(/^00-[0-9a-f]{32}-[0-9a-f]{16}-0[01]$/, 'traceparent'),
    )
  }

  async fetch(url: string, status = 200): Promise<void> {
    await globalThis.fetch(url, { headers: { 'x-status': String(status) } }).catch(() => undefined)
  }

  async click(html: string): Promise<void> {
    document.body.innerHTML = html
    const target = document.body.querySelector<HTMLElement>('[data-click]')!
    // A link click must not navigate: jsdom fires the hash change later, in the next test.
    target.addEventListener('click', event => event.preventDefault())
    target.click()
  }

  async throwError(message: string): Promise<void> {
    const error = new TypeError(message)
    window.dispatchEvent(new ErrorEvent('error', { error, message }))
    await new Promise(resolve => setTimeout(resolve, 0))
  }

  async report(type: string, entries: Record<string, number>[]): Promise<void> {
    this.observers[type]?.(entries)
  }

  /** The browser reports the navigation entry of the document, with its server timings. */
  async navigate(serverTiming: { name: string; description: string }[]): Promise<void> {
    const entry = {
      name: 'http://localhost:3000/checkout',
      startTime: 0,
      loadEventEnd: 420,
      serverTiming,
    }
    this.observers.navigation?.([entry as unknown as Record<string, number>])
  }

  /** The page load span as `<name> trace=<trace id> parent=<parent span id or root>`. */
  async pageLoad(): Promise<string> {
    await this.flush()
    const span = this.spans().find(s => s.name.startsWith('page load'))
    return span
      ? `${span.name} trace=${span.traceId} parent=${span.parentSpanId ?? 'root'}`
      : 'none'
  }

  /**
   * The code origin of the span with this name, as `<function> <file name>:<line>:<column>`, or
   * `none` with no `code.*` attribute.
   */
  async codeOrigin(name: string): Promise<string> {
    const a = await this.spanAttributes(name)
    const code = Object.keys(a).filter(k => k.startsWith('code.'))
    if (!code.length) return 'none'
    const file = String(a['code.file.path']).split('/').pop()
    const line = /^\d+$/.test(String(a['code.line.number'])) ? 'line' : '-'
    const column = /^\d+$/.test(String(a['code.column.number'])) ? 'column' : '-'
    return `${String(a['code.function.name'])} ${file}:${line}:${column}`
  }

  /** Clicks a button whose click handler, in this file, sends a fetch. */
  async clickPay(): Promise<void> {
    document.body.innerHTML = '<button data-test-pay data-click>Pay</button>'
    const target = document.body.querySelector<HTMLElement>('[data-click]')!
    target.addEventListener('click', payHandler)
    target.click()
    await this.flush()
  }

  /** The types of the listeners that `createRum` adds to the global when it has no document. */
  async listenersWithoutDocument(): Promise<string[]> {
    const added: string[] = []
    const real = Object.getOwnPropertyDescriptor(globalThis, 'document')!
    const add = vi.spyOn(globalThis, 'addEventListener').mockImplementation(type => {
      added.push(type)
    })
    Object.defineProperty(globalThis, 'document', { configurable: true, value: undefined })
    try {
      RumHarness.start().rum.stop()
    } finally {
      Object.defineProperty(globalThis, 'document', real)
      add.mockRestore()
    }
    return added
  }

  /** Clicks a button with this handler, and keeps only `limit` frames of each stack. */
  async clickWith(handler: () => void, limit: number): Promise<void> {
    document.body.innerHTML = '<button data-test-pay data-click>Pay</button>'
    const target = document.body.querySelector<HTMLElement>('[data-click]')!
    target.addEventListener('click', handler)
    const before = Error.stackTraceLimit
    Error.stackTraceLimit = limit
    try {
      target.click()
    } finally {
      Error.stackTraceLimit = before
    }
    await this.flush()
  }

  /** The attributes of the span with this name. */
  async spanAttributes(name: string): Promise<Record<string, unknown>> {
    await this.flush()
    const span = this.spans().find(s => s.name === name)
    return Object.fromEntries((span?.attributes ?? []).map(a => [a.key, Object.values(a.value)[0]]))
  }

  /** The breadcrumbs of the first error. */
  async breadcrumbs(): Promise<string[]> {
    await this.flush()
    const error = this.logs().find(l => value(l.attributes, 'benchdog.kind') === 'error')
    return JSON.parse(
      String(error ? value(error.attributes, 'benchdog.breadcrumbs') : '[]'),
    ) as string[]
  }

  async pagehide(): Promise<void> {
    window.dispatchEvent(new Event('pagehide'))
  }

  /** A fetch that the network refuses. */
  async fetchFails(url: string): Promise<void> {
    await globalThis.fetch(url, { headers: { 'x-fail': '1' } }).catch(() => undefined)
  }

  /** The browser goes back: a `popstate` event. */
  async popState(): Promise<void> {
    window.dispatchEvent(new PopStateEvent('popstate'))
  }

  /** Dispatches `submit` on the form of the page. */
  async submit(): Promise<void> {
    document.body.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true }))
  }

  /** Sends one XHR through the fake class. */
  async xhr(url: string, status: number, headers: Record<string, string> = {}): Promise<void> {
    const request = new XMLHttpRequest()
    request.open('post', url)
    for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, value)
    request.send('body')
    FakeXhr.last = request
    ;(request as unknown as FakeXhr).finish(status)
  }

  /** The request headers that the fake XHR got, with the traceparent as `traceparent`. */
  async xhrHeaders(): Promise<string[]> {
    return Object.keys((FakeXhr.last as unknown as FakeXhr).headers)
  }

  /** What the listener of `listenForRequests` got: one line for each request or navigation. */
  async signalList(): Promise<string[]> {
    return this.signals
  }

  /** The URLs that the default transport sent with `fetch`, then with `sendBeacon`. */
  async transports(): Promise<string[]> {
    return [...this.posts.map(u => `fetch ${u}`), ...this.beacons.map(u => `beacon ${u}`)]
  }

  signals: string[] = []
  posts: string[] = []
  beacons: string[] = []
  listenForRequests(): void {
    this.rum.listen(
      signal => {
        if (signal.kind === 'request') {
          this.signals.push(
            `${signal.method} ${signal.initiator} ${signal.status} size=${signal.requestSize}/${signal.responseSize} headers=${JSON.stringify(signal.requestHeaders ?? null)}/${JSON.stringify(signal.responseHeaders ?? null)}`,
          )
        } else if (signal.kind === 'navigation') this.signals.push(`navigation ${signal.url}`)
      },
      () => true,
    )
  }
}

/** An XMLHttpRequest that does not use the network. */
class FakeXhr extends EventTarget {
  static last: XMLHttpRequest | undefined
  headers: Record<string, string> = {}
  status = 0
  responseType = ''
  responseText = 'hello'
  open(_method: string, _url: string | URL): void {}
  setRequestHeader(name: string, value: string): void {
    this.headers[name.toLowerCase()] = value
  }
  send(_body?: unknown): void {}
  getAllResponseHeaders(): string {
    return 'Content-Type: text/plain\r\nX-Id: 7\r\n'
  }
  finish(status: number): void {
    this.status = status
    this.dispatchEvent(new Event('loadend'))
  }
}
Harness({ host: testId('benchdog-rum') as Selector })(
  RumHarness as abstract new (env: EnvConfig, parentScope?: readonly Selector[]) => unknown,
  undefined as never,
)

const storage = () => {
  const map = new Map<string, string>()
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  }
}
const consent = () =>
  createConsent({
    storage: storage(),
    session: storage(),
    gtag: null,
    gpc: false,
    random: () => 'anon-1',
    fetch: async () => new Response(null),
  })
function granted(): Consent {
  const c = consent()
  void c.choose({ analytics: true, replay: false, marketing: false })
  return c
}

/** The click handler of the app: its frame is the code origin of the interaction. */
function payHandler(): void {
  void globalThis.fetch('/api/pay')
}

let rum: RumHarness | undefined
/** Give `navigator.userAgent` of jsdom a value until the end of the test. */
const useUserAgent = (userAgent: string) =>
  Object.defineProperty(window.navigator, 'userAgent', { configurable: true, value: userAgent })

const realXhr = globalThis.XMLHttpRequest
afterEach(() => {
  globalThis.XMLHttpRequest = realXhr
  Reflect.deleteProperty(window.navigator, 'sendBeacon')
  Reflect.deleteProperty(window.navigator, 'userAgent')
  rum?.rum.stop()
  rum = undefined
  document.body.innerHTML = ''
})

describe('createRum', () => {
  it('sends a page view with the resource of the app', async () => {
    rum = RumHarness.start({ release: '1.2.0' })
    await rum.resource().should.eql({
      'deployment.environment.name': 'production',
      'service.name': 'shop',
      'service.version': '1.2.0',
      'telemetry.sdk.name': 'benchdog-rum',
    })
    await rum
      .logList(['url.path', 'benchdog.anonymous_id'])
      .should.eql(['page_view url.path=/ benchdog.anonymous_id=anon-1'])
  })

  it('makes a span for each fetch, and sends traceparent to the same origin only', async () => {
    rum = RumHarness.start()
    await rum.fetch('/api/cart')
    await rum.fetch('https://cdn.other.test/x.js')
    await rum.fetch('/api/fail', 503)
    await rum.traceparents().should.eql(['traceparent', '-', 'traceparent'])
    await rum
      .spanList()
      .should.eql([
        'GET /api/cart 3 root 0 200',
        'GET cdn.other.test 3 root 0 200',
        'GET /api/fail 3 root 2 503',
      ])
  })

  it('sends traceparent to the origins of the allowlist', async () => {
    rum = RumHarness.start({ propagate: ['https://api.shop.test'] })
    await rum.fetch('https://api.shop.test/orders')
    await rum.traceparents().should.eql(['traceparent'])
  })

  it('starts an interaction span on a click, named by the Harnessed selector, with the fetch as a child', async () => {
    rum = RumHarness.start()
    await rum.click('<form><button data-test-save data-click>Save</button></form>')
    await rum.fetch('/api/save')
    await rum
      .spanList()
      .should.eql([
        'GET /api/save 3 child of click [data-test-save] 0 200',
        'click [data-test-save] 1 root 0 -',
      ])
    await rum.oneTrace().should.be.true()
  })

  it('names an interaction with no data-test attribute by its tag and label, not its text', async () => {
    rum = RumHarness.start()
    await rum.click('<a href="#" aria-label="Open cart" data-click>joe@example.com</a>')
    await rum.spanList().should.eql(['click a "Open cart" 1 root 0 -'])
  })

  it('sends an error with its fingerprint, its stack and the breadcrumbs, redacted', async () => {
    rum = RumHarness.start({
      rules: { redact: [{ id: 'mail', detect: ['email'], action: 'mask' }] },
    })
    await rum.click('<button data-test-pay data-click>Pay</button>')
    await rum.throwError('No user joe@example.com')
    await rum
      .logList(['exception.type', 'exception.message', 'benchdog.breadcrumbs'], 'error')
      .should.eql([
        'error exception.type=TypeError exception.message=No user [REDACTED] benchdog.breadcrumbs=["click [data-test-pay]"]',
      ])
    await rum.fingerprint().should.match(/^[0-9a-f]{64}$/)
  })

  it('gives an error the name and major version of the browser, and no raw user agent (DEC-6)', async () => {
    useUserAgent(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
    )
    rum = RumHarness.start()
    await rum.throwError('boom')
    await rum
      .logList(['user_agent.name', 'user_agent.version', 'user_agent.original'], 'error')
      .should.eql(['error user_agent.name=Safari user_agent.version=18 user_agent.original=-'])
  })

  it('reports the web vitals when the page hides', async () => {
    rum = RumHarness.start()
    await rum.report('largest-contentful-paint', [{ startTime: 1200 }, { startTime: 2100 }])
    await rum.report('layout-shift', [
      { value: 0.05 },
      { value: 0.02, hadRecentInput: 1 },
      { value: 0.03 },
    ])
    await rum.report('event', [{ duration: 80 }, { duration: 240 }])
    await rum.pagehide()
    await rum
      .logList(['web_vital.name', 'web_vital.value'], 'web_vital')
      .should.eql([
        'web_vital web_vital.name=LCP web_vital.value=2100',
        'web_vital web_vital.name=CLS web_vital.value=0.08',
        'web_vital web_vital.name=INP web_vital.value=240',
      ])
  })

  it('sends typed events with track()', async () => {
    rum = RumHarness.start()
    await rum.rum.track('checkout.completed', { total: 9.5 })
    await rum
      .logList(['total', 'session.id'])
      .should.eql([
        'page_view total=- session.id=anon-1',
        'checkout.completed total=9.5 session.id=anon-1',
      ])
  })

  it('before consent: page views and errors with no ids, and no spans or events', async () => {
    rum = RumHarness.start({}, consent())
    await rum.fetch('/api/cart')
    await rum.rum.track('checkout.completed', { total: 1 })
    await rum.throwError('boom')
    await rum.spanList().should.eql([])
    await rum
      .logList(['benchdog.anonymous_id', 'session.id'])
      .should.eql([
        'page_view benchdog.anonymous_id=- session.id=-',
        'error benchdog.anonymous_id=- session.id=-',
      ])
  })

  it('makes a route span, a child of the interaction, with the flags that it checks', async () => {
    rum = RumHarness.start()
    await rum.click('<a data-test-cart data-click href="#">Cart</a>')
    const end = rum.rum.route('cart', 'index')
    rum.rum.flagChecked('new-checkout', 'on')
    await rum.fetch('/api/cart')
    end()
    await rum
      .spanList()
      .should.eql([
        'GET /api/cart 3 child of route cart 0 200',
        'route cart 1 child of click [data-test-cart] 0 -',
        'click [data-test-cart] 1 root 0 -',
      ])
    await rum
      .spanAttributes('route cart')
      .should.eql({ 'feature_flag.new-checkout': 'on', 'route.from': 'index', 'route.to': 'cart' })
    await rum
      .logList(['url.path'], 'page_view')
      .should.eql(['page_view url.path=/', 'page_view url.path=/'])
  })

  it('adds a breadcrumb for each state change of a Switchyard machine', async () => {
    rum = RumHarness.start()
    let listener = (_: { configuration: string[] }) => {}
    const machine = {
      configuration: ['idle'],
      subscribe(l: (m: { configuration: string[] }) => void) {
        listener = l
        return () => {}
      },
    }
    rum.rum.watchMachine('checkout', machine)
    machine.configuration = ['paying', 'paying.card']
    listener(machine)
    await rum.throwError('declined')
    await rum.breadcrumbs().should.eql(['state checkout: paying paying.card'])
  })
})

describe('the document trace (FR-8)', () => {
  const trace = '4bf92f3577b34da6a3ce929d0e0e4736'
  const server = '00f067aa0ba902b7'

  it('gives the page load span the trace of the traceparent server timing, as a child of the server span', async () => {
    rum = RumHarness.start()
    await rum.navigate([
      { name: 'db', description: '' },
      { name: 'traceparent', description: `00-${trace}-${server}-01` },
    ])
    await rum.pageLoad().should.equal(`page load /checkout trace=${trace} parent=${server}`)
  })

  it('starts a new trace when serverTiming is empty (a cross-origin document)', async () => {
    rum = RumHarness.start()
    await rum.navigate([])
    await rum.pageLoad().should.match(/^page load \/checkout trace=[0-9a-f]{32} parent=root$/)
  })

  it('starts a new trace when the traceparent is not valid or is all zeros', async () => {
    rum = RumHarness.start()
    await rum.navigate([
      { name: 'traceparent', description: `00-${'0'.repeat(32)}-${server}-01` },
      { name: 'traceparent', description: 'nonsense' },
    ])
    await rum.pageLoad().should.match(/parent=root$/)
  })
})

describe('the code origin of an interaction (FR-12)', () => {
  it('gives the interaction span the frame of the click handler, not a frame of the RUM core', async () => {
    rum = RumHarness.start()
    await rum.clickPay()
    await rum
      .codeOrigin('click [data-test-pay]')
      .should.match(/payHandler rum\.test\.ts:line:column$/)
  })

  it('gives no code attribute with codeOrigin: false', async () => {
    rum = RumHarness.start({ codeOrigin: false })
    await rum.clickPay()
    await rum.codeOrigin('click [data-test-pay]').should.equal('none')
  })
})

describe('the stack of the code origin', () => {
  // The code origin comes from the first 10 frames of the stack. Each frame that the RUM core
  // adds between the handler and the capture can hide the handler: keep the same frame count.
  const origin = (name: string) => rum!.codeOrigin(name)

  it('keeps the handler in the stack of a fetch, an XHR and a route', async () => {
    globalThis.XMLHttpRequest = FakeXhr as unknown as typeof XMLHttpRequest
    rum = RumHarness.start()
    await rum.clickWith(payHandler, 4)
    await origin('click [data-test-pay]').should.match(/payHandler /)
    rum.rum.stop()
    rum = RumHarness.start()
    await rum.clickWith(function payXhr() {
      const request = new XMLHttpRequest()
      request.open('get', '/api/x')
      request.send()
    }, 4)
    await origin('click [data-test-pay]').should.match(/payXhr /)
    rum.rum.stop()
    rum = RumHarness.start()
    const routing = rum
    await rum.clickWith(function goRoute() {
      routing.rum.route('/next')
    }, 3)
    await origin('click [data-test-pay]').should.match(/goRoute /)
  })
})

describe('createRum with no document', () => {
  it('adds no visibilitychange listener to the global', async () => {
    await new RumHarness({ driver: 'none' })
      .listenersWithoutDocument()
      .should.eql(['click', 'submit', 'error', 'unhandledrejection', 'popstate', 'pagehide'])
  })
})

describe('XHR, navigation, submit and the default transport', () => {
  const fakeXhr = () => {
    globalThis.XMLHttpRequest = FakeXhr as unknown as typeof XMLHttpRequest
  }

  it('makes a span for each XHR, with traceparent for the allowed origins only', async () => {
    fakeXhr()
    rum = RumHarness.start()
    await rum.xhr('/api/cart', 200)
    await rum.xhr('https://cdn.other.test/x', 500)
    await rum.xhr('http://collector.test/v1/logs', 200)
    await rum
      .spanList()
      .should.eql(['POST /api/cart 3 root 0 200', 'POST cdn.other.test 3 root 2 500'])
  })

  it('sends traceparent on an XHR to the same origin', async () => {
    fakeXhr()
    rum = RumHarness.start()
    await rum.xhr('/api/cart', 200)
    await rum.xhrHeaders().should.eql(['traceparent'])
  })

  it('tells a listener the sizes, the headers and the answer of an XHR', async () => {
    fakeXhr()
    rum = RumHarness.start()
    rum.listenForRequests()
    await rum.xhr('/api/cart', 201, { 'X-Test': 'a' })
    await rum
      .signalList()
      .should.eql([
        'POST xhr 201 size=4/5 headers={"x-test":"a","traceparent":"00-00000000000000000000000000000001-0000000000000002-01"}/{"content-type":"text/plain","x-id":"7"}',
      ])
  })

  it('ends a fetch span as an error when the network refuses it', async () => {
    rum = RumHarness.start()
    await rum.fetchFails('/api/down')
    await rum.spanList().should.eql(['GET /api/down 3 root 2 -'])
  })

  it('sends a page view and a breadcrumb on popstate', async () => {
    rum = RumHarness.start()
    rum.listenForRequests()
    await rum.popState()
    await rum.throwError('boom')
    await rum.breadcrumbs().should.eql(['navigate /'])
    await rum
      .logList(['url.path'], 'page_view')
      .should.eql(['page_view url.path=/', 'page_view url.path=/'])
    await rum.signalList().should.eql(['navigation http://localhost:3000/'])
  })

  it('does not start a second interaction for the submit that follows a click', async () => {
    rum = RumHarness.start()
    await rum.click('<form><button data-test-save data-click>Save</button></form>')
    await rum.submit()
    await rum.spanList().should.eql(['click [data-test-save] 1 root 0 -'])
  })

  it('starts an interaction for a submit with no click before it', async () => {
    rum = RumHarness.start()
    document.body.innerHTML = '<form data-test-form></form>'
    await rum.submit()
    await rum.spanList().should.eql(['submit [data-test-form] 1 root 0 -'])
  })

  it('sends with fetch, and with sendBeacon when the page hides', async () => {
    rum = RumHarness.start({ transport: undefined as never })
    const harness = rum
    Object.defineProperty(window.navigator, 'sendBeacon', {
      configurable: true,
      value: (url: string) => harness.beacons.push(url),
    })
    harness.rum.flush()
    await harness.popState()
    await harness.pagehide()
    await harness
      .transports()
      .should.eql(['fetch http://collector.test/v1/logs', 'beacon http://collector.test/v1/logs'])
  })
})
