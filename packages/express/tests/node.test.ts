import { createServer } from 'node:http'
import type { RequestListener } from 'node:http'
import { connect } from 'node:net'
import type { AddressInfo } from 'node:net'

import { contractOptions } from '@benchdog-ts/api-tests/fixture'
import express from 'express'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { benchdog, toNodeHandler } from '../src/index.js'

const closers: (() => Promise<void>)[] = []

const serve = (listener: RequestListener): Promise<number> =>
  new Promise(resolve => {
    const server = createServer(listener)
    closers.push(
      () =>
        new Promise(done => {
          server.closeAllConnections()
          server.close(() => done())
        }),
    )
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port))
  })

/** Sends raw bytes and gives the status line, because `fetch` refuses a bad URL itself. */
const raw = (port: number, text: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1', () => socket.write(text))
    socket.once('data', data => {
      resolve(data.toString().split('\r\n')[0]!)
      socket.destroy()
    })
    socket.once('error', reject)
  })

/** The Request that the handler gets for one HTTP request. */
const seen = async (url: string, init: RequestInit = {}) => {
  const got: { url: string; method: string; headers: Headers; body: string }[] = []
  const port = await serve(
    toNodeHandler(async request => {
      got.push({
        url: request.url,
        method: request.method,
        headers: request.headers,
        body: await request.text(),
      })
      return new Response(null, { status: 204 })
    }),
  )
  await fetch(`http://127.0.0.1:${port}${url}`, init)
  return { port, got: got[0]! }
}

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(closers.splice(0).map(close => close()))
})

describe('the request', () => {
  it('has the method, the path, the query and the headers', async () => {
    const { port, got } = await seen('/a/b?c=1', { headers: { 'x-one': '1' } })
    expect(got).toMatchObject({ url: `http://127.0.0.1:${port}/a/b?c=1`, method: 'GET', body: '' })
    expect(got.headers.get('x-one')).toBe('1')
  })

  it('has the first protocol of x-forwarded-proto', async () => {
    const { got } = await seen('/a', { headers: { 'x-forwarded-proto': 'https,http' } })
    expect(new URL(got.url).protocol).toBe('https:')
  })

  it('streams a body that no parser read', async () => {
    const { got } = await seen('/a', { method: 'POST', body: 'text' })
    expect(got).toMatchObject({ method: 'POST', body: 'text' })
  })

  it.each([
    ['text', express.text({ type: '*/*' })],
    ['json', express.json({ type: '*/*' })],
    ['bytes', express.raw({ type: '*/*' })],
  ])('has the body that a parser read: %s', async (_name, parser) => {
    const body = '{"a":"é"}'
    let got: { body: string; length: string | null } | undefined
    const app = express()
    app.use(parser)
    app.use(
      toNodeHandler(async request => {
        got = { length: request.headers.get('content-length'), body: await request.text() }
        return new Response('ok')
      }),
    )
    const port = await serve(app)
    await fetch(`http://127.0.0.1:${port}/`, { method: 'PUT', body })
    expect(got).toEqual({ body, length: null })
  })
})

describe('the response', () => {
  it('keeps each cookie', async () => {
    const headers = new Headers({ 'x-one': '1' })
    headers.append('set-cookie', 'a=1')
    headers.append('set-cookie', 'b=2')
    const port = await serve(toNodeHandler(async () => new Response('ok', { headers })))
    const response = await fetch(`http://127.0.0.1:${port}/`)
    expect(response.headers.getSetCookie()).toEqual(['a=1', 'b=2'])
    expect(response.headers.get('x-one')).toBe('1')
  })

  it('closes the connection when the body fails, and the server continues', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const failure = new Error('the body failed')
    const port = await serve(
      toNodeHandler(async request => {
        if (request.url.endsWith('/ok')) return new Response('ok')
        let sent = false
        return new Response(
          new ReadableStream({
            pull(controller) {
              if (sent) return controller.error(failure)
              sent = true
              controller.enqueue(new TextEncoder().encode('part'))
            },
          }),
        )
      }),
    )
    const broken = await fetch(`http://127.0.0.1:${port}/broken`)
    await expect(broken.text()).rejects.toThrow()
    expect(log).toHaveBeenCalledWith(failure)
    expect(await (await fetch(`http://127.0.0.1:${port}/ok`)).text()).toBe('ok')
  })

  it('cancels the body when the client goes away', async () => {
    const cancelled = vi.fn()
    const port = await serve(
      toNodeHandler(
        async () =>
          new Response(
            new ReadableStream({
              start: controller => controller.enqueue(new TextEncoder().encode('part')),
              cancel: cancelled,
            }),
          ),
      ),
    )
    const abort = new AbortController()
    const response = await fetch(`http://127.0.0.1:${port}/`, { signal: abort.signal })
    await response.body!.getReader().read()
    abort.abort()
    await vi.waitFor(() => expect(cancelled).toHaveBeenCalled())
  })
})

describe('an error', () => {
  it('gives 500 when the handler rejects', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const failure = new Error('no')
    const port = await serve(toNodeHandler(() => Promise.reject(failure)))
    expect((await fetch(`http://127.0.0.1:${port}/`)).status).toBe(500)
    expect(log).toHaveBeenCalledWith(failure)
  })

  it.each([
    ['a path that is no URL', 'GET // HTTP/1.1\r\nHost: a\r\n\r\n'],
    ['a host that is no URL', 'GET / HTTP/1.1\r\nHost: [\r\n\r\n'],
    ['a method that Request refuses', 'TRACE / HTTP/1.1\r\nHost: a\r\n\r\n'],
  ])('gives 500 for %s, and the server continues', async (_name, text) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const port = await serve(toNodeHandler(async () => new Response('ok')))
    expect(await raw(port, text)).toBe('HTTP/1.1 500 Internal Server Error')
    expect((await fetch(`http://127.0.0.1:${port}/`)).status).toBe(200)
  })

  it('goes to next() in Express', async () => {
    const app = express()
    app.use('/api', benchdog(contractOptions()))
    const errors: unknown[] = []
    app.use(((error, _req, res, _next) => {
      errors.push(error)
      res.status(418).end()
    }) as express.ErrorRequestHandler)
    const port = await serve(app)
    expect(await raw(port, 'GET /api/x HTTP/1.1\r\nHost: [\r\n\r\n')).toContain('418')
    expect(errors).toHaveLength(1)
  })
})
