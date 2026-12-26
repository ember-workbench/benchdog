import { defineFlags } from '@benchdog-ts/core'
import type { ClientPayload } from '@benchdog-ts/core'
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest'

import { createClient, readPayload } from '../src/index.js'

const flags = defineFlags({
  'new-checkout': { type: 'boolean' },
  theme: { type: 'string', variations: ['classic', 'ocean'] },
})

const payload = (values: Record<string, unknown>): ClientPayload => ({
  environment: 'production',
  generatedAt: '2026-12-01T00:00:00Z',
  flags: Object.fromEntries(
    Object.entries(values).map(([k, v]) => [k, { value: v as never, variation: String(v) }]),
  ),
})

class FakeEventSource {
  static last: FakeEventSource | undefined
  listeners = new Map<string, () => void>()
  closed = false
  constructor(readonly url: string) {
    FakeEventSource.last = this
  }
  addEventListener(type: string, listener: () => void) {
    this.listeners.set(type, listener)
  }
  close() {
    this.closed = true
  }
  emit(type: string) {
    this.listeners.get(type)?.()
  }
}

afterEach(() => {
  document.body.innerHTML = ''
  localStorage.clear()
})

describe('createClient', () => {
  it('reads values from a payload', () => {
    const client = createClient({
      flags,
      payload: payload({ 'new-checkout': true, theme: 'ocean' }),
    })
    expect(client.enabled('new-checkout')).toBe(true)
    expect(client.value('theme', 'classic')).toBe('ocean')
    expectTypeOf(client.value('theme', 'classic')).toEqualTypeOf<'classic' | 'ocean'>()
  })

  it('gives the default for a flag that is not in the payload', () => {
    const client = createClient({ flags, payload: payload({}) })
    expect(client.enabled('new-checkout')).toBe(false)
    expect(client.value('theme', 'classic')).toBe('classic')
  })

  it('refuses unknown keys at compile time', () => {
    const client = createClient({ flags, payload: payload({}) })
    // @ts-expect-error: not a declared flag
    client.enabled('new-chekout')
  })

  it('fetches the payload when it has none', async () => {
    const fetch = vi.fn(async () => Response.json(payload({ 'new-checkout': true })))
    const client = createClient({ flags, baseUrl: '/bd/api', environment: 'production', fetch })
    await client.ready()
    expect(fetch).toHaveBeenCalledWith('/bd/api/client?env=production', {
      credentials: 'same-origin',
    })
    expect(client.enabled('new-checkout')).toBe(true)
  })

  it('fetches again and tells subscribers after a change event', async () => {
    let on = false
    const fetch = vi.fn(async () => Response.json(payload({ 'new-checkout': on })))
    const client = createClient({ flags, fetch, live: true, EventSource: FakeEventSource })
    await client.ready()
    const seen: boolean[] = []
    client.subscribe(() => seen.push(client.enabled('new-checkout')))
    expect(FakeEventSource.last!.url).toBe('/benchdog/api/stream')

    on = true
    FakeEventSource.last!.emit('change')
    await client.settled()
    expect(seen).toEqual([true])
    client.close()
    expect(FakeEventSource.last!.closed).toBe(true)
  })

  it('opens no stream when live is not set', async () => {
    FakeEventSource.last = undefined
    const fetch = vi.fn(async () => Response.json(payload({ 'new-checkout': true })))
    const client = createClient({ flags, fetch, EventSource: FakeEventSource })
    await client.ready()
    expect(FakeEventSource.last).toBeUndefined()
  })

  it('keeps the last values when a fetch fails', async () => {
    let fail = false
    const fetch = vi.fn(async () =>
      fail ? new Response('', { status: 500 }) : Response.json(payload({ 'new-checkout': true })),
    )
    const client = createClient({ flags, fetch })
    await client.ready()
    fail = true
    await expect(client.refresh()).rejects.toThrow(/500/)
    expect(client.enabled('new-checkout')).toBe(true)
  })

  it('lets an override win, and keeps it in localStorage when asked', () => {
    const client = createClient({
      flags,
      payload: payload({ 'new-checkout': false }),
      persistOverrides: true,
    })
    client.override('new-checkout', true)
    expect(client.enabled('new-checkout')).toBe(true)
    expect(client.overrides()).toEqual({ 'new-checkout': true })

    const again = createClient({
      flags,
      payload: payload({ 'new-checkout': false }),
      persistOverrides: true,
    })
    expect(again.enabled('new-checkout')).toBe(true)
    again.clearOverrides()
    expect(again.enabled('new-checkout')).toBe(false)
    expect(localStorage.getItem('benchdog:overrides')).toBeNull()
  })

  it('tells subscribers about an override', () => {
    const client = createClient({ flags, payload: payload({}) })
    const fn = vi.fn()
    client.subscribe(fn)
    client.override('theme', 'ocean')
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('works when localStorage throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    const client = createClient({
      flags,
      payload: payload({ 'new-checkout': true }),
      persistOverrides: true,
    })
    expect(client.enabled('new-checkout')).toBe(true)
    vi.restoreAllMocks()
  })
})

describe('readPayload', () => {
  it('reads the payload from a script tag', () => {
    document.body.innerHTML = `<script type="application/json" id="benchdog-payload">${JSON.stringify(payload({ a: true }))}</script>`
    expect(readPayload()?.flags.a?.value).toBe(true)
  })

  it('gives undefined when there is no tag', () => {
    expect(readPayload()).toBeUndefined()
  })
})
