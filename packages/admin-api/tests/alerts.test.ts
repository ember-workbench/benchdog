import type { AlertChannel } from '@benchdog-ts/core'
import { describe, expect, it } from 'vitest'

import { alertText, channelProblem, deliver, ruleProblem } from '../src/alerts.js'

const good = {
  name: 'R',
  conditions: [{ kind: 'issue.new' }],
  windowMinutes: 60,
  channels: ['ops'],
  enabled: true,
}
const rule = (patch: Record<string, unknown>, id = 'r1') =>
  ruleProblem({ ...good, ...patch }, id, ['ops'])
const condition = (c: unknown) => rule({ conditions: [c] })

describe('ruleProblem', () => {
  it('accepts a good rule', () => {
    expect(rule({})).toBeNull()
    expect(rule({ windowMinutes: 1 })).toBeNull()
    expect(rule({ windowMinutes: 1440 })).toBeNull()
  })

  it('checks the id, the name, the conditions, the window, the channels and enabled', () => {
    const idText = 'The id must be 1 to 64 lowercase letters, digits, _ and -'
    expect(rule({}, 'Bad')).toBe(idText)
    expect(rule({}, '')).toBe(idText)
    expect(rule({}, 'a'.repeat(65))).toBe(idText)
    expect(rule({}, 'a'.repeat(64))).toBeNull()
    expect(ruleProblem(undefined, 'r', [])).toBe('"name" is required')
    expect(rule({ name: ' ' })).toBe('"name" is required')
    expect(rule({ name: 3 })).toBe('"name" is required')
    expect(rule({ conditions: [] })).toBe('A rule needs one condition or more')
    expect(rule({ conditions: 'x' })).toBe('A rule needs one condition or more')
    const window = '"windowMinutes" must be a whole number from 1 to 1440'
    for (const w of [0, 1441, 1.5, '60', undefined]) expect(rule({ windowMinutes: w })).toBe(window)
    expect(rule({ channels: [] })).toBe('A rule needs one channel or more')
    expect(rule({ channels: 'ops' })).toBe('A rule needs one channel or more')
    expect(rule({ channels: ['ops', 'zz'] })).toBe('No channel "zz"')
    expect(rule({ enabled: 'yes' })).toBe('"enabled" must be true or false')
  })

  it('reports the first problem of a condition, and treats a null condition as a bad kind', () => {
    const kind =
      'Each condition needs a kind: issue.new, issue.regressed, errors, latency, vital or guardrail'
    expect(condition(null)).toBe(kind)
    expect(condition({ kind: 'nope' })).toBe(kind)
    expect(rule({ conditions: [{ kind: 'guardrail' }, { kind: 'x' }] })).toBe(kind)
    expect(condition({ kind: 'issue.regressed' })).toBeNull()
    expect(condition({ kind: 'guardrail' })).toBeNull()
  })

  it('checks an errors condition', () => {
    const text = 'An errors condition needs a threshold of 0 or more'
    expect(condition({ kind: 'errors', threshold: 0 })).toBeNull()
    for (const t of [-1, '1', NaN, Infinity, undefined])
      expect(condition({ kind: 'errors', threshold: t })).toBe(text)
  })

  it('checks a latency condition', () => {
    expect(condition({ kind: 'latency', thresholdMs: 0 })).toBeNull()
    expect(condition({ kind: 'latency', span: 'GET /', thresholdMs: 5 })).toBeNull()
    expect(condition({ kind: 'latency', thresholdMs: -1 })).toBe(
      'A latency condition needs thresholdMs of 0 or more',
    )
    const span = 'The span name of a latency condition must be text'
    expect(condition({ kind: 'latency', span: '', thresholdMs: 1 })).toBe(span)
    expect(condition({ kind: 'latency', span: 4, thresholdMs: 1 })).toBe(span)
    expect(condition({ kind: 'latency', span: 4, thresholdMs: -1 })).toBe(span)
  })

  it('checks a vital condition', () => {
    for (const name of ['LCP', 'CLS', 'INP'])
      expect(condition({ kind: 'vital', name, threshold: 1 })).toBeNull()
    expect(condition({ kind: 'vital', name: 'FID', threshold: 1 })).toBe(
      'A vital condition needs the vital LCP, CLS or INP',
    )
    expect(condition({ kind: 'vital', name: 'LCP', threshold: -1 })).toBe(
      'A vital condition needs a threshold of 0 or more',
    )
  })
})

describe('channelProblem', () => {
  const problem = (c: unknown, canEmail = true) => channelProblem(c, canEmail)

  it('needs a name', () => {
    expect(problem(undefined)).toBe('"name" is required')
    expect(problem({ name: ' ', kind: 'slack' })).toBe('"name" is required')
  })

  it('checks an email channel', () => {
    expect(problem({ name: 'M', kind: 'email', target: 'a@b.co' })).toBeNull()
    expect(problem({ name: 'M', kind: 'email', target: 'a@b.co' }, false)).toBe(
      'This backend cannot send email. Give createAdminApi a sendEmail function',
    )
    const text = 'The target of an email channel is an email address'
    expect(problem({ name: 'M', kind: 'email', target: 'nope' })).toBe(text)
    expect(problem({ name: 'M', kind: 'email', target: 3 })).toBe(text)
  })

  it('checks the kind and the URL of a slack or webhook channel', () => {
    expect(problem({ name: 'S', kind: 'slack', target: 'https://x.test/h' })).toBeNull()
    expect(problem({ name: 'W', kind: 'webhook', target: 'http://x.test/h' }, false)).toBeNull()
    expect(problem({ name: 'S', kind: 'sms', target: 'https://x.test' })).toBe(
      '"kind" must be slack, email or webhook',
    )
    expect(problem({ name: 'S', target: 'https://x.test' })).toBe(
      '"kind" must be slack, email or webhook',
    )
    expect(problem({ name: 'S', kind: 'slack', target: 'ftp://x.test' })).toBe(
      'The target of a slack channel is an http or https URL',
    )
    expect(problem({ name: 'W', kind: 'webhook', target: 'not a url' })).toBe(
      'The target of a webhook channel is an http or https URL',
    )
  })
})

describe('deliver', () => {
  const lines = [
    { signal: 's', message: 'm1' },
    { signal: 't', message: 'm2' },
  ]
  const rule = { id: 'r', name: 'Rule' }
  const channel = (c: Partial<AlertChannel>): AlertChannel => ({
    id: 'c',
    name: 'C',
    kind: 'webhook',
    target: 'https://hooks.example/secret-path',
    ...c,
  })
  const recorder = (response: Response | Error = new Response('ok')) => {
    const calls: { url: string; init: RequestInit }[] = []
    return {
      calls,
      fetch: async (url: string, init: RequestInit) => {
        calls.push({ url, init })
        if (response instanceof Error) throw response
        return response
      },
    }
  }

  it('writes the text of an alert', () => {
    expect(alertText(rule, 'production', lines)).toBe(
      'Benchdog alert "Rule" in production:\n- m1\n- m2',
    )
  })

  it('posts the text to Slack', async () => {
    const r = recorder()
    await deliver(
      channel({ kind: 'slack' }),
      { rule, environment: 'production', lines },
      { fetch: r.fetch },
    )
    expect(r.calls).toHaveLength(1)
    expect(r.calls[0]!.url).toBe('https://hooks.example/secret-path')
    expect(r.calls[0]!.init.method).toBe('POST')
    expect(r.calls[0]!.init.headers).toEqual({ 'content-type': 'application/json' })
    expect(JSON.parse(r.calls[0]!.init.body as string)).toEqual({
      text: 'Benchdog alert "Rule" in production:\n- m1\n- m2',
    })
  })

  it('posts the alerts to a webhook, signed when it has a secret', async () => {
    const plain = recorder()
    await deliver(channel({}), { rule, environment: 'production', lines }, { fetch: plain.fetch })
    const body = JSON.parse(plain.calls[0]!.init.body as string)
    expect(body).toMatchObject({ rule, environment: 'production', alerts: lines })
    expect(typeof body.at).toBe('string')
    expect(plain.calls[0]!.init.headers).toEqual({ 'content-type': 'application/json' })
    const signed = recorder()
    await deliver(
      channel({ secret: 'k' }),
      { rule, environment: 'production', lines },
      { fetch: signed.fetch },
    )
    const headers = signed.calls[0]!.init.headers as Record<string, string>
    expect(headers['x-benchdog-signature']).toMatch(/^[\w=:+/-]+$/)
    const slackSigned = recorder()
    await deliver(
      channel({ kind: 'slack', secret: 'k' }),
      { rule, environment: 'production', lines },
      {
        fetch: slackSigned.fetch,
      },
    )
    expect(slackSigned.calls[0]!.init.headers).toEqual({ 'content-type': 'application/json' })
  })

  it('sends an email, and refuses when the host cannot', async () => {
    const sent: unknown[] = []
    const email = channel({ kind: 'email', target: 'ops@x.test' })
    await deliver(
      email,
      { rule, environment: 'production', lines },
      {
        fetch: recorder().fetch,
        sendEmail: async e => void sent.push(e),
      },
    )
    expect(sent).toEqual([
      {
        to: 'ops@x.test',
        subject: 'Benchdog alert: Rule',
        text: 'Benchdog alert "Rule" in production:\n- m1\n- m2',
      },
    ])
    await expect(
      deliver(email, { rule, environment: 'production', lines }, { fetch: recorder().fetch }),
    ).rejects.toThrow('This backend cannot send email')
  })

  it('throws a readable error with the masked target when the post fails', async () => {
    const down = recorder(new Error('boom'))
    const error = await deliver(
      channel({}),
      { rule, environment: 'production', lines },
      {
        fetch: down.fetch,
      },
    ).catch((e: Error) => e)
    expect((error as Error).message).toMatch(/ did not answer: boom$/)
    expect((error as Error).message).not.toContain('secret-path')
    expect(((error as Error).cause as Error).message).toBe('boom')
    const bad = recorder(new Response('no', { status: 503 }))
    const status = await deliver(
      channel({}),
      { rule, environment: 'production', lines },
      {
        fetch: bad.fetch,
      },
    ).catch((e: Error) => e)
    expect((status as Error).message).toMatch(/ answered 503$/)
    expect((status as Error).message).not.toContain('secret-path')
  })
})
