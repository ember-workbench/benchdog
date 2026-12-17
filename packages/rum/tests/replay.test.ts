import '@harnessed-ts/should/register'

import { ComponentHarness, Harness, testId } from '@harnessed-ts/core'
import type { EnvConfig, Selector } from '@harnessed-ts/core'
import { createConsent } from '@benchdog-ts/client'
import type { Consent } from '@benchdog-ts/client'
import { record } from '@rrweb/record'
import { afterEach, describe, it } from 'vitest'

import { createRum } from '../src/index.js'
import type { Rum } from '../src/index.js'
import type { ObserveRules } from '@benchdog-ts/core'
import { SignalDetector, maskOptions, startReplay } from '../src/replay.js'
import type {
  ConsolePluginOptions,
  RecordFn,
  RecordOptions,
  Replay,
  ReplayOptions,
} from '../src/replay.js'

type Attr = { key: string; value: Record<string, unknown> }
type Rr = { type: number; timestamp: number; data?: { tag?: string; payload?: unknown } }
interface Log {
  eventName?: string
  body?: { stringValue?: string }
  attributes: Attr[]
}

const value = (attrs: Attr[], key: string) => {
  const v = attrs.find(a => a.key === key)?.value
  return v ? String(Object.values(v)[0]) : '-'
}

const storage = () => {
  const map = new Map<string, string>()
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  }
}

// One tab: the page loads of the tests share the session storage, so they share a session.
const tab = storage()

const consentTo = (replay: boolean): Consent => {
  const c = createConsent({
    storage: storage(),
    session: tab,
    gtag: null,
    gpc: false,
    random: () => 'anon-1',
    fetch: async () => new Response(null),
  })
  void c.choose({ analytics: true, replay, marketing: false })
  return c
}

/** A RUM core and a replay in jsdom, with a fake rrweb that the test drives, as a harness. */
class ReplayHarness extends ComponentHarness {
  static create(replayConsent = true, rules: ObserveRules = {}): ReplayHarness {
    const harness = new ReplayHarness({ driver: 'none' })
    harness.consent = consentTo(replayConsent)
    let n = 0
    // The page's fetch: POST /orders fails with 402, and the Collector answers 200.
    window.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input)
      if (url.startsWith('http://collector.test')) return new Response(null, { status: 200 })
      return new Response(JSON.stringify({ error: 'card_declined', card: '4242 4242 4242 4242' }), {
        status: 402,
        headers: {
          'content-type': 'application/json',
          'x-request-id': 'r-1',
          'content-length': '58',
        },
      })
    }) as typeof fetch
    harness.rum = createRum({
      endpoint: 'http://collector.test',
      service: 'shop',
      environment: 'production',
      release: '2026.12.4',
      rules,
      consent: harness.consent,
      transport: (_path, body) => void harness.sent.push(JSON.parse(body)),
      random: bytes => (++n).toString(16).padStart(bytes * 2, '0'),
      observe: () => undefined,
      flushIntervalMs: 0,
    })
    return harness
  }

  rum!: Rum
  consent!: Consent
  replay: Replay | null = null
  sent: Record<string, unknown>[] = []
  options: RecordOptions | null = null
  plugin: ConsolePluginOptions | null = null
  stopped = false
  clock = 1_000_000

  private fake: RecordFn = options => {
    this.options = options
    return () => void (this.stopped = true)
  }

  /** Starts the replay: `started <id> page <n>`, or `not started`. */
  async start(sample = 0.05, extra: Partial<ReplayOptions> = {}): Promise<string> {
    this.replay = await startReplay(this.rum, {
      record: this.fake,
      consolePlugin: options => {
        this.plugin = options
        return { name: 'rrweb/console@1' }
      },
      random: () => sample,
      sampleRate: 0.1,
      sampleBy: 'page',
      chunkMs: 60_000,
      id: 'replay-1',
      unmask: ['[data-test-price]'],
      now: () => this.clock,
      observeResources: () => () => undefined,
      ...extra,
    })
    return this.replay ? `started ${this.replay.id} page ${this.replay.pageLoad}` : 'not started'
  }

  /** The options that the replay gave the console plugin, or `none`. */
  async consolePlugin(): Promise<ConsolePluginOptions | 'none'> {
    return this.plugin ?? 'none'
  }

  /** rrweb emits events. */
  async emit(...events: unknown[]): Promise<void> {
    for (const e of events) this.options!.emit(e)
  }

  /** The console plugin records a call: an rrweb plugin event with the arguments as JSON text. */
  async log(level: string, ...args: unknown[]): Promise<void> {
    this.options!.emit({
      type: 6,
      timestamp: this.clock,
      data: {
        plugin: 'rrweb/console@1',
        payload: { level, trace: [], payload: args.map(a => JSON.stringify(a)) },
      },
    })
  }

  /** Moves the clock of the replay. */
  async wait(ms: number): Promise<void> {
    this.clock += ms
  }

  async flush(): Promise<void> {
    // The redaction is async: let it end, then send.
    await new Promise(resolve => setTimeout(resolve, 0))
    this.replay?.flush()
    this.rum.flush()
  }

  /** The rrweb events of the chunks (not the Benchdog events), as `<replay id> <seq> <JSON>`. */
  async chunks(): Promise<string[]> {
    return this.replayLogs().map(
      l =>
        `${value(l.attributes, 'benchdog.replay.id')} ${value(l.attributes, 'benchdog.replay.seq')} ${JSON.stringify(
          (JSON.parse(l.body?.stringValue ?? '[]') as Rr[]).filter(
            e => !(e.type === 5 && e.data?.tag === 'benchdog'),
          ),
        )}`,
    )
  }

  /** The Benchdog events of all chunks, each as `<kind> <JSON of the other fields>`. */
  async benchdogEvents(kind?: string): Promise<string[]> {
    return this.replayLogs()
      .flatMap(l => JSON.parse(l.body?.stringValue ?? '[]') as Rr[])
      .filter(e => e.type === 5 && e.data?.tag === 'benchdog')
      .map(e => e.data!.payload as { kind: string })
      .filter(p => !kind || p.kind === kind)
      .map(({ kind: k, ...rest }) => `${k} ${JSON.stringify(rest)}`)
  }

  /** The first Benchdog event of a kind, as {@link benchdogEvents} gives it, or `''`. */
  async firstEvent(kind: string): Promise<string> {
    return (await this.benchdogEvents(kind))[0] ?? ''
  }

  /** The Benchdog events, but not the kinds given. */
  async benchdogEventsBut(...kinds: string[]): Promise<string[]> {
    return (await this.benchdogEvents()).filter(e => !kinds.includes(e.split(' ')[0]!))
  }

  /** The console records of all chunks as `<level> <arguments>`. */
  async consoleRecords(): Promise<string[]> {
    return this.replayLogs()
      .flatMap(l => JSON.parse(l.body?.stringValue ?? '[]') as Rr[])
      .filter(e => e.type === 6)
      .map(e => {
        const p = e.data!.payload as { level: string; payload: string[] }
        return `${p.level} ${p.payload.join(' ')}`
      })
  }

  /** The summary attributes of each chunk: `<seq> <key>=<value> ...` for the keys given. */
  async chunkAttributes(...keys: string[]): Promise<string[]> {
    return this.replayLogs().map(
      l =>
        `${value(l.attributes, 'benchdog.replay.seq')} ${keys.map(k => `${k.replace('benchdog.replay.', '')}=${value(l.attributes, k)}`).join(' ')}`,
    )
  }

  /** Sends a request with `fetch` in the page. */
  async request(url: string, init: RequestInit = {}): Promise<number> {
    const response = await window.fetch(url, init)
    await response.text()
    return response.status
  }

  /**
   * The request events as `<method> <url> <status> <initiator> <detail> ids=<yes|no>
   * req=<header names> res=<header names> body=<request body>|<response body>`.
   */
  async requests(): Promise<string[]> {
    const events = await this.benchdogPayloads('request')
    return events.map(
      e =>
        `${String(e.method)} ${String(e.url)} ${String(e.status)} ${String(e.initiator)} ${String(e.detail)} ids=${e.traceId && e.spanId ? 'yes' : 'no'} req=${Object.keys((e.requestHeaders ?? {}) as object).join(',') || '-'} res=${Object.keys((e.responseHeaders ?? {}) as object).join(',') || '-'} body=${String(e.requestBody ?? '-')}|${String(e.responseBody ?? '-')}`,
    )
  }

  /** The document request events as `<url> <initiator> trace=<id> span=<id> noTrace=<reason>`. */
  async documentRequests(): Promise<string[]> {
    const events = await this.benchdogPayloads('request')
    return events
      .filter(e => e.initiator === 'document')
      .map(
        e =>
          `${String(e.url)} ${String(e.initiator)} trace=${String(e.traceId ?? '-')} span=${String(e.spanId ?? '-')} noTrace=${String(e.noTrace ?? '-')}`,
      )
  }

  async firstRequest(): Promise<string> {
    return (await this.requests())[0] ?? ''
  }

  /** The length of each console argument, and if it ends with the cut mark. */
  async consoleArgumentSizes(): Promise<string[]> {
    return this.replayLogs()
      .flatMap(l => JSON.parse(l.body?.stringValue ?? '[]') as Rr[])
      .filter(e => e.type === 6)
      .flatMap(e => (e.data!.payload as { payload: string[] }).payload)
      .map(a => `${a.length}${a.endsWith('… (cut)') ? ' cut' : ''}`)
  }

  /** The number of console records in all chunks. */
  async consoleCount(): Promise<number> {
    return (await this.consoleRecords()).length
  }

  /** Clicks an element `times` times, `gap` ms apart on the clock of the replay. */
  async clickMany(selector: string, times: number, gap: number): Promise<void> {
    const element = document.body.querySelector<HTMLElement>(selector)!
    for (let i = 0; i < times; i++) {
      if (i) this.clock += gap
      element.click()
    }
  }

  async setPage(html: string): Promise<void> {
    document.body.innerHTML = html
  }

  async sessionId(): Promise<string> {
    return this.rum.session()
  }

  private async benchdogPayloads(kind: string): Promise<Record<string, unknown>[]> {
    return this.replayLogs()
      .flatMap(l => JSON.parse(l.body?.stringValue ?? '[]') as Rr[])
      .filter(e => e.type === 5 && e.data?.tag === 'benchdog')
      .map(e => e.data!.payload as Record<string, unknown>)
      .filter(p => p.kind === kind)
  }

  private replayLogs(): Log[] {
    return this.logs().filter(l => l.eventName === 'benchdog.replay')
  }

  /** The replay attributes of the spans, and of the error logs. */
  async replayIds(): Promise<string[]> {
    const spans = this.sent.flatMap(b =>
      ((b.resourceSpans ?? []) as { scopeSpans: { spans: { attributes: Attr[] }[] }[] }[]).flatMap(
        r => r.scopeSpans.flatMap(s => s.spans),
      ),
    )
    return [
      ...spans.map(
        s =>
          `span ${value(s.attributes, 'benchdog.replay')} ${value(s.attributes, 'benchdog.replay.id')}`,
      ),
      ...this.logs()
        .filter(l => value(l.attributes, 'benchdog.kind') === 'error')
        .map(l => `error ${value(l.attributes, 'benchdog.replay.id')}`),
    ]
  }

  async click(): Promise<void> {
    document.body.innerHTML = '<button data-test-pay data-click>Pay</button>'
    document.body.querySelector<HTMLElement>('[data-click]')!.click()
    await new Promise(resolve => setTimeout(resolve, 1100))
  }

  async throwError(): Promise<void> {
    window.dispatchEvent(new ErrorEvent('error', { error: new TypeError('No user') }))
    await this.rum.settled()
  }

  async revokeReplay(): Promise<void> {
    await this.consent.choose({ analytics: true, replay: false, marketing: false })
  }

  async isStopped(): Promise<boolean> {
    return this.stopped
  }

  async pagehide(): Promise<void> {
    globalThis.dispatchEvent(new Event('pagehide'))
  }

  /** Puts a fake `PerformanceObserver` in place. It records the types and the disconnect. */
  observer: FakeObserver | undefined
  async fakePerformanceObserver(): Promise<void> {
    globalThis.PerformanceObserver = class extends FakeObserver {
      constructor(callback: PerformanceObserverCallback) {
        super(callback)
        ReplayHarness.current!.observer = this
      }
    } as unknown as typeof PerformanceObserver
    ReplayHarness.current = this
  }
  static current: ReplayHarness | undefined

  /** The resource entries that the fake observer sends to the replay. */
  async observe(...names: string[]): Promise<void> {
    this.observer!.report(
      names.map(
        name =>
          ({
            name,
            initiatorType: 'img',
            startTime: 5,
            duration: 10,
            encodedBodySize: 99,
          }) as unknown as PerformanceEntry,
      ),
    )
  }

  /** The types that the fake observer watches, and `disconnected` after the stop. */
  async observerState(): Promise<string> {
    const o = this.observer
    return o ? `${o.types.join(',')}${o.disconnected ? ' disconnected' : ''}` : 'none'
  }

  private logs(): Log[] {
    return this.sent.flatMap(b =>
      ((b.resourceLogs ?? []) as { scopeLogs: { logRecords: Log[] }[] }[]).flatMap(r =>
        r.scopeLogs.flatMap(s => s.logRecords),
      ),
    )
  }
}
Harness({ host: testId('benchdog-replay') as Selector })(
  ReplayHarness as abstract new (env: EnvConfig, parentScope?: readonly Selector[]) => unknown,
  undefined as never,
)

/** The masks on a page, with real rrweb in jsdom, as a harness. */
class MaskHarness extends ComponentHarness {
  static create(): MaskHarness {
    return new MaskHarness({ driver: 'none' })
  }

  /** The texts and the input values of the full snapshot of the page, in document order. */
  async snapshotTexts(html: string, unmask: string[]): Promise<string[]> {
    document.body.innerHTML = html
    const events: { type: number; data: { node?: unknown } }[] = []
    const stop = record({
      emit: event => void events.push(event as { type: number; data: { node?: unknown } }),
      ...maskOptions(unmask),
    })
    stop?.()
    const texts: string[] = []
    const walk = (node: {
      type?: number
      textContent?: string
      attributes?: { value?: string }
      childNodes?: unknown[]
    }) => {
      if (node.type === 3 && node.textContent?.trim()) texts.push(node.textContent.trim())
      if (node.attributes?.value !== undefined) texts.push(`value=${node.attributes.value}`)
      for (const child of node.childNodes ?? []) walk(child as typeof node)
    }
    // Type 2 is the full snapshot.
    walk(events.find(e => e.type === 2)!.data.node as Parameters<typeof walk>[0])
    return texts
  }
}
Harness({ host: testId('benchdog-replay-masks') as Selector })(
  MaskHarness as abstract new (env: EnvConfig, parentScope?: readonly Selector[]) => unknown,
  undefined as never,
)

/** A `PerformanceObserver` that does not measure: the test sends the entries. */
class FakeObserver {
  types: string[] = []
  disconnected = false
  constructor(private readonly callback: PerformanceObserverCallback) {}
  observe(options: { type: string }): void {
    this.types.push(options.type)
  }
  disconnect(): void {
    this.disconnected = true
  }
  report(entries: PerformanceEntry[]): void {
    this.callback({ getEntries: () => entries } as PerformanceObserverEntryList, this as never)
  }
}

const realObserver = globalThis.PerformanceObserver
let h: ReplayHarness | undefined
afterEach(() => {
  globalThis.PerformanceObserver = realObserver
  localStorage.clear()
  h?.replay?.stop()
  h?.rum.stop()
  h = undefined
  document.body.innerHTML = ''
})

describe('startReplay', () => {
  it('does not start, and loads nothing, with no replay consent or out of the sample', async () => {
    h = ReplayHarness.create(false)
    await h.start().should.equal('not started')
    h.rum.stop()
    h = ReplayHarness.create(true)
    await h.start(0.5).should.equal('not started')
  })

  it('sends the rrweb events in chunks, in order, through the RUM core', async () => {
    h = ReplayHarness.create()
    await h.start().should.equal('started replay-1 page 1')
    await h.emit({ type: 4 }, { type: 2 })
    await h.flush()
    await h.emit({ type: 3 })
    await h.flush()
    await h.chunks().should.eql(['replay-1 0 [{"type":4},{"type":2}]', 'replay-1 1 [{"type":3}]'])
  })

  it('puts the replay id on the spans and the errors, so the Collector keeps their traces', async () => {
    h = ReplayHarness.create()
    await h.start()
    await h.click()
    await h.throwError()
    await h.flush()
    await h.replayIds().should.eql(['span true replay-1', 'error replay-1'])
  })

  it('stops, drops the events and sends one stop event when the user takes back consent', async () => {
    h = ReplayHarness.create()
    await h.start()
    await h.emit({ type: 2 })
    await h.revokeReplay()
    await h.flush()
    await h.chunks().should.eql(['replay-1 0 []'])
    await h.benchdogEvents().should.eql(['stop {"reason":"consent"}'])
    await h.isStopped().should.be.true()
  })

  it('samples by session: each page load of a sampled session records, with its number', async () => {
    h = ReplayHarness.create()
    await h
      .start(0.99, { sampleBy: 'session', sampleRate: 1 })
      .should.equal('started replay-1 page 1')
    h.replay?.stop()
    h.rum.stop()
    const session = await h.sessionId()
    h = ReplayHarness.create()
    await h.sessionId().should.equal(session)
    await h
      .start(0.99, { sampleBy: 'session', sampleRate: 1 })
      .should.equal('started replay-1 page 2')
    h.replay?.stop()
    h.rum.stop()
    // A rate of 0 records no session, whatever the random number is.
    h = ReplayHarness.create()
    await h.start(0, { sampleBy: 'session', sampleRate: 0 }).should.equal('not started')
  })

  it('writes a meta event and the summary attributes on each chunk', async () => {
    localStorage.clear()
    h = ReplayHarness.create()
    await h.start()
    await h.emit({ type: 4, timestamp: 1 }, { type: 2, timestamp: 2 })
    await h.flush()
    await h
      .firstEvent('meta')
      .should.match(
        /^meta \{"sessionId":"[^"]+","pageLoad":1,"userAgent":"[^"]*jsdom[^"]*","release":"2026.12.4"/,
      )
    await h
      .chunkAttributes('benchdog.replay.page', 'benchdog.replay.url', 'benchdog.replay.errors')
      .should.eql(['0 page=1 url=http://localhost:3000/ errors=0'])
  })
})

describe('the meta event (FR-11)', () => {
  it('has the OS version of the client hints, because the user agent freezes it', async () => {
    Object.defineProperty(navigator, 'userAgentData', {
      configurable: true,
      value: { getHighEntropyValues: async () => ({ platformVersion: '15.1.0' }) },
    })
    try {
      h = ReplayHarness.create()
      await h.start()
      await h.flush()
      await h.firstEvent('meta').should.match(/"platformVersion":"15.1.0"/)
    } finally {
      Reflect.deleteProperty(navigator, 'userAgentData')
    }
  })
})

describe('console capture (FR-7, NFR-2)', () => {
  it('records the console levels of the capture rules, with the limits of NFR-2', async () => {
    h = ReplayHarness.create()
    await h.start()
    await h.consolePlugin().should.eql({
      level: ['log', 'info', 'warn', 'error'],
      lengthThreshold: Number.MAX_SAFE_INTEGER,
      stringifyOptions: { stringLengthLimit: 5000, numOfKeysLimit: 50, depthOfLimit: 4 },
    })
  })

  it('records no console with console: []', async () => {
    h = ReplayHarness.create()
    await h.start(0.05, { capture: { console: [] } })
    await h.consolePlugin().should.equal('none')
  })

  it('redacts each argument with the Observe rules before the chunk leaves the page', async () => {
    h = ReplayHarness.create(true, {
      redact: [{ id: 'people', detect: ['email'], action: 'mask' }],
    })
    await h.start()
    await h.log('info', '[checkout] submit', { email: 'ana@example.com' })
    await h.flush()
    await h.consoleRecords().should.eql(['info "[checkout] submit" {"email":"[REDACTED]"}'])
  })

  it('cuts an argument at 5,000 characters', async () => {
    h = ReplayHarness.create()
    await h.start()
    await h.log('log', 'x'.repeat(2_000_000))
    await h.flush()
    await h.consoleArgumentSizes().should.eql(['5007 cut'])
  })

  it('sends the first 1,000 records, and the count of the others', async () => {
    h = ReplayHarness.create()
    await h.start()
    for (let i = 0; i < 1003; i++) await h.log('log', i)
    await new Promise(resolve => setTimeout(resolve, 0))
    h.replay?.stop()
    h.rum.flush()
    await h.consoleCount().should.equal(1000)
    await h.benchdogEvents('console-dropped').should.eql(['console-dropped {"count":3}'])
    await h.chunkAttributes('benchdog.replay.console_dropped').should.eql(['0 console_dropped=3'])
    h.replay = null
  })
})

describe('network capture (FR-8, NFR-3)', () => {
  it('records the summary of each request, with no headers and no body off the allow list', async () => {
    h = ReplayHarness.create()
    await h.start()
    await h
      .request('/orders', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"sku":"oak-desk"}',
      })
      .should.equal(402)
    await h.flush()
    await h
      .requests()
      .should.eql([
        'POST http://localhost:3000/orders 402 fetch not-allowed ids=yes req=- res=- body=-|-',
      ])
  })

  it('records the allowed headers and the redacted bodies on the allow list, never a denied header', async () => {
    h = ReplayHarness.create(true, { redact: [{ id: 'cards', detect: ['card'], action: 'mask' }] })
    await h.start(0.05, {
      capture: {
        networkAllow: ['http://localhost:3000/orders'],
        headers: ['content-type', 'cookie', 'x-request-id'],
        bodies: true,
      },
    })
    await h.request('/orders', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: 'sid=1' },
      body: '{"card":"4242 4242 4242 4242"}',
    })
    await h.request('/account', { method: 'GET' })
    await h.flush()
    await h
      .requests()
      .should.eql([
        'POST http://localhost:3000/orders 402 fetch recorded ids=yes req=content-type res=content-type,x-request-id body={"card":"[REDACTED]"}|{"error":"card_declined","card":"[REDACTED]"}',
        'GET http://localhost:3000/account 402 fetch not-allowed ids=yes req=- res=- body=-|-',
      ])
  })

  it('records the type and size of a Blob body, not its content', async () => {
    h = ReplayHarness.create()
    await h.start(0.05, { capture: { networkAllow: ['http://localhost:3000'], bodies: true } })
    await h.request('/upload', { method: 'POST', body: new Blob(['abc']) })
    await h.flush()
    await h
      .firstRequest()
      .should.match(
        /^POST http:\/\/localhost:3000\/upload 402 fetch recorded ids=yes req=- res=- body=\[Blob 3 bytes\]\|/,
      )
  })

  it('redacts the query of a URL, and never records its own requests to the Collector', async () => {
    h = ReplayHarness.create(true, {
      redact: [{ id: 'people', detect: ['email'], action: 'mask' }],
    })
    await h.start()
    await h.request('/search?q=ana%40example.com&page=2')
    await h.request('http://collector.test/v1/logs', { method: 'POST', body: '{}' })
    await h.flush()
    await h
      .requests()
      .should.eql([
        'GET http://localhost:3000/search?q=%5BREDACTED%5D&page=2 402 fetch not-allowed ids=yes req=- res=- body=-|-',
      ])
  })
})

describe('other resources and the tab (FR-8, edge cases)', () => {
  it('writes a request event for each resource of Resource Timing, but not fetch, XHR or the Collector', async () => {
    h = ReplayHarness.create()
    let report: ((entries: PerformanceResourceTiming[]) => void) | undefined
    await h.start(0.05, {
      observeResources: r => {
        report = r
        return () => undefined
      },
    })
    const entry = (name: string, initiatorType: string) =>
      ({
        name,
        initiatorType,
        startTime: 10,
        duration: 25,
        encodedBodySize: 1200,
        responseStatus: 200,
      }) as unknown as PerformanceResourceTiming
    report!([
      entry('http://localhost:3000/assets/app.js', 'script'),
      entry('http://localhost:3000/assets/app.css', 'link'),
      entry('http://localhost:3000/api/cart', 'fetch'),
      entry('http://collector.test/v1/logs', 'other'),
    ])
    await h.flush()
    await h
      .requests()
      .should.eql([
        'GET http://localhost:3000/assets/app.js 200 script not-allowed ids=no req=- res=- body=-|-',
        'GET http://localhost:3000/assets/app.css 200 css not-allowed ids=no req=- res=- body=-|-',
      ])
  })

  it('puts the trace of the Server-Timing traceparent on the document request, or the reason that it has none (FR-8)', async () => {
    h = ReplayHarness.create()
    let report: ((entries: PerformanceResourceTiming[]) => void) | undefined
    await h.start(0.05, {
      observeResources: r => {
        report = r
        return () => undefined
      },
    })
    const trace = '4bf92f3577b34da6a3ce929d0e0e4736'
    const document = (name: string, serverTiming: { name: string; description: string }[]) =>
      ({
        name,
        initiatorType: 'navigation',
        startTime: 0,
        duration: 300,
        encodedBodySize: 5000,
        responseStatus: 200,
        serverTiming,
      }) as unknown as PerformanceResourceTiming
    report!([
      document('http://localhost:3000/checkout', [
        { name: 'traceparent', description: `00-${trace}-00f067aa0ba902b7-01` },
      ]),
      document('http://localhost:3000/orders', []),
    ])
    await h.flush()
    await h
      .documentRequests()
      .should.eql([
        `http://localhost:3000/checkout document trace=${trace} span=00f067aa0ba902b7 noTrace=-`,
        'http://localhost:3000/orders document trace=- span=- noTrace=the server sent no Server-Timing',
      ])
  })

  it('writes a visibility event when the tab is hidden or shown', async () => {
    h = ReplayHarness.create()
    await h.start()
    document.dispatchEvent(new Event('visibilitychange'))
    await h.flush()
    await h.benchdogEvents('visibility').should.eql(['visibility {"hidden":false}'])
  })
})

describe('Benchdog events of the RUM core (FR-6)', () => {
  it('writes the interaction, the error, the navigation, the state change and the flag check', async () => {
    h = ReplayHarness.create()
    await h.start()
    await h.click()
    await h.throwError()
    h.rum.route('/checkout', '/cart')()
    h.rum.flagChecked('new-checkout', 'two-step')
    let listener: ((m: { configuration: string[] }) => void) | undefined
    h.rum.watchMachine('checkout', {
      configuration: ['idle'],
      subscribe(l) {
        listener = l
        return () => undefined
      },
    })
    listener!({ configuration: ['paying.failed'] })
    await h.flush()
    await h
      .benchdogEventsBut('meta', 'visibility')
      .should.eql([
        `interaction {"action":"click","selector":"[data-test-pay]","traceId":"${'0'.repeat(31)}1","spanId":"${'0'.repeat(15)}2"}`,
        `error {"type":"TypeError","message":"No user"}`,
        'navigation {"url":"http://localhost:3000/","route":"/checkout"}',
        'flag {"key":"new-checkout","value":"two-step","variation":"two-step"}',
        'state {"machine":"checkout","from":"idle","to":"paying.failed"}',
      ])
  })
})

describe('frustration signals (FR-12)', () => {
  it('writes one rage click for 5 clicks on one element in 1.4 s, and counts it on the chunk', async () => {
    h = ReplayHarness.create()
    await h.start()
    await h.setPage('<button data-test-place-order>Place order</button>')
    await h.clickMany('[data-test-place-order]', 5, 350)
    await h.wait(2100)
    await h.flush()
    await h
      .benchdogEvents('signal')
      .should.eql([
        'signal {"signal":"rage","selector":"[data-test-place-order]","count":5,"time":1000000}',
      ])
    await h.chunkAttributes('benchdog.replay.rage_clicks').should.eql(['0 rage_clicks=1'])
  })

  it('writes no signal for clicks in data-benchdog-ignore-clicks', async () => {
    h = ReplayHarness.create()
    await h.start()
    await h.setPage('<div data-benchdog-ignore-clicks><button data-test-x>X</button></div>')
    await h.clickMany('[data-test-x]', 6, 150)
    await h.wait(8000)
    await h.flush()
    await h.benchdogEvents('signal').should.eql([])
  })
})

describe('maskOptions (OBSERVE.md section 5), with rrweb', () => {
  it('masks all text and inputs, except the unmask list and data-benchdog-unmask', async () => {
    await MaskHarness.create()
      .snapshotTexts(
        [
          '<p>Joe Gaudet</p>',
          '<span data-test-price>$42.00</span>',
          '<div data-benchdog-unmask>Free shipping <b data-benchdog-mask>for Joe</b></div>',
          '<input value="joe@example.com">',
          '<input data-test-price value="12">',
          '<input type="password" data-benchdog-unmask value="secret">',
        ].join(''),
        ['[data-test-price]'],
      )
      .should.eql([
        '*** ******',
        '$42.00',
        'Free shipping',
        '*** ***',
        'value=***************',
        'value=12',
        'value=******',
      ])
  })
})

/** A {@link SignalDetector} on a page, with a clock that the test moves, as a harness. */
class DetectorHarness extends ComponentHarness {
  static create(html: string): DetectorHarness {
    const harness = new DetectorHarness({ driver: 'none' })
    document.body.innerHTML = html
    harness.detector = new SignalDetector(s =>
      harness.found.push(`${s.signal} ${s.selector} ${s.count} @${s.time}`),
    )
    return harness
  }

  detector!: SignalDetector
  found: string[] = []
  now = 0

  async click(selector: string, at: number): Promise<void> {
    this.now = at
    this.detector.click(at, document.querySelector(selector))
  }

  async change(at: number): Promise<void> {
    this.detector.change(at)
  }

  async error(at: number): Promise<void> {
    this.detector.error(at)
  }

  /** The signals that the detector reported up to `at`. */
  async signalsAt(at: number): Promise<string[]> {
    this.detector.check(at)
    return this.found
  }
}
Harness({ host: testId('benchdog-signal-detector') as Selector })(
  DetectorHarness as abstract new (env: EnvConfig, parentScope?: readonly Selector[]) => unknown,
  undefined as never,
)

describe('SignalDetector (OBSERVE.md section 8.3)', () => {
  it('reports a dead click on a button that changes nothing for 7 s, one time', async () => {
    const d = DetectorHarness.create('<button data-test-save>Save</button>')
    await d.click('[data-test-save]', 1000)
    await d.signalsAt(7999).should.eql([])
    await d.signalsAt(8000).should.eql(['dead [data-test-save] 1 @1000'])
    await d.signalsAt(9000).should.eql(['dead [data-test-save] 1 @1000'])
  })

  it('reports no dead click on text, or after a change', async () => {
    const d = DetectorHarness.create('<p data-test-note>Note</p><a href="#x" data-test-link>x</a>')
    await d.click('[data-test-note]', 0)
    await d.click('[data-test-link]', 100)
    await d.change(200)
    await d.signalsAt(20_000).should.eql([])
  })

  it('reports an error click when an error comes in 1 s', async () => {
    const d = DetectorHarness.create('<button data-test-pay>Pay</button>')
    await d.click('[data-test-pay]', 0)
    await d.change(10)
    await d.error(900)
    await d.signalsAt(1500).should.eql(['error [data-test-pay] 1 @0'])
  })

  it('reports no rage click for 4 clicks in 2 s', async () => {
    const d = DetectorHarness.create('<button data-test-pay>Pay</button>')
    for (const at of [0, 600, 1300, 2000]) {
      await d.click('[data-test-pay]', at)
      await d.change(at + 5)
    }
    await d.signalsAt(10_000).should.eql([])
  })
})

describe('the page hide, the default Resource Timing and the signals option', () => {
  it('sends the events that wait when the page hides', async () => {
    h = ReplayHarness.create()
    await h.start()
    await h.emit({ type: 2, timestamp: 1 })
    await h.pagehide()
    await h.chunks().should.eql(['replay-1 0 [{"type":2,"timestamp":1}]'])
  })

  it('observes the resources and the navigation with a PerformanceObserver by default', async () => {
    h = ReplayHarness.create()
    await h.fakePerformanceObserver()
    await h.start(0.05, { observeResources: undefined })
    await h.observe('http://localhost:3000/logo.png')
    await h.observerState().should.equal('resource,navigation')
    await h.flush()
    await h
      .requests()
      .should.eql([
        'GET http://localhost:3000/logo.png 200 img not-allowed ids=no req=- res=- body=-|-',
      ])
    h.replay?.stop()
    await h.observerState().should.equal('resource,navigation disconnected')
  })

  it('writes no frustration signal with signals: false', async () => {
    h = ReplayHarness.create()
    await h.start(0.05, { signals: false })
    await h.setPage('<button data-test-place-order>Place order</button>')
    await h.clickMany('[data-test-place-order]', 5, 350)
    await h.wait(2100)
    await h.flush()
    await h.benchdogEvents('signal').should.eql([])
  })
})
