import type { FlagSet } from '@benchdog-ts/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  readAggregateRange,
  readChoice,
  readExperiment,
  readLogsQuery,
  readRange,
  readReplayQuery,
  readRules,
  readTraceQuery,
} from '../src/observe-input.js'
import { Problem } from '../src/problem.js'

const url = (qs: string) => new URL(`http://x/?${qs}`)
const DAY = 86_400_000
const NOW = Date.parse('2026-12-10T00:00:00.000Z')

/** The Problem that `fn` throws: its status, its code and its message. */
const problemOf = (fn: () => unknown) => {
  try {
    fn()
  } catch (e) {
    expect(e).toBeInstanceOf(Problem)
    const p = e as Problem
    return `${p.status} ${p.code} ${p.message}`
  }
  return 'no problem'
}
const invalid = (message: string) => `422 INVALID ${message}`

describe('readRange', () => {
  it('gives the range as ISO times', () => {
    expect(readRange(url('from=2026-12-01T00:00:00Z&to=2026-12-02T00:00:00Z'))).toEqual({
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-02T00:00:00.000Z',
    })
  })

  it('refuses a missing, bad, empty or too long range', () => {
    expect(problemOf(() => readRange(url('from=2026-12-01T00:00:00Z')))).toBe(
      invalid('"from" and "to" are required (ISO 8601 times)'),
    )
    expect(problemOf(() => readRange(url('to=2026-12-01T00:00:00Z')))).toBe(
      invalid('"from" and "to" are required (ISO 8601 times)'),
    )
    expect(problemOf(() => readRange(url('from=x&to=2026-12-01T00:00:00Z')))).toBe(
      invalid('"from" and "to" must be ISO 8601 times'),
    )
    expect(problemOf(() => readRange(url('from=2026-12-01T00:00:00Z&to=y')))).toBe(
      invalid('"from" and "to" must be ISO 8601 times'),
    )
    const same = 'from=2026-12-01T00:00:00Z&to=2026-12-01T00:00:00Z'
    expect(problemOf(() => readRange(url(same)))).toBe(invalid('"from" must be before "to"'))
    expect(
      problemOf(() => readRange(url('from=2026-12-02T00:00:00Z&to=2026-12-01T00:00:00Z'))),
    ).toBe(invalid('"from" must be before "to"'))
    const from = Date.parse('2026-01-01T00:00:00Z')
    const iso = (ms: number) => new Date(ms).toISOString()
    expect(() => readRange(url(`from=${iso(from)}&to=${iso(from + 400 * DAY)}`))).not.toThrow()
    expect(
      problemOf(() => readRange(url(`from=${iso(from)}&to=${iso(from + 400 * DAY + 1)}`))),
    ).toBe(invalid('The time range must be 400 days or less'))
  })
})

describe('readAggregateRange', () => {
  it('allows 7 days, and refuses more', () => {
    const from = '2026-12-01T00:00:00.000Z'
    expect(readAggregateRange(url(`from=${from}&to=2026-12-08T00:00:00.000Z`))).toEqual({
      from,
      to: '2026-12-08T00:00:00.000Z',
    })
    expect(
      problemOf(() => readAggregateRange(url(`from=${from}&to=2026-12-08T00:00:00.001Z`))),
    ).toBe(invalid('The time range must be 7 days or less'))
    expect(problemOf(() => readAggregateRange(url('')))).toBe(
      invalid('"from" and "to" are required (ISO 8601 times)'),
    )
  })
})

describe('readReplayQuery', () => {
  beforeEach(() => void vi.useFakeTimers().setSystemTime(NOW))
  afterEach(() => void vi.useRealTimers())
  const last = (days: number) => ({
    from: new Date(NOW - days * DAY).toISOString(),
    to: new Date(NOW + 1).toISOString(),
  })

  it('uses 7 days by default, and 1, 7 or 30 days', () => {
    expect(readReplayQuery(url(''))).toEqual(last(7))
    expect(readReplayQuery(url('days=1'))).toEqual(last(1))
    expect(readReplayQuery(url('days=30'))).toEqual(last(30))
    for (const days of ['2', 'x', '0'])
      expect(problemOf(() => readReplayQuery(url(`days=${days}`)))).toBe(
        invalid('"days" must be 1, 7 or 30'),
      )
  })

  it('reads the range when from or to is there, and ignores days', () => {
    expect(
      readReplayQuery(url('from=2026-12-01T00:00:00Z&to=2026-12-02T00:00:00Z&days=99')),
    ).toEqual({ from: '2026-12-01T00:00:00.000Z', to: '2026-12-02T00:00:00.000Z' })
    expect(problemOf(() => readReplayQuery(url('from=2026-12-01T00:00:00Z')))).toBe(
      invalid('"from" and "to" are required (ISO 8601 times)'),
    )
  })

  it('reads the signals, the text and the minimum duration', () => {
    expect(readReplayQuery(url('signal=error&signal=rage&q=%20cart%20&minDurationMs=0'))).toEqual({
      ...last(7),
      signals: ['error', 'rage'],
      q: 'cart',
      minDurationMs: 0,
    })
    expect(readReplayQuery(url('q=%20'))).toEqual(last(7))
    expect(readReplayQuery(url('signal=failed&signal=dead'))).toMatchObject({
      signals: ['failed', 'dead'],
    })
    expect(problemOf(() => readReplayQuery(url('signal=error&signal=boom')))).toBe(
      invalid('"signal" must be error, failed, rage or dead'),
    )
    for (const min of ['-1', '1.5', 'x'])
      expect(problemOf(() => readReplayQuery(url(`minDurationMs=${min}`)))).toBe(
        invalid('"minDurationMs" must be a whole number of 0 or more'),
      )
  })
})

describe('readChoice', () => {
  it('gives null, and an object of the three booleans', () => {
    expect(readChoice(null)).toBeNull()
    expect(readChoice({})).toEqual({})
    expect(readChoice({ analytics: true, replay: false, marketing: true })).toEqual({
      analytics: true,
      replay: false,
      marketing: true,
    })
  })

  it('refuses everything else', () => {
    const text =
      '"choice" must be null, or an object with the booleans analytics, replay and marketing'
    for (const bad of [undefined, 'x', 1, [], [true], { analytics: 1 }, { other: true }])
      expect(problemOf(() => readChoice(bad))).toBe(invalid(text))
  })
})

describe('readRules', () => {
  it('gives a valid rule set back, with no salt when nothing hashes', () => {
    const rules = { redact: [{ id: 'a', detect: ['email'], action: 'mask' }] }
    expect(readRules(rules)).toBe(rules)
    expect(readRules({})).toEqual({})
  })

  it('refuses a rule set that the schema refuses', () => {
    expect(
      problemOf(() => readRules({ redact: [{ id: 'x', action: 'zap', keys: ['a'] }] })),
    ).toMatch(/^422 INVALID The rules are not valid: \/redact\/0/)
    expect(problemOf(() => readRules('x'))).toMatch(/^422 INVALID The rules are not valid: /)
  })

  it('refuses a capture rule and a pattern that the checks refuse', () => {
    expect(problemOf(() => readRules({ capture: { headers: ['Authorization'] } }))).toBe(
      invalid('Authorization is never recorded'),
    )
    expect(
      problemOf(() => readRules({ redact: [{ id: 'p', pattern: '^a.b$', action: 'mask' }] })),
    ).toMatch(/^422 INVALID The pattern of rule "p": /)
    expect(() => readRules({ redact: [{ id: 'k', keys: ['a'], action: 'mask' }] })).not.toThrow()
  })

  it('gives a salt to a hash rule with none, and checks the salt that is there', () => {
    const redact = [{ id: 'people', detect: ['email'], action: 'hash' }]
    const made = readRules({ redact })
    expect(made.salt).toMatch(/^[0-9a-f]{64}$/)
    expect(made.redact).toEqual(redact)
    expect(problemOf(() => readRules({ salt: 'short', redact }))).toBe(
      invalid(
        'The salt must have 32 bytes or more, because the Collector hash needs it. Leave it out, and the server makes one.',
      ),
    )
    const salt = 'a'.repeat(32)
    expect(readRules({ salt, redact }).salt).toBe(salt)
    expect(problemOf(() => readRules({ salt: 'a'.repeat(31), redact }))).toMatch(
      /^422 INVALID The salt/,
    )
    expect(
      readRules({ salt: 'short', redact: [{ id: 'm', detect: ['email'], action: 'mask' }] }).salt,
    ).toBe('short')
  })
})

describe('readExperiment', () => {
  const set = {
    flags: {
      checkout: { key: 'checkout', variations: [{ key: 'old' }, { key: 'new' }, { key: 'newer' }] },
      plain: { key: 'plain' },
    },
  } as unknown as FlagSet
  const metric = {
    id: 'm1',
    event: 'purchase',
    aggregate: 'count',
    windowDays: 7,
    direction: 'increase',
  }
  const experiment = {
    key: 'e1',
    flag: 'checkout',
    control: 'old',
    treatments: ['new'],
    primary: metric,
    guardrails: [],
    minimumEffect: 0.1,
    status: 'draft',
  }
  const check = (patch: Record<string, unknown>) =>
    problemOf(() => readExperiment({ ...experiment, ...patch }, 'e1', set))

  it('gives a good experiment back', () => {
    const value = {
      ...experiment,
      guardrails: [{ ...metric, id: 'g', aggregate: 'sum', property: 'p' }],
    }
    expect(readExperiment(value, 'e1', set)).toBe(value)
    expect(check({ flag: 'plain', control: 'off', treatments: ['on'] })).toBe('no problem')
    for (const status of ['running', 'stopped']) expect(check({ status })).toBe('no problem')
  })

  it('checks the body, the key and the flag', () => {
    expect(problemOf(() => readExperiment(null, 'e1', set))).toBe(
      invalid('"experiment" is required'),
    )
    expect(problemOf(() => readExperiment('x', 'e1', set))).toBe(
      invalid('"experiment" is required'),
    )
    expect(check({ key: 'e2' })).toBe(invalid('The body key "e2" is not the path key "e1"'))
    expect(check({ flag: 'nope' })).toBe(invalid('The flag "nope" does not exist'))
    expect(check({ flag: ' ' })).toBe(invalid('The flag " " does not exist'))
  })

  it('checks the variations', () => {
    expect(check({ treatments: [] })).toBe(invalid('"treatments" needs one variation or more'))
    expect(check({ treatments: 'new' })).toBe(invalid('"treatments" needs one variation or more'))
    expect(check({ control: 'zzz' })).toBe(invalid('The flag "checkout" has no variation "zzz"'))
    expect(check({ treatments: ['new', 'zzz'] })).toBe(
      invalid('The flag "checkout" has no variation "zzz"'),
    )
    expect(check({ control: 3 })).toBe(invalid('The flag "checkout" has no variation "3"'))
  })

  it('checks the metrics', () => {
    expect(check({ primary: null })).toBe(invalid('"primary" must be a metric'))
    expect(check({ primary: { ...metric, id: ' ' } })).toBe(
      invalid('"primary" needs an id and an event'),
    )
    expect(check({ primary: { ...metric, event: '' } })).toBe(
      invalid('"primary" needs an id and an event'),
    )
    expect(check({ primary: { ...metric, aggregate: 'avg' } })).toBe(
      invalid('The aggregate of "m1" must be count, sum or conversion'),
    )
    expect(check({ primary: { ...metric, aggregate: 'sum' } })).toBe(
      invalid('The sum "m1" needs a property'),
    )
    expect(check({ primary: { ...metric, aggregate: 'conversion' } })).toBe('no problem')
    for (const windowDays of [0, 91, 1.5, '7'])
      expect(check({ primary: { ...metric, windowDays } })).toBe(
        invalid('The window of "m1" must be 1 to 90 days'),
      )
    expect(check({ primary: { ...metric, windowDays: 90 } })).toBe('no problem')
    expect(check({ primary: { ...metric, direction: 'up' } })).toBe(
      invalid('The direction of "m1" must be increase or decrease'),
    )
    expect(check({ primary: { ...metric, direction: 'decrease' } })).toBe('no problem')
  })

  it('checks the guardrails, the minimum effect and the status', () => {
    expect(check({ guardrails: 'x' })).toBe(invalid('"guardrails" must be a list'))
    expect(check({ guardrails: [metric, null] })).toBe(invalid('"guardrails/1" must be a metric'))
    expect(check({ minimumEffect: 0 })).toBe(invalid('"minimumEffect" must be a number above 0'))
    expect(check({ minimumEffect: '1' })).toBe(invalid('"minimumEffect" must be a number above 0'))
    expect(check({ minimumEffect: NaN })).toBe(invalid('"minimumEffect" must be a number above 0'))
    expect(check({ status: 'paused' })).toBe(invalid('"status" must be draft, running or stopped'))
  })
})

describe('readTraceQuery', () => {
  const RANGE = 'from=2026-12-01T00:00:00Z&to=2026-12-02T00:00:00Z'
  const range = { from: '2026-12-01T00:00:00.000Z', to: '2026-12-02T00:00:00.000Z' }

  it('gives the range and the limit 50 by default', () => {
    expect(readTraceQuery(url(RANGE))).toEqual({ query: range, limit: 50 })
    expect(readTraceQuery(url(`${RANGE}&limit=200`)).limit).toBe(200)
    expect(readTraceQuery(url(`${RANGE}&limit=1`)).limit).toBe(1)
  })

  it('reads the filters, and turns ms into ns', () => {
    expect(
      readTraceQuery(
        url(
          `${RANGE}&service=api&name=GET%20/&errors=true&minDurationMs=1.5&maxDurationMs=20&release=r1`,
        ),
      ).query,
    ).toEqual({
      ...range,
      service: 'api',
      name: 'GET /',
      errors: true,
      minDurationNs: 1_500_000,
      maxDurationNs: 20_000_000,
      release: 'r1',
    })
    expect(readTraceQuery(url(`${RANGE}&service=&errors=false&minDurationMs=0`)).query).toEqual({
      ...range,
      minDurationNs: 0,
    })
  })

  it('refuses a bad range, limit, duration or release, in this order', () => {
    const limit = invalid('"limit" must be a whole number from 1 to 200')
    for (const bad of ['0', '201', '1.5', 'x'])
      expect(problemOf(() => readTraceQuery(url(`${RANGE}&limit=${bad}`)))).toBe(limit)
    expect(problemOf(() => readTraceQuery(url('limit=0')))).toBe(
      invalid('"from" and "to" are required (ISO 8601 times)'),
    )
    for (const key of ['minDurationMs', 'maxDurationMs'])
      for (const bad of ['-1', 'x', '', ' '])
        expect(problemOf(() => readTraceQuery(url(`${RANGE}&${key}=${bad}`)))).toBe(
          invalid(`"${key}" must be a number of 0 or more`),
        )
    expect(problemOf(() => readTraceQuery(url(`${RANGE}&minDurationMs=5&maxDurationMs=4`)))).toBe(
      invalid('"minDurationMs" must not be more than "maxDurationMs"'),
    )
    expect(() => readTraceQuery(url(`${RANGE}&minDurationMs=5&maxDurationMs=5`))).not.toThrow()
    const release = invalid('"release" must have 1 to 200 characters')
    expect(problemOf(() => readTraceQuery(url(`${RANGE}&release=`)))).toBe(release)
    expect(problemOf(() => readTraceQuery(url(`${RANGE}&release=${'a'.repeat(201)}`)))).toBe(
      release,
    )
    expect(readTraceQuery(url(`${RANGE}&release=${'a'.repeat(200)}`)).query.release).toHaveLength(
      200,
    )
  })
})

describe('readLogsQuery', () => {
  const RANGE = 'from=2026-12-01T00:00:00Z&to=2026-12-02T00:00:00Z'
  const range = { from: '2026-12-01T00:00:00.000Z', to: '2026-12-02T00:00:00.000Z' }

  it('gives the range and the limit 100 by default', () => {
    expect(readLogsQuery(url(RANGE))).toEqual({ ...range, limit: 100 })
    expect(readLogsQuery(url(`${RANGE}&limit=500`)).limit).toBe(500)
  })

  it('reads the text filters and the code line', () => {
    expect(
      readLogsQuery(url(`${RANGE}&q=pay&traceId=t&spanId=s&codeFile=a.ts&codeLine=12&other=1`)),
    ).toEqual({
      ...range,
      limit: 100,
      q: 'pay',
      traceId: 't',
      spanId: 's',
      codeFile: 'a.ts',
      codeLine: 12,
    })
    expect(readLogsQuery(url(`${RANGE}&q=&traceId=`))).toEqual({ ...range, limit: 100 })
  })

  it('refuses a bad limit or code line', () => {
    for (const bad of ['0', '501', '1.5', 'x'])
      expect(problemOf(() => readLogsQuery(url(`${RANGE}&limit=${bad}`)))).toBe(
        invalid('"limit" must be a whole number from 1 to 500'),
      )
    for (const bad of ['0', '-1', '1.5', 'x', '', '99999999999999999999'])
      expect(problemOf(() => readLogsQuery(url(`${RANGE}&codeLine=${bad}`)))).toBe(
        invalid('"codeLine" must be a whole number of 1 or more'),
      )
  })
})
