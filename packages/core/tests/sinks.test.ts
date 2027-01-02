import { describe, expect, it, vi } from 'vitest'

import {
  MemoryStore,
  auditCsv,
  csvCell,
  httpSink,
  slackSink,
  teamsSink,
  verifyWebhookSignature,
  webhookSink,
  withAuditSinks,
} from '../src/index.js'
import type { AuditEntry, AuditInput, AuditSink } from '../src/index.js'

const who: AuditInput = {
  actor: { id: 'user:7', name: 'Zoë' },
  source: 'dashboard',
  reason: 'Ramp, "carefully"',
}

const capture = () => {
  const calls: { url: string; init: RequestInit }[] = []
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    return new Response('ok')
  })
  return { calls, fetch }
}

describe('withAuditSinks', () => {
  it('sends each entry to each sink after the write', async () => {
    const seen: AuditEntry[] = []
    const sink: AuditSink = { send: async e => void seen.push(e) }
    const store = withAuditSinks(new MemoryStore(), [sink])
    const entry = await store.write('production', { kind: 'putFlag', flag: { key: 'a' } }, who)
    await store.flushSinks()
    expect(seen).toEqual([entry])
  })

  it('does not fail the write when a sink fails, and reports the error', async () => {
    const errors: unknown[] = []
    const store = withAuditSinks(
      new MemoryStore(),
      [{ send: async () => Promise.reject(new Error('down')) }],
      {
        onError: e => void errors.push(e),
      },
    )
    await expect(
      store.write('production', { kind: 'putFlag', flag: { key: 'a' } }, who),
    ).resolves.toMatchObject({ seq: 1 })
    await store.flushSinks()
    expect(errors).toHaveLength(1)
  })

  it('does not fail the write when a sink throws at once', async () => {
    const seen: AuditEntry[] = []
    const errors: unknown[] = []
    const broken: AuditSink = {
      send() {
        throw new Error('no url')
      },
    }
    const store = withAuditSinks(
      new MemoryStore(),
      [broken, { send: async e => void seen.push(e) }],
      { onError: e => void errors.push(e) },
    )
    const entry = await store.write('production', { kind: 'putFlag', flag: { key: 'a' } }, who)
    await store.flushSinks()
    expect(seen).toEqual([entry])
    expect(errors).toEqual([new Error('no url')])
  })
})

describe('webhookSink', () => {
  it('posts the entry with an HMAC-SHA256 signature that the receiver can check', async () => {
    const { calls, fetch } = capture()
    const store = withAuditSinks(new MemoryStore(), [
      webhookSink({ url: 'https://hooks.example/bd', secret: 's3cret', fetch }),
    ])
    await store.write('production', { kind: 'putFlag', flag: { key: 'a' } }, who)
    await store.flushSinks()
    const { url, init } = calls[0]!
    expect(url).toBe('https://hooks.example/bd')
    const headers = init.headers as Record<string, string>
    expect(headers['content-type']).toBe('application/json')
    const body = init.body as string
    expect(JSON.parse(body)).toMatchObject({ seq: 1, flag: 'a', action: 'flag.create' })
    expect(await verifyWebhookSignature(body, headers['x-benchdog-signature']!, 's3cret')).toBe(
      true,
    )
    expect(await verifyWebhookSignature(body, headers['x-benchdog-signature']!, 'wrong')).toBe(
      false,
    )
    expect(
      await verifyWebhookSignature(`${body} `, headers['x-benchdog-signature']!, 's3cret'),
    ).toBe(false)
  })
})

describe('chat sinks', () => {
  it('posts a short message to Slack', async () => {
    const { calls, fetch } = capture()
    await slackSink({ webhookUrl: 'https://hooks.slack.test/x', fetch }).send(sample())
    const body = JSON.parse(calls[0]!.init.body as string)
    expect(body.text).toBe('Zoë: flag.update new-checkout in production. Reason: Ramp to 50%')
  })

  it('posts a short message to Teams', async () => {
    const { calls, fetch } = capture()
    await teamsSink({ webhookUrl: 'https://teams.test/x', fetch }).send(sample())
    expect(JSON.parse(calls[0]!.init.body as string).text).toContain(
      'flag.update new-checkout in production',
    )
  })

  it('posts the raw entry to a log service', async () => {
    const { calls, fetch } = capture()
    await httpSink({ url: 'https://logs.test/in', headers: { 'dd-api-key': 'k' }, fetch }).send(
      sample(),
    )
    expect((calls[0]!.init.headers as Record<string, string>)['dd-api-key']).toBe('k')
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual(sample())
  })

  it('throws on a failed post, so withAuditSinks can report it', async () => {
    const fetch = vi.fn(async () => new Response('no', { status: 500 }))
    await expect(slackSink({ webhookUrl: 'https://x', fetch }).send(sample())).rejects.toThrow(
      /500/,
    )
  })
})

describe('auditCsv', () => {
  it('writes one row for each entry, with quotes where needed', () => {
    const csv = auditCsv([sample(), { ...sample(), seq: 3, reason: 'Say "hi", then\nleave' }])
    const lines = csv.split('\r\n')
    expect(lines[0]).toBe('seq,at,environment,flag,segment,action,actor,source,reason,hash')
    expect(lines[1]).toBe(
      '2,2026-12-01T12:00:00Z,production,new-checkout,,flag.update,Zoë,dashboard,Ramp to 50%,abc',
    )
    expect(lines[2]).toBe(
      '3,2026-12-01T12:00:00Z,production,new-checkout,,flag.update,Zoë,dashboard,"Say ""hi"", then\nleave",abc',
    )
  })

  it('puts a quote mark before a text that a spreadsheet reads as a formula', () => {
    const csv = auditCsv([
      {
        ...sample(),
        actor: { id: '@SUM(A1)' },
        reason: '=HYPERLINK("https://evil.example","Open")',
      },
    ])
    expect(csv.split('\r\n')[1]).toBe(
      `2,2026-12-01T12:00:00Z,production,new-checkout,,flag.update,'@SUM(A1),dashboard,"'=HYPERLINK(""https://evil.example"",""Open"")",abc`,
    )
  })
})

describe('csvCell', () => {
  it.each([
    ['=1+1', "'=1+1"],
    ['+1', "'+1"],
    ['-1', "'-1"],
    ['@SUM(A1)', "'@SUM(A1)"],
    ['\t=1', "'\t=1"],
    ['\r=1', `"'\r=1"`],
  ])('escapes the formula text %j', (text, expected) => {
    expect(csvCell(text)).toBe(expected)
  })

  it('keeps a number, an empty value and a sign inside a text', () => {
    expect([-1, 2, undefined, null, '', 'a=b', 'new-checkout'].map(csvCell)).toEqual([
      '-1',
      '2',
      '',
      '',
      '',
      'a=b',
      'new-checkout',
    ])
  })
})

function sample(): AuditEntry {
  return {
    seq: 2,
    at: '2026-12-01T12:00:00Z',
    environment: 'production',
    flag: 'new-checkout',
    action: 'flag.update',
    actor: { id: 'user:7', name: 'Zoë' },
    source: 'dashboard',
    reason: 'Ramp to 50%',
    before: null,
    after: null,
    prevHash: '0'.repeat(64),
    hash: 'abc',
  }
}
