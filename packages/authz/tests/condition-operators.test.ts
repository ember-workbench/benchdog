import { describe, expect, it } from 'vitest'

import { evalCondition, partial } from '../src/index.js'
import type { Condition } from '../src/index.js'

const parse = (json: string): Condition => JSON.parse(json) as Condition

describe('an operator that the spec does not name', () => {
  // The old code treated each unknown operator as `gte`.
  const names = [
    'constructor',
    'toString',
    'valueOf',
    'hasOwnProperty',
    'isPrototypeOf',
    '__proto__',
    'unknown',
  ]

  it.each(names)('acts as gte for %s', name => {
    expect(evalCondition(parse(`{"${name}":[3,2]}`), {})).toBe(true)
    expect(evalCondition(parse(`{"${name}":[2,2]}`), {})).toBe(true)
    expect(evalCondition(parse(`{"${name}":[1,2]}`), {})).toBe(false)
    expect(evalCondition(parse(`{"not":{"${name}":[1,2]}}`), {})).toBe(true)
    expect(partial(parse(`{"${name}":[3,2]}`), {})).toBe(true)
  })

  it('returns false for a value that is not a number', () => {
    expect(evalCondition(parse('{"toString":["a","a"]}'), {})).toBe(false)
  })
})
