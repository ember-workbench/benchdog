import { describe, expect, it } from 'vitest'

import { evaluate } from '../src/index.js'
import type { Flag, FlagSet } from '../src/index.js'

const set = (...flags: Flag[]): FlagSet =>
  ({ flags: Object.fromEntries(flags.map(f => [f.key, f])) }) as FlagSet
const asFlag = (value: unknown): Flag => value as Flag

describe('prerequisites and rules that are not arrays', () => {
  const off = { value: false, variation: 'off', reason: 'PREREQUISITE_FAILED' }

  it('reads each character of a string, as for...of does', () => {
    const flag = asFlag({ key: 'f', prerequisites: 'ab' })
    expect(evaluate(set(flag), 'f', {}, false)).toMatchObject(off)
  })

  it('reads the items of a Set of prerequisites', () => {
    const base: Flag = { key: 'base', gates: { boolean: true } }
    const flag = asFlag({
      key: 'f',
      gates: { boolean: true },
      prerequisites: new Set([{ flag: 'base', variation: 'on' }]),
    })
    expect(evaluate(set(base, flag), 'f', {}, false)).toMatchObject({
      value: true,
      gate: 'boolean',
    })
    const wrong = asFlag({ ...flag, prerequisites: new Set([{ flag: 'base', variation: 'off' }]) })
    expect(evaluate(set(base, wrong), 'f', {}, false)).toMatchObject(off)
  })

  it('reads the items of a Set of rules', () => {
    const flag = asFlag({
      key: 'f',
      rules: new Set([{ id: 'r', expression: 'true', serve: { variation: 'on' } }]),
    })
    expect(evaluate(set(flag), 'f', {}, false)).toMatchObject({
      value: true,
      reason: 'TARGETING_MATCH',
      gate: 'rule',
    })
  })

  it.each([5, true, {}])('throws "is not iterable" for %j', value => {
    expect(() => evaluate(set(asFlag({ key: 'f', prerequisites: value })), 'f', {}, false)).toThrow(
      /is not iterable/,
    )
    expect(() => evaluate(set(asFlag({ key: 'f', rules: value })), 'f', {}, false)).toThrow(
      /is not iterable/,
    )
  })
})

describe('a chain of prerequisites', () => {
  it('evaluates a chain of 2000 flags, as before', () => {
    const flags: Flag[] = []
    for (let i = 0; i < 2000; i++) {
      flags.push({
        key: `f${i}`,
        gates: { boolean: true },
        ...(i < 1999 ? { prerequisites: [{ flag: `f${i + 1}`, variation: 'on' }] } : {}),
      })
    }
    expect(evaluate(set(...flags), 'f0', {}, false)).toMatchObject({ value: true })
  })
})
