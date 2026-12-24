import { describe, expect, it } from 'vitest'

import { UnsupportedPlanError, buildFilter } from '../src/index.js'
import type { Condition, FilterBuilder } from '../src/index.js'

// A builder that writes each filter as text, so a test sees the exact shape.
const text: FilterBuilder<string> = {
  always: () => 'T',
  never: () => 'F',
  and: parts => `and(${parts.join(',')})`,
  or: parts => `or(${parts.join(',')})`,
  compare: (field, op, value) =>
    value === undefined ? `${field}:${op}` : `${field}:${op}:${JSON.stringify(value)}`,
}
const columns = { 'resource.id': 'id' }
const id = { ref: 'resource.id' }
const filter = (condition: Condition) => buildFilter({ condition }, columns, text)

describe('buildFilter shapes', () => {
  it('writes always and never plans', () => {
    expect(buildFilter('always', columns, text)).toBe('T')
    expect(buildFilter('never', columns, text)).toBe('F')
  })

  it('writes a boolean condition', () => {
    expect(filter(true)).toBe('T')
    expect(filter({ not: true })).toBe('F')
  })

  it('writes eq and ne, also with null', () => {
    expect(filter({ eq: [id, 'a'] })).toBe('id:eq:"a"')
    expect(filter({ ne: [id, 'a'] })).toBe('or(id:ne:"a",id:isNull)')
    expect(filter({ not: { eq: [id, 'a'] } })).toBe('or(id:ne:"a",id:isNull)')
    expect(filter({ not: { ne: [id, 'a'] } })).toBe('id:eq:"a"')
    expect(filter({ eq: [id, null] })).toBe('id:isNull')
    expect(filter({ ne: [id, null] })).toBe('id:notNull')
    expect(filter({ not: { eq: [id, null] } })).toBe('id:notNull')
  })

  it('puts the column on the left and flips the comparison', () => {
    expect(filter({ lt: [3, id] })).toBe('id:gt:3')
    expect(filter({ lte: [3, id] })).toBe('id:gte:3')
    expect(filter({ gt: [3, id] })).toBe('id:lt:3')
    expect(filter({ gte: [3, id] })).toBe('id:lte:3')
    expect(filter({ eq: [3, id] })).toBe('id:eq:3')
  })

  it('negates a comparison with a null alternative', () => {
    expect(filter({ lt: [id, 3] })).toBe('id:lt:3')
    expect(filter({ not: { lt: [id, 3] } })).toBe('or(id:gte:3,id:isNull)')
    expect(filter({ not: { gte: [id, 3] } })).toBe('or(id:lt:3,id:isNull)')
  })

  it('gives a fixed result for a comparison with a value that is not a number', () => {
    expect(filter({ lt: [id, 'a'] })).toBe('F')
    expect(filter({ not: { lt: [id, 'a'] } })).toBe('T')
    expect(filter({ gt: ['a', id] })).toBe('F')
  })

  it('writes in with values and null', () => {
    expect(filter({ in: [id, ['a', 'b']] })).toBe('id:in:["a","b"]')
    expect(filter({ in: [id, ['a', null]] })).toBe('or(id:in:["a"],id:isNull)')
    expect(filter({ in: [id, [null]] })).toBe('id:isNull')
    expect(filter({ in: [id, []] })).toBe('F')
  })

  it('writes not in with values and null', () => {
    expect(filter({ not: { in: [id, ['a', 'b']] } })).toBe('or(id:notIn:["a","b"],id:isNull)')
    expect(filter({ not: { in: [id, ['a', null]] } })).toBe('and(id:notIn:["a"],id:notNull)')
    expect(filter({ not: { in: [id, [null]] } })).toBe('id:notNull')
    expect(filter({ not: { in: [id, []] } })).toBe('T')
  })

  it('gives a fixed result for in with a value that is not a list', () => {
    expect(filter({ in: [id, 'abc'] })).toBe('F')
    expect(filter({ not: { in: [id, 'abc'] } })).toBe('T')
  })

  it('combines and and or, also under not', () => {
    expect(filter({ and: [{ eq: [id, 'a'] }, { eq: [id, 'b'] }] })).toBe('and(id:eq:"a",id:eq:"b")')
    expect(filter({ or: [{ eq: [id, 'a'] }, { eq: [id, 'b'] }] })).toBe('or(id:eq:"a",id:eq:"b")')
    expect(filter({ not: { and: [{ eq: [id, 'a'] }, { eq: [id, 'b'] }] } })).toBe(
      'or(or(id:ne:"a",id:isNull),or(id:ne:"b",id:isNull))',
    )
    expect(filter({ and: [] })).toBe('T')
    expect(filter({ or: [] })).toBe('F')
    expect(filter({ and: [{ eq: [id, 'a'] }] })).toBe('id:eq:"a"')
  })

  it('throws for values that are not a filter', () => {
    expect(() => filter({ eq: ['a', 'b'] })).toThrow('A comparison of two values is not a filter.')
    expect(() => filter({ eq: [id, id] })).toThrow('A comparison of two columns is not a filter.')
    expect(() => filter({ in: ['a', id] })).toThrow(
      '`in` with a column as the list is not a filter.',
    )
    expect(() => filter({ eq: [id, ['a']] })).toThrow('A list value is not a filter.')
    expect(() => filter({ eq: [{ ref: 'other' }, 1] })).toThrow(UnsupportedPlanError)
    expect(() => filter({ eq: [{ ref: 'other' }, 1] })).toThrow(
      'No column for other: the plan cannot be a filter.',
    )
  })

  it('reads the columns from a function', () => {
    const f = buildFilter({ condition: { eq: [id, 1] } }, ref => `c_${ref}`, text)
    expect(f).toBe('c_resource.id:eq:1')
  })
})
