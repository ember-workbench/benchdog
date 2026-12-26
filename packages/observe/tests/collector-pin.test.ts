import { describe, expect, it } from 'vitest'

import { collectorConfig, re2Pattern } from '../src/index.js'
import type { CollectorOptions } from '../src/index.js'

const clickhouse = {
  endpoint: 'tcp://clickhouse:9000',
  database: 'bench',
  username: 'u',
  password: 'p',
}
const salt = '0123456789abcdef0123456789abcdef'

const events = {
  events: {
    'checkout.completed': {
      properties: {
        total: { type: 'number' as const },
        count: { type: 'integer' as const },
        ok: { type: 'boolean' as const },
        note: { type: 'null' as const },
        tags: { type: 'array' as const },
        meta: { type: 'object' as const },
        plan: { enum: ['free', 'pro', null, 3, true] },
        'a/b~c': { type: ['string' as const, 'boolean' as const] },
        loose: {},
      },
      required: ['order_id', 'total'],
    },
    'page.opened': {},
  },
}

const rich: CollectorOptions = {
  clickhouse,
  events,
  rules: {
    salt,
    redact: [
      { id: 'a', keys: ['password', 'a.b'], action: 'drop' },
      { id: 'b', keys: ['token'], action: 'hash' },
      { id: 'c', keys: ['secret'], action: 'mask' },
      { id: 'd', detect: ['email', 'card'], action: 'hash' },
      { id: 'e', pattern: '(?<=ORD-)[0-9]{6}', action: 'mask' },
      { id: 'f', pattern: 'x\\(y\\)', action: 'drop' },
      { id: 'g', detect: ['email'], action: 'drop' },
    ],
  },
  sampling: { keepPercent: 25, slowMs: 500 },
  otlp: {
    grpc: '127.0.0.1:1',
    http: '127.0.0.1:2',
    corsOrigins: ['https://a.example', 'https://b.example'],
  },
}

describe('the compiled Collector config is pinned', () => {
  it('compiles the plain options', () => {
    expect(collectorConfig({ clickhouse })).toMatchSnapshot()
  })

  it('compiles rules, events, sampling and receivers', () => {
    expect(collectorConfig(rich)).toMatchSnapshot()
    // The order of the keys is the order of the YAML file.
    expect(JSON.stringify(collectorConfig(rich))).toMatchSnapshot()
  })

  it('compiles the rules that have one kind of action', () => {
    const only = (redact: NonNullable<CollectorOptions['rules']>['redact']): CollectorOptions => ({
      clickhouse,
      rules: { salt, redact },
    })
    expect(collectorConfig(only([{ id: 'k', keys: ['x'], action: 'drop' }]))).toMatchSnapshot()
    expect(collectorConfig(only([{ id: 'k', keys: ['x'], action: 'mask' }]))).toMatchSnapshot()
    expect(collectorConfig(only([{ id: 'k', keys: ['x'], action: 'hash' }]))).toMatchSnapshot()
    expect(collectorConfig({ clickhouse, events: { events: {} } })).toMatchSnapshot()
  })

  it('writes the groups of a pattern with a lookaround, a class and an escape', () => {
    expect(re2Pattern('a(?=b)c(?<!d)[(?=x)]\\(?=e(f(g))h')).toBe('ac[(?=x)]\\(?=e(f(g))h')
    expect(re2Pattern('a(?<=[)]x)b')).toBe('ab')
    expect(re2Pattern('a(?=\\))b')).toBe('ab')
    expect(re2Pattern('a(?<=[))]x)b')).toBe('ab')
    expect(re2Pattern('a(?=b')).toBe('a')
  })

  it('has no key patterns in a processor of value rules only', () => {
    const only = (redact: NonNullable<CollectorOptions['rules']>['redact']) =>
      collectorConfig({ clickhouse, rules: { salt, redact } }).processors
    expect(only([{ id: 'p', pattern: 'x+', action: 'mask' }])['redaction/benchdog_mask']).toEqual({
      allow_all_keys: true,
      blocked_values: ['x+'],
      masking_string: expect.any(String),
      summary: 'silent',
    })
    expect(
      only([{ id: 'd', detect: ['email'], action: 'hash' }])['redaction/benchdog_hash'],
    ).toEqual({
      allow_all_keys: true,
      blocked_values: [expect.any(String)],
      hash_function: 'hmac-sha256',
      hmac_key: salt,
      summary: 'silent',
    })
  })

  it('has no value patterns in a processor of key rules only', () => {
    const only = (redact: NonNullable<CollectorOptions['rules']>['redact']) =>
      collectorConfig({ clickhouse, rules: { salt, redact } }).processors
    expect(only([{ id: 'k', keys: ['a'], action: 'mask' }])['redaction/benchdog_mask']).toEqual({
      allow_all_keys: true,
      blocked_key_patterns: [expect.any(String)],
      masking_string: expect.any(String),
      summary: 'silent',
    })
  })
})
