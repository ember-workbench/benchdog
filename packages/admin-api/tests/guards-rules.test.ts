import type { FlagSet } from '@benchdog-ts/core'
import { describe, expect, it } from 'vitest'

import { MAX_SAMPLES, guardProblem, readSamples, storedGuard } from '../src/guards.js'

const set = {
  flags: {
    plain: { key: 'plain' },
    custom: {
      key: 'custom',
      variations: [{ key: 'safe' }, { key: 'risky' }],
      offVariation: 'safe',
    },
  },
} as unknown as FlagSet

const AT = '2026-12-01T00:00:00.000Z'
const sample = { flag: 'plain', variation: 'on', metric: 'errors', count: 2, sum: 3 }

describe('readSamples', () => {
  it('stamps a good sample, and keeps only the known fields', () => {
    expect(readSamples([{ ...sample, extra: 1 }], set, AT)).toEqual({
      samples: [{ ...sample, at: AT }],
    })
    expect(readSamples([{ ...sample, count: 0, sum: 0 }], set, AT)).toMatchObject({
      samples: [{ count: 0, sum: 0 }],
    })
  })

  it('uses the default variations (off and on) of a flag with none', () => {
    expect(readSamples([{ ...sample, variation: 'off' }], set, AT)).toHaveProperty('samples')
    expect(readSamples([{ ...sample, variation: 'maybe' }], set, AT)).toEqual({
      problem: 'samples/0: the flag "plain" has no variation "maybe"',
    })
  })

  it('refuses a list of the wrong size, or not a list', () => {
    const text = `"samples" must be a list of 1 to ${MAX_SAMPLES} samples`
    expect(readSamples([], set, AT)).toEqual({ problem: text })
    expect(readSamples('x', set, AT)).toEqual({ problem: text })
    expect(readSamples(Array(MAX_SAMPLES + 1).fill(sample), set, AT)).toEqual({ problem: text })
    expect(readSamples(Array(MAX_SAMPLES).fill(sample), set, AT)).toHaveProperty('samples')
  })

  it('names the index and the first problem of a bad sample', () => {
    const run = (s: unknown) => readSamples([sample, s], set, AT)
    expect(run({ ...sample, flag: 'nope' })).toEqual({ problem: 'samples/1: no flag "nope"' })
    expect(run(null)).toEqual({ problem: 'samples/1: no flag "undefined"' })
    expect(run({ ...sample, flag: 3 })).toEqual({ problem: 'samples/1: no flag "3"' })
    expect(run({ ...sample, variation: 'x', metric: '!' })).toEqual({
      problem: 'samples/1: the flag "plain" has no variation "x"',
    })
    const metric =
      'samples/1: the metric must be 1 to 64 lowercase letters, digits, ".", "_" and "-"'
    expect(run({ ...sample, metric: 'Bad' })).toEqual({ problem: metric })
    expect(run({ ...sample, metric: 4 })).toEqual({ problem: metric })
    const numbers = 'samples/1: "count" must be a whole number and "sum" a number, of 0 or more'
    for (const bad of [{ count: 1.5 }, { count: -1 }, { sum: -1 }, { sum: NaN }, { sum: '1' }])
      expect(run({ ...sample, ...bad })).toEqual({ problem: numbers })
  })
})

describe('guardProblem', () => {
  const guard = {
    id: 'g1',
    flag: 'custom',
    metric: 'errors',
    control: 'safe',
    maxIncrease: 0.5,
    minCount: 10,
    windowMinutes: 60,
    action: 'halt',
  }
  const check = (patch: Record<string, unknown>, id = 'g1') =>
    guardProblem({ ...guard, ...patch }, id, set)

  it('accepts a good guard, and the default off variation', () => {
    expect(check({})).toBeNull()
    expect(check({ action: 'rollback', windowMinutes: 1440 })).toBeNull()
    expect(check({ flag: 'plain', control: 'off' })).toBeNull()
    expect(check({ maxIncrease: 0, minCount: 1, windowMinutes: 1 })).toBeNull()
  })

  it('checks the ids, the flag and the control, in this order', () => {
    expect(check({}, 'Bad')).toBe('The id must be 1 to 64 lowercase letters, digits, _ and -')
    expect(check({ id: 'other' })).toBe('The body id "other" is not the path id "g1"')
    expect(guardProblem(undefined, 'g1', set)).toBe(
      'The body id "undefined" is not the path id "g1"',
    )
    expect(check({ flag: 'nope' })).toBe('No flag "nope"')
    expect(check({ flag: 3 })).toBe('No flag "3"')
    expect(check({ control: 'x' })).toBe('The flag "custom" has no variation "x"')
    expect(check({ control: 'risky' })).toBe(
      'The control must be the off variation "safe" of the flag',
    )
    expect(check({ flag: 'plain', control: 'on' })).toBe(
      'The control must be the off variation "off" of the flag',
    )
  })

  it('checks the metric, the limits, the window and the action', () => {
    const metric = 'The metric must be 1 to 64 lowercase letters, digits, ".", "_" and "-"'
    expect(check({ metric: 'Bad' })).toBe(metric)
    expect(check({ metric: 1 })).toBe(metric)
    for (const v of [-1, '1', NaN])
      expect(check({ maxIncrease: v })).toBe('"maxIncrease" must be a number of 0 or more')
    for (const v of [0, 1.5, '1'])
      expect(check({ minCount: v })).toBe('"minCount" must be a whole number of 1 or more')
    for (const v of [0, 1441, 2.5])
      expect(check({ windowMinutes: v })).toBe(
        '"windowMinutes" must be a whole number from 1 to 1440',
      )
    expect(check({ action: 'stop' })).toBe('"action" must be halt or rollback')
  })

  it('keeps only the known fields of a guard', () => {
    expect(storedGuard({ ...guard, extra: 1 } as never)).toEqual(guard)
  })
})
