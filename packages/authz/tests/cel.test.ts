import { describe, expect, it } from 'vitest'

import { celCondition } from '../src/index.js'

const ref = (path: string) => `R(${path})`

describe('celCondition', () => {
  it('writes and, or and not', () => {
    expect(
      celCondition(
        {
          and: [
            { eq: [{ ref: 'resource.attributes.b' }, 1] },
            { not: { ne: [{ ref: 'context.d' }, 'x'] } },
          ],
        },
        ref,
      ),
    ).toBe('((R(resource.attributes.b) == 1) && !(R(context.d) != "x"))')
  })

  it('guards a comparison with a number type test', () => {
    expect(celCondition({ lt: [{ ref: 'resource.attributes.b' }, 3] }, ref)).toBe(
      '((type(R(resource.attributes.b)) == int || type(R(resource.attributes.b)) == uint || type(R(resource.attributes.b)) == double) && R(resource.attributes.b) < 3)',
    )
  })

  it('guards `in` with a list type test when the list is a reference', () => {
    expect(celCondition({ in: ['x', { ref: 'resource.attributes.b' }] }, ref)).toBe(
      '(type(R(resource.attributes.b)) == list && "x" in R(resource.attributes.b))',
    )
    expect(celCondition({ in: [{ ref: 'resource.attributes.b' }, ['x', 1]] }, ref)).toBe(
      '(R(resource.attributes.b) in ["x", 1])',
    )
  })

  it('writes a known result as a literal', () => {
    expect(celCondition({ eq: ['10', 10] }, ref)).toBe('false')
    expect(celCondition({ gt: [{ ref: 'resource.attributes.b' }, 'z'] }, ref)).toBe('false')
    expect(celCondition({ in: [{ ref: 'resource.attributes.b' }, 'abc'] }, ref)).toBe('false')
  })
})

describe('celCondition, the other operators', () => {
  const b = { ref: 'resource.attributes.b' }
  const num =
    '(type(R(resource.attributes.b)) == int || type(R(resource.attributes.b)) == uint || type(R(resource.attributes.b)) == double)'

  it('writes a boolean', () => {
    expect(celCondition(true, ref)).toBe('true')
    expect(celCondition(false, ref)).toBe('false')
  })

  it('writes eq and ne with a literal on either side', () => {
    expect(celCondition({ eq: [b, 'x'] }, ref)).toBe('(R(resource.attributes.b) == "x")')
    expect(celCondition({ ne: [1, b] }, ref)).toBe('(1 != R(resource.attributes.b))')
  })

  it('writes or', () => {
    expect(celCondition({ or: [{ eq: [b, 1] }, { eq: [b, 2] }] }, ref)).toBe(
      '((R(resource.attributes.b) == 1) || (R(resource.attributes.b) == 2))',
    )
  })

  it('writes each comparison, with a guard for each reference', () => {
    expect(celCondition({ lte: [b, 3] }, ref)).toBe(`(${num} && R(resource.attributes.b) <= 3)`)
    expect(celCondition({ gt: [3, b] }, ref)).toBe(`(${num} && 3 > R(resource.attributes.b))`)
    expect(celCondition({ gte: [b, { ref: 'context.d' }] }, ref)).toBe(
      `(${num} && ${num.replaceAll('resource.attributes.b', 'context.d')} && R(resource.attributes.b) >= R(context.d))`,
    )
  })

  it('writes a known result for two literals', () => {
    expect(celCondition({ eq: [1, 1] }, ref)).toBe('true')
    expect(celCondition({ in: [1, [1, 2]] }, ref)).toBe('true')
  })

  it('throws for an operator that is not in SPEC 11.3', () => {
    expect(() => celCondition({ bad: [b, 1] } as never, ref)).toThrow(
      'Authz: "bad" is not a condition of SPEC 11.3.',
    )
  })
})
