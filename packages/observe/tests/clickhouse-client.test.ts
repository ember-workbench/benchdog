import { describe, expect, it } from 'vitest'

import { ClickHouseClient } from '../src/index.js'
import type { ClickHouseOptions } from '../src/index.js'

/** A client on a fake `fetch`: it records the URL and the headers of each request. */
function fake(options: Partial<ClickHouseOptions>, status = 200, text = '{"a":1}\n{"a":2}\n') {
  const sent: { url: URL; headers: Record<string, string>; body: string }[] = []
  const fetch = (async (url: URL, init: RequestInit) => {
    sent.push({ url, headers: init.headers as Record<string, string>, body: String(init.body) })
    return new Response(text, { status })
  }) as unknown as typeof globalThis.fetch
  return { sent, client: new ClickHouseClient({ url: 'http://localhost:8123', fetch, ...options }) }
}

describe('the ClickHouse client', () => {
  it('sends no user or password when there are none', async () => {
    const { client, sent } = fake({})
    await client.exec('SELECT 1')
    expect(sent[0]?.headers).toEqual({ 'content-type': 'text/plain; charset=utf-8' })
  })

  it('reads the user and the password of the URL, and does not send them in the URL', async () => {
    const { client, sent } = fake({ url: 'http://us%40er:p%3Ass@db.example:8123/' })
    await client.exec('SELECT 1')
    expect(sent[0]?.headers['x-clickhouse-user']).toBe('us@er')
    expect(sent[0]?.headers['x-clickhouse-key']).toBe('p:ss')
    expect(sent[0]?.url.username).toBe('')
    expect(sent[0]?.url.password).toBe('')
  })

  it('prefers the user and the password of the options', async () => {
    const { client, sent } = fake({
      url: 'http://a:b@db.example:8123/',
      username: 'u',
      password: 'p',
    })
    await client.exec('SELECT 1')
    expect(sent[0]?.headers).toMatchObject({ 'x-clickhouse-user': 'u', 'x-clickhouse-key': 'p' })
  })

  it('sends only a user, or only a password', async () => {
    const user = fake({ username: 'u' })
    await user.client.exec('SELECT 1')
    expect(user.sent[0]?.headers['x-clickhouse-key']).toBeUndefined()
    const password = fake({ password: 'p' })
    await password.client.exec('SELECT 1')
    expect(password.sent[0]?.headers['x-clickhouse-user']).toBeUndefined()
  })

  it('binds the parameters, and reads the rows of a query', async () => {
    const { client, sent } = fake({})
    const rows = await client.query<{ a: number }>('SELECT {n:UInt8}', { n: 5, s: 'x y' })
    expect(rows).toEqual([{ a: 1 }, { a: 2 }])
    expect(sent[0]?.url.searchParams.get('param_n')).toBe('5')
    expect(sent[0]?.url.searchParams.get('param_s')).toBe('x y')
    expect(sent[0]?.body).toBe('SELECT {n:UInt8}\nFORMAT JSONEachRow')
  })

  it('inserts the rows as JSON lines', async () => {
    const { client, sent } = fake({ database: 'bench' })
    await client.insert('t', [{ a: 1 }, { b: 'x' }])
    expect(sent[0]?.body).toBe('INSERT INTO bench.t FORMAT JSONEachRow\n{"a":1}\n{"b":"x"}')
  })

  it('throws the text of an error answer', async () => {
    const { client } = fake({}, 500, ' Code: 62. Syntax error \n')
    await expect(client.exec('SELEC')).rejects.toThrow('ClickHouse: Code: 62. Syntax error')
  })

  it('refuses a database name that is not a plain identifier', () => {
    expect(() => new ClickHouseClient({ url: 'http://x', database: 'a;b' })).toThrow(
      'The database name "a;b" is not a plain identifier',
    )
    expect(new ClickHouseClient({ url: 'http://x' }).database).toBe('benchdog')
  })
})
