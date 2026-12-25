import { contractOptions } from '@benchdog-ts/api-tests/fixture'
import * as adminApi from '@benchdog-ts/admin-api'
import Fastify from 'fastify'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { benchdog } from '../src/index.js'

vi.mock('@benchdog-ts/admin-api', { spy: true })

afterEach(() => {
  vi.resetAllMocks()
})

/** An app whose admin API is `handler`. */
const appWith = async (handler: (request: Request) => Promise<Response>) => {
  vi.mocked(adminApi.createAdminApi).mockReturnValue(handler)
  const app = Fastify()
  await app.register(benchdog, { ...contractOptions(), prefix: '/api' })
  return app
}

describe('benchdog', () => {
  it('gives the prefix to the admin API as the base path', async () => {
    const app = await appWith(async () => new Response(null))
    await app.ready()
    expect(vi.mocked(adminApi.createAdminApi).mock.calls[0]![0].basePath).toBe('/api')
  })

  it('gives the method, the URL, the headers and the body to the admin API', async () => {
    const seen: unknown[] = []
    const app = await appWith(async request => {
      seen.push([request.method, request.url, request.headers.get('x-one'), await request.text()])
      return new Response(null, { status: 204 })
    })
    const headers = { host: 'a.test', 'x-one': '1' }
    await app.inject({ method: 'GET', url: '/api/x?y=1', headers })
    await app.inject({ method: 'PUT', url: '/api/x', headers, payload: '{"a":1}' })
    await app.inject({ method: 'PUT', url: '/api/x', headers })
    expect(seen).toEqual([
      ['GET', 'http://a.test/api/x?y=1', '1', ''],
      ['PUT', 'http://a.test/api/x', '1', '{"a":1}'],
      ['PUT', 'http://a.test/api/x', '1', ''],
    ])
  })

  it('gives each value of a repeated header to the admin API', async () => {
    let seen: string | null = null
    const app = await appWith(async request => {
      seen = request.headers.get('set-cookie')
      return new Response(null)
    })
    await app.inject({ url: '/api/x', headers: { 'set-cookie': ['a=1', 'b=2'] } })
    expect(seen).toBe('a=1, b=2')
  })

  it('sends the status, the headers, each cookie and the body', async () => {
    const headers = new Headers({ 'x-one': '1' })
    headers.append('set-cookie', 'a=1')
    headers.append('set-cookie', 'b=2')
    const app = await appWith(async () => new Response('text', { status: 201, headers }))
    const response = await app.inject('/api/x')
    expect(response).toMatchObject({ statusCode: 201, body: 'text' })
    expect(response.headers).toMatchObject({ 'x-one': '1', 'set-cookie': ['a=1', 'b=2'] })
  })

  it('sends a response with no body', async () => {
    const app = await appWith(async () => new Response(null, { status: 204 }))
    expect(await app.inject('/api/x')).toMatchObject({ statusCode: 204, body: '' })
  })
})
