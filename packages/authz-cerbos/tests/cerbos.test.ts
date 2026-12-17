import { UnsupportedPlanError } from '@benchdog-ts/authz'
import type { Policy } from '@benchdog-ts/authz'
import { describe, expect, it } from 'vitest'

import { actionOf, cerbosPolicies, conditionCel, conditionFromPlan, refCel } from '../src/index.js'
import type { PlanNode } from '../src/index.js'

const policy: Policy = {
  roles: { viewer: { permissions: ['invoice.read'] }, admin: { permissions: ['*'] } },
  rules: [
    {
      name: 'big',
      effect: 'deny',
      permissions: ['invoice.*'],
      when: { gt: [{ ref: 'resource.attributes.amount' }, 10000] },
    },
    {
      name: 'own',
      effect: 'allow',
      permissions: ['invoice.read'],
      when: { eq: [{ ref: 'resource.attributes.ownerId' }, { ref: 'principal.id' }] },
    },
  ],
}

// Plan nodes in the shape of the Cerbos client (`@cerbos/http`).
const op = (operator: string, ...operands: PlanNode[]): PlanNode => ({ operator, operands })
const name = (n: string): PlanNode => ({ name: n })
const val = (value: unknown): PlanNode => ({ value }) as PlanNode
const attr = (k: string) =>
  op(
    'if',
    op('has', name(`request.resource.attr.${k}`)),
    name(`request.resource.attr.${k}`),
    val(null),
  )
const isType = (x: PlanNode, t: string) => op('eq', op('type', x), name(t))

describe('actionOf', () => {
  it('writes a permission pattern as a Cerbos action', () => {
    expect(actionOf('invoice.read')).toBe('invoice:read')
    expect(actionOf('invoice.*')).toBe('invoice:*')
    expect(actionOf('*')).toBe('*')
  })
})

describe('cerbosPolicies', () => {
  const [doc, explain] = cerbosPolicies(policy, { resourceKind: 'benchdog' })
  const rules = doc.resourcePolicy.rules

  it('is one resource policy for all kinds', () => {
    expect(doc.apiVersion).toBe('api.cerbos.dev/v1')
    expect(doc.resourcePolicy.resource).toBe('benchdog')
  })

  it('has a rule for each role, the direct permissions and each policy rule', () => {
    expect(rules.map(r => [r.effect, r.roles, r.actions])).toEqual([
      ['EFFECT_ALLOW', ['admin'], ['*']],
      ['EFFECT_ALLOW', ['viewer'], ['invoice:read']],
      ['EFFECT_ALLOW', ['*'], ['*']],
      ['EFFECT_DENY', ['*'], ['invoice:*']],
      ['EFFECT_ALLOW', ['*'], ['invoice:read']],
    ])
  })

  it('has an explain policy with one rule and an output', () => {
    expect(explain.resourcePolicy.resource).toBe('benchdog_explain')
    expect(explain.resourcePolicy.rules).toHaveLength(1)
    const output = explain.resourcePolicy.rules[0]!.output!.when.ruleActivated
    expect(output).toContain('"deny": [')
    expect(output).toContain('? "big" : ""')
  })

  it('rejects a role name that the adapter uses', () => {
    expect(() =>
      cerbosPolicies({ roles: { 'benchdog:principal': { permissions: [] } }, rules: [] }),
    ).toThrow(/benchdog:principal/)
  })
})

describe('conditionCel', () => {
  it('reads a missing value as null', () => {
    expect(conditionCel({ eq: [{ ref: 'resource.attributes.label' }, null] })).toBe(
      '((has(R.attr.label) ? R.attr.label : null) == null)',
    )
  })

  it('compares only numbers', () => {
    expect(conditionCel({ lt: [{ ref: 'context.hour' }, 17] })).toContain(
      'type((has(P.attr.bd_context.hour) ? P.attr.bd_context.hour : null)) == double',
    )
  })

  it('computes a condition of two literals now', () => {
    expect(conditionCel({ eq: ['10', 10] })).toBe('false')
    expect(conditionCel({ lt: ['a', 1] })).toBe('false')
  })

  it('rejects an attribute name that is not a CEL identifier', () => {
    expect(() => conditionCel({ eq: [{ ref: 'resource.attributes.a-b' }, 1] })).toThrow(/a-b/)
  })
})

describe('conditionFromPlan', () => {
  it('reads the "missing is null" pattern as a reference', () => {
    expect(conditionFromPlan(op('eq', attr('ownerId'), val('u1')))).toEqual({
      eq: [{ ref: 'resource.attributes.ownerId' }, 'u1'],
    })
  })

  it('drops a number guard next to a comparison', () => {
    const x = attr('amount')
    const guarded = op(
      'and',
      op('or', op('or', isType(x, 'int'), isType(x, 'uint')), isType(x, 'double')),
      op('gt', x, val(10000)),
    )
    expect(conditionFromPlan(op('not', guarded))).toEqual({
      not: { gt: [{ ref: 'resource.attributes.amount' }, 10000] },
    })
  })

  it('reads the tenant and the id', () => {
    const id = op(
      'if',
      op('eq', name('request.resource.attr.bd_has_id'), val(true)),
      name('request.resource.id'),
      val(null),
    )
    expect(
      conditionFromPlan(op('and', op('eq', attr('bd_tenant'), val('t1')), op('ne', id, val('x')))),
    ).toEqual({
      and: [{ eq: [{ ref: 'resource.tenant' }, 't1'] }, { ne: [{ ref: 'resource.id' }, 'x'] }],
    })
  })

  it('reads `in` with a list guard', () => {
    const tags = attr('tags')
    expect(conditionFromPlan(op('and', isType(tags, 'list'), op('in', val('u1'), tags)))).toEqual({
      in: ['u1', { ref: 'resource.attributes.tags' }],
    })
  })

  it('throws UnsupportedPlanError for an operator that the plan grammar does not have', () => {
    expect(() => conditionFromPlan(op('startsWith', attr('name'), val('a')))).toThrow(
      UnsupportedPlanError,
    )
  })
})

describe('refCel', () => {
  it('writes each reference of SPEC 11.3 as CEL', () => {
    expect(refCel('principal.id')).toBe('P.id')
    expect(refCel('resource.id')).toBe('(R.attr.bd_has_id == true ? R.id : null)')
    expect(refCel('principal.tenant')).toBe('(has(P.attr.bd_tenant) ? P.attr.bd_tenant : null)')
    expect(refCel('resource.tenant')).toBe('(has(R.attr.bd_tenant) ? R.attr.bd_tenant : null)')
    expect(refCel('principal.attributes.role')).toBe('(has(P.attr.role) ? P.attr.role : null)')
    expect(refCel('resource.attributes.label')).toBe('(has(R.attr.label) ? R.attr.label : null)')
    expect(refCel('context.hour')).toBe(
      '(has(P.attr.bd_context.hour) ? P.attr.bd_context.hour : null)',
    )
  })

  it('rejects a path that is not a reference', () => {
    for (const path of [
      'context',
      'context.a.b',
      'other.id',
      'resource.attributes',
      'resource.x.y',
    ]) {
      expect(() => refCel(path)).toThrow(`Authz: "${path}" is not a reference of SPEC 11.3.`)
    }
  })
})

describe('conditionFromPlan, more cases', () => {
  const ref = { ref: 'resource.attributes.n' }

  it('reads each comparison operator', () => {
    const table: [string, string][] = [
      ['lt', 'lt'],
      ['le', 'lte'],
      ['lte', 'lte'],
      ['gt', 'gt'],
      ['ge', 'gte'],
      ['gte', 'gte'],
    ]
    for (const [operator, expected] of table) {
      expect(conditionFromPlan(op(operator, attr('n'), val(1)))).toEqual({ [expected]: [ref, 1] })
    }
  })

  it('reads ne, in, not and or', () => {
    expect(conditionFromPlan(op('ne', attr('n'), val(1)))).toEqual({ ne: [ref, 1] })
    expect(conditionFromPlan(op('in', attr('n'), val(['a', 'b'])))).toEqual({
      in: [ref, ['a', 'b']],
    })
    expect(conditionFromPlan(op('not', op('eq', attr('n'), val(1))))).toEqual({
      not: { eq: [ref, 1] },
    })
    expect(
      conditionFromPlan(op('or', op('eq', attr('n'), val(1)), op('eq', attr('n'), val(2)))),
    ).toEqual({ or: [{ eq: [ref, 1] }, { eq: [ref, 2] }] })
  })

  it('reads a boolean value as a condition', () => {
    expect(conditionFromPlan(val(true))).toBe(true)
    expect(conditionFromPlan(op('not', val(true)))).toBe(false)
  })

  it('keeps a number guard that no comparison implies', () => {
    const x = attr('n')
    const guard = op('or', op('or', isType(x, 'int'), isType(x, 'uint')), isType(x, 'double'))
    expect(conditionFromPlan(op('and', guard, op('eq', x, val(1))))).toEqual({
      and: [{ eq: [ref, 1] }, { or: [{ lt: [ref, 0] }, { gte: [ref, 0] }] }],
    })
  })

  it('reads an or of number guards on different values as two conditions', () => {
    const guards = op('or', isType(attr('a'), 'int'), isType(attr('b'), 'int'))
    const number = (n: string) => {
      const r = { ref: `resource.attributes.${n}` }
      return { or: [{ lt: [r, 0] }, { gte: [r, 0] }] }
    }
    expect(conditionFromPlan(guards)).toEqual({ or: [number('a'), number('b')] })
  })

  it('rejects a list guard with no `in`', () => {
    expect(() => conditionFromPlan(isType(attr('t'), 'list'))).toThrow(/list type test/)
  })

  it('rejects values and variables that a plan cannot hold', () => {
    expect(() => conditionFromPlan(val({ a: 1 }))).toThrow(/the value \{"a":1\}/)
    expect(() => conditionFromPlan(val([{ a: 1 }]))).toThrow(UnsupportedPlanError)
    expect(() => conditionFromPlan(val('x'))).toThrow(/a value where a condition must be/)
    expect(() => conditionFromPlan(op('eq', name('foo'), val(1)))).toThrow(/the variable foo/)
    expect(() => conditionFromPlan(op('eq', name('R.attr.bd_has_id'), val(1)))).toThrow(/bd_has_id/)
    expect(() => conditionFromPlan(op('eq', op('not', val(true)), val(1)))).toThrow(
      /a condition where a value must be/,
    )
  })

  it('reads the short variable form and the resource id', () => {
    expect(conditionFromPlan(op('eq', name('R.id'), val('a')))).toEqual({
      eq: [{ ref: 'resource.id' }, 'a'],
    })
  })

  it('rejects a conditional value that is not the "missing is null" pattern', () => {
    const bad = op('if', op('eq', name('R.attr.x'), val(1)), name('R.attr.y'), val(null))
    expect(() => conditionFromPlan(op('eq', bad, val(1)))).toThrow(/a conditional value/)
    const notNull = op('if', op('has', name('R.attr.y')), name('R.attr.y'), val(1))
    expect(() => conditionFromPlan(op('eq', notNull, val(1)))).toThrow(/a conditional value/)
    const noOperand = op('if', op('has', name('R.attr.y')), op('not', val(true)), val(null))
    expect(() => conditionFromPlan(op('eq', noOperand, val(1)))).toThrow(/a conditional value/)
  })

  it('does not read a type test as a guard when the types are other', () => {
    const x = attr('n')
    expect(() => conditionFromPlan(isType(x, 'string'))).toThrow(UnsupportedPlanError)
  })

  it('reads the test of a conditional value before its value', () => {
    // An `eq` test with no operands is a TypeError of the test, before the value is read.
    const badTest = op('if', op('eq'), name('R.attr.unknown!'), val(null))
    expect(() => conditionFromPlan(op('eq', badTest, val(1)))).toThrow(TypeError)
    const badValue = op('if', op('has', name('R.attr.y')), name('R.attr.unknown!'), val(null))
    expect(() => conditionFromPlan(op('eq', badValue, val(1)))).toThrow(UnsupportedPlanError)
  })

  it('holds conditional values that are nested as deep as before', () => {
    // Each level of nesting uses one stack frame, as it did before the health refactor.
    let node: PlanNode = name('R.attr.y')
    for (let i = 0; i < 3500; i++) node = op('if', op('has', name('R.attr.y')), node, val(null))
    expect(conditionFromPlan(op('eq', node, val(1)))).toEqual({
      eq: [{ ref: 'resource.attributes.y' }, 1],
    })
  })
})
