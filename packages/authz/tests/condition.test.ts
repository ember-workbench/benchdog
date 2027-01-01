import { describe, expect, it } from 'vitest'

import { celCondition, evalCondition, evaluatePlan, memoryEngine, partial } from '../src/index.js'
import type { Policy, Principal } from '../src/index.js'

// `spec/vectors/authz/` has the cases that each language runs. These cases need a value that JSON
// does not have, or the result of `partial`.
const attribute = (name: string) => ({ ref: `resource.attributes.${name}` })
const resource = (attributes: Record<string, unknown>) => ({ resource: { attributes } })

describe('evalCondition', () => {
  it('reads an attribute that is undefined as null', () => {
    expect(evalCondition({ eq: [attribute('a'), null] }, resource({ a: undefined }))).toBe(true)
    expect(evalCondition({ ne: [attribute('a'), null] }, resource({ a: undefined }))).toBe(false)
  })

  it('reads a path through a value that is not an object as null', () => {
    const deep = { ref: 'resource.attributes.a.b' }
    expect(evalCondition({ eq: [deep, null] }, resource({ a: 'text' }))).toBe(true)
    expect(evalCondition({ eq: [deep, null] }, resource({ a: 7 }))).toBe(true)
  })

  it('does not find a list equal to an object with the same keys', () => {
    const scope = resource({ list: ['x'], object: { 0: 'x' } })
    expect(evalCondition({ eq: [attribute('list'), attribute('object')] }, scope)).toBe(false)
    expect(evalCondition({ eq: [attribute('object'), attribute('list')] }, scope)).toBe(false)
  })

  it('does not find an empty object equal to a number', () => {
    const scope = resource({ object: {}, number: 5 })
    expect(evalCondition({ eq: [attribute('object'), attribute('number')] }, scope)).toBe(false)
  })

  it('does not compare a number with a string, on either side', () => {
    expect(evalCondition({ lt: [3, attribute('a')] }, resource({ a: '10' }))).toBe(false)
    expect(evalCondition({ gt: [attribute('a'), 3] }, resource({ a: '10' }))).toBe(false)
  })
})

describe('partial', () => {
  it('keeps a reference that it cannot read yet, on either side', () => {
    const principal = { principal: { id: 'u1' } }
    const owner = attribute('owner')
    const id = { ref: 'principal.id' }
    expect(partial({ eq: [owner, id] }, principal)).toEqual({ eq: [owner, 'u1'] })
    expect(partial({ eq: [id, owner] }, principal)).toEqual({ eq: ['u1', owner] })
    expect(partial({ eq: [owner, attribute('editor')] }, principal)).toEqual({
      eq: [owner, attribute('editor')],
    })
  })
})

describe('the plan of a rule with the resource as the second operand', () => {
  const policy: Policy = {
    roles: {},
    rules: [
      {
        name: 'owner',
        effect: 'allow',
        permissions: ['invoice.read'],
        when: { eq: [{ ref: 'principal.id' }, attribute('owner')] },
      },
    ],
  }
  const ana: Principal = { id: 'ana', kind: 'user', roles: [], attributes: {} }

  it('agrees with the check of each resource', async () => {
    const engine = memoryEngine(policy)
    const plan = await engine.plan(ana, 'read', 'invoice', {})
    for (const [owner, allow] of [
      ['ana', true],
      ['ben', false],
    ] as const) {
      const invoice = { kind: 'invoice', id: 'i1', attributes: { owner } }
      expect((await engine.check(ana, 'read', invoice, {})).allow).toBe(allow)
      expect(evaluatePlan(plan, invoice)).toBe(allow)
    }
  })
})

describe('celCondition', () => {
  it('writes null as a literal', () => {
    expect(celCondition({ eq: [attribute('a'), null] }, path => `R(${path})`)).toBe(
      '(R(resource.attributes.a) == null)',
    )
  })
})
