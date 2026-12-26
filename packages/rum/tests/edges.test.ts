import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createRum } from '../src/index.js'
import type { Rum, RumOptions, RumRequest, RumSignal } from '../src/index.js'
import { startReplay } from '../src/replay.js'
import type { RecordOptions, ReplayOptions } from '../src/replay.js'

const realFetch = globalThis.fetch
const realXhr = globalThis.XMLHttpRequest
const realSubtle = Object.getOwnPropertyDescriptor(globalThis.crypto, 'subtle')
let rum: Rum | undefined

/** The fetch of the page: the RUM core puts its own function around it. */
let pageFetch: ReturnType<typeof vi.fn<typeof fetch>>

const start = (options: Partial<RumOptions> = {}): Rum =>
  (rum = createRum({
    endpoint: 'http://collector.test',
    service: 'shop',
    environment: 'test',
    observe: () => undefined,
    flushIntervalMs: 0,
    ...options,
  }))

/** The requests that the core tells a listener. */
const requestsOf = (core: Rum, detail = false): RumRequest[] => {
  const list: RumRequest[] = []
  core.listen(
    signal => void (signal.kind === 'request' && list.push(signal)),
    () => detail,
  )
  return list
}

beforeEach(() => {
  pageFetch = vi.fn<typeof fetch>(async () => new Response('{}'))
  globalThis.fetch = pageFetch
})
afterEach(() => {
  rum?.stop()
  rum = undefined
  vi.useRealTimers()
  vi.unstubAllGlobals()
  globalThis.fetch = realFetch
  globalThis.XMLHttpRequest = realXhr
  Reflect.deleteProperty(window.navigator, 'sendBeacon')
  if (realSubtle) Object.defineProperty(globalThis.crypto, 'subtle', realSubtle)
  else Reflect.deleteProperty(globalThis.crypto, 'subtle')
  history.replaceState(null, '', '/')
})

describe('the report of an error', () => {
  it('does not reject on a page with no crypto.subtle (http)', async () => {
    Object.defineProperty(globalThis.crypto, 'subtle', { configurable: true, value: undefined })
    const core = start()
    core.error(new Error('x'))
    await expect(core.settled()).resolves.toBeUndefined()
  })
})

describe('the default transport', () => {
  /** The init of each request to the Collector. */
  const posts = () =>
    pageFetch.mock.calls
      .filter(([url]) => String(url).startsWith('http://collector.test'))
      .map(([, init]) => init!)

  it('uses keepalive only for a body that the browser accepts with it', async () => {
    const core = start({ transport: undefined as never })
    core.flush()
    core.replayChunk('r', 0, ['é'.repeat(40_000)])
    core.flush()
    const [small, large] = posts()
    expect([small!.keepalive, large!.keepalive]).toEqual([true, false])
    expect((large!.body as Blob).type).toBe('application/json')
    expect((large!.body as Blob).size).toBeGreaterThan(65_536)
  })

  it('sends with fetch when the browser refuses the beacon', async () => {
    const beacon = vi.fn(() => false)
    Object.defineProperty(window.navigator, 'sendBeacon', { configurable: true, value: beacon })
    start({ transport: undefined as never })
    window.dispatchEvent(new Event('pagehide'))
    expect(beacon).toHaveBeenCalledTimes(1)
    expect(posts()).toHaveLength(1)
  })
})

describe('fetch', () => {
  it('names a relative URL as the browser reads it, from the URL of the page', async () => {
    history.replaceState(null, '', '/shop/cart')
    const seen = requestsOf(start())
    await fetch('items.json')
    expect(new URL(seen[0]!.url).pathname).toBe('/shop/items.json')
  })

  it('links a relative URL to the server trace in a context with no document (a worker)', async () => {
    vi.stubGlobal('document', undefined)
    const seen = requestsOf(start())
    await fetch('/api/items')
    expect(seen[0]!.url).toBe(`${location.origin}/api/items`)
    const headers = new Headers(pageFetch.mock.calls[0]![1]!.headers)
    expect(headers.get('traceparent')).toContain(seen[0]!.traceId)
  })

  it.each([
    ['URL', () => fetch('http://[')],
    ['header', () => fetch('/a', { headers: { 'a b': 'c' } })],
  ])('rejects for a bad %s, and does not throw', async (_name, call) => {
    start()
    let promise: Promise<Response> | undefined
    expect(() => (promise = call())).not.toThrow()
    await expect(promise).rejects.toThrow(TypeError)
  })

  it('gives the listener the headers and a copy of the body, only with detail', async () => {
    pageFetch.mockImplementation(
      async () => new Response('text', { headers: { 'x-a': '1', 'content-length': '4' } }),
    )
    const core = start()
    const plain = requestsOf(core)
    await fetch('/a')
    expect(plain[0]).toMatchObject({ responseSize: 4, status: 200 })
    expect(plain[0]!.responseBody).toBeUndefined()
    const full = requestsOf(core, true)
    const response = await fetch('/a')
    expect(await response.text()).toBe('text')
    expect(await full[0]!.responseBody!()).toBe('text')
    expect(full[0]!.responseHeaders).toMatchObject({ 'x-a': '1' })
  })
})

describe('XMLHttpRequest', () => {
  it('tells one request for each send() of one object', () => {
    class Xhr extends EventTarget {
      responseType = ''
      responseText = ''
      status = 200
      open(): void {}
      setRequestHeader(): void {}
      send(): void {
        this.dispatchEvent(new Event('loadend'))
      }
    }
    globalThis.XMLHttpRequest = Xhr as unknown as typeof XMLHttpRequest
    const seen = requestsOf(start())
    const xhr = new XMLHttpRequest()
    for (const path of ['/a', '/b']) {
      xhr.open('GET', path)
      xhr.send()
    }
    expect(seen.map(r => new URL(r.url).pathname)).toEqual(['/a', '/b'])
  })
})

describe('stop', () => {
  it('removes each listener of the core and of the replay', async () => {
    const live = new Set<string>()
    const spies = [window, document].flatMap(target => [
      vi.spyOn(target, 'addEventListener').mockImplementation((type, _f, capture) => {
        live.add(`${type} ${String(capture ?? false)}`)
      }),
      vi.spyOn(target, 'removeEventListener').mockImplementation((type, _f, capture) => {
        live.delete(`${type} ${String(capture ?? false)}`)
      }),
    ])
    const core = start()
    const { replay } = await replayOf(core)
    expect([...live].sort()).toEqual([
      'click true',
      'error false',
      'pagehide false',
      'popstate false',
      'scroll true',
      'submit true',
      'unhandledrejection false',
      'visibilitychange false',
    ])
    replay.stop()
    core.stop()
    expect([...live]).toEqual([])
    for (const spy of spies) spy.mockRestore()
  })
})

/** A replay with a recorder that the test drives. */
async function replayOf(core: Rum, options: ReplayOptions = {}) {
  let recorder: RecordOptions | undefined
  const replay = await startReplay(core, {
    sampleRate: 1,
    chunkMs: 60_000,
    signals: false,
    record: o => {
      recorder = o
      return () => undefined
    },
    consolePlugin: () => ({}),
    observeResources: () => () => undefined,
    ...options,
  })
  return { replay: replay!, emit: (event: unknown) => recorder!.emit(event) }
}

describe('a replay', () => {
  /** The kinds of the Benchdog events, and the types of the others, of all chunks. */
  const recorded = (chunks: ReturnType<typeof vi.spyOn>) =>
    (chunks.mock.calls as unknown[][])
      .flatMap(call => call[2] as { type: number; data?: { payload?: { kind: string } } }[])
      .map(e => e.data?.payload?.kind ?? e.type)
  const signal = (core: Rum, value: Partial<RumSignal>) =>
    listeners.get(core)!.forEach(l => l(value as RumSignal))
  const listeners = new Map<Rum, ((s: RumSignal) => void)[]>()
  /** A core whose signals the test sends. */
  const driven = () => {
    const core = start()
    listeners.set(core, [])
    vi.spyOn(core, 'listen').mockImplementation(l => {
      listeners.get(core)!.push(l)
      return () => undefined
    })
    return { core, chunks: vi.spyOn(core, 'replayChunk') }
  }

  it('sends the events that wait for the redaction, and the stop event, after stop()', async () => {
    const { core, chunks } = driven()
    const { replay, emit } = await replayOf(core)
    signal(core, { kind: 'error', type: 'Error', message: 'x' })
    emit({ type: 3 })
    replay.stop()
    await vi.waitFor(() => expect(recorded(chunks)).toEqual(['meta', 'error', 3, 'stop']))
  })

  it('does not wait more than 5 s for a response body that does not end', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { core, chunks } = driven()
    const { replay, emit } = await replayOf(core, {
      capture: { networkAllow: [location.origin], bodies: true },
    })
    signal(core, {
      kind: 'request',
      method: 'GET',
      url: `${location.origin}/events`,
      status: 200,
      start: 0,
      duration: 1,
      requestSize: 0,
      responseSize: 0,
      initiator: 'fetch',
      traceId: '1',
      spanId: '2',
      responseBody: () => new Promise(() => undefined),
    })
    emit({ type: 3 })
    await vi.advanceTimersByTimeAsync(5000)
    replay.flush()
    expect(recorded(chunks)).toEqual(['meta', 'request', 3])
  })
})
