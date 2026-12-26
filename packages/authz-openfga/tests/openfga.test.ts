import { describe, expect, it } from 'vitest'

import { objectId, openFgaModel, patternChain, readsResource, refCel } from '../src/index.js'

describe('objectId', () => {
  it('escapes the characters that OpenFGA ids cannot hold', () => {
    expect(objectId('invoice.*')).toBe('invoice.%2A')
    expect(objectId('*')).toBe('%2A')
    expect(objectId('a:b#c d%')).toBe('a%3Ab%23c%20d%25')
  })
})

describe('patternChain', () => {
  it('links a permission to each pattern that matches it (SPEC 11.1)', () => {
    expect(patternChain('invoice.read')).toEqual([
      { user: 'permission:invoice.%2A', relation: 'parent', object: 'permission:invoice.read' },
      { user: 'permission:%2A', relation: 'parent', object: 'permission:invoice.%2A' },
    ])
    expect(patternChain('a.b.c').map(t => t.object)).toEqual([
      'permission:a.b.c',
      'permission:a.b.%2A',
      'permission:a.%2A',
    ])
  })
})

describe('refCel', () => {
  it('reads a missing value as null, with any key', () => {
    expect(refCel('resource.attributes.a-b')).toBe(
      'dyn("a-b" in resource.attributes ? resource.attributes["a-b"] : null)',
    )
    expect(refCel('context.hour')).toBe('dyn("hour" in context ? context["hour"] : null)')
  })
})

describe('readsResource', () => {
  it('is true when a condition reads the resource', () => {
    expect(readsResource({ not: { eq: [{ ref: 'resource.id' }, 'x'] } })).toBe(true)
    expect(readsResource({ eq: [{ ref: 'context.freeze' }, true] })).toBe(false)
  })
})

describe('openFgaModel', () => {
  const { model, tuples } = openFgaModel({
    roles: { viewer: { permissions: ['invoice.read'] } },
    rules: [
      {
        name: 'freeze',
        effect: 'deny',
        permissions: ['invoice.*'],
        when: { eq: [{ ref: 'context.freeze' }, true] },
      },
      {
        name: 'own',
        effect: 'allow',
        permissions: ['invoice.read'],
        when: { eq: [{ ref: 'resource.attributes.ownerId' }, { ref: 'principal.id' }] },
      },
    ],
  })

  it('has a CEL condition for each rule', () => {
    expect(Object.keys(model.conditions ?? {})).toEqual(['bd_rule_0', 'bd_rule_1'])
  })

  it('writes the roles and the rules as tuples', () => {
    expect(tuples).toContainEqual({
      user: 'role:viewer#assignee',
      relation: 'granted',
      object: 'permission:invoice.read',
    })
    expect(tuples).toContainEqual({
      user: 'user:*',
      relation: 'active',
      object: 'rule:0',
      condition: { name: 'bd_rule_0' },
    })
    expect(tuples).toContainEqual({
      user: 'rule:0#active',
      relation: 'denied',
      object: 'permission:invoice.%2A',
    })
  })

  it('puts a rule that reads the resource on the relations for the plan', () => {
    expect(tuples).toContainEqual({
      user: 'rule:1#active',
      relation: 'granted_r',
      object: 'permission:invoice.read',
    })
    expect(tuples).toContainEqual({
      user: 'rule:1#linked',
      relation: 'granted_r_any',
      object: 'permission:invoice.read',
    })
  })
})

describe('refCel errors', () => {
  it('reads the id and tenant of the principal and the resource', () => {
    expect(refCel('principal.id')).toBe('dyn("id" in principal ? principal["id"] : null)')
    expect(refCel('resource.tenant')).toBe('dyn("tenant" in resource ? resource["tenant"] : null)')
    expect(refCel('principal.attributes.role')).toBe(
      'dyn("role" in principal.attributes ? principal.attributes["role"] : null)',
    )
  })

  it('throws for a path that is not a reference of SPEC 11.3', () => {
    for (const path of [
      'foo',
      'context',
      'context.a.b',
      'principal.name',
      'resource.attributes',
      'principal.attributes.a.b',
      'principal.foo.bar',
    ])
      expect(() => refCel(path)).toThrow(`Authz: "${path}" is not a reference of SPEC 11.3.`)
  })
})

describe('readsResource nesting', () => {
  it('finds a resource reference in arrays and objects, and skips plain values', () => {
    expect(
      readsResource({
        and: [{ eq: [{ ref: 'context.a' }, 1] }, { eq: [{ ref: 'resource.id' }, 1] }],
      }),
    ).toBe(true)
    expect(readsResource({ in: [{ ref: 'principal.id' }, ['a', 'b']] })).toBe(false)
  })
})

describe('openFgaModel shape', () => {
  it('has the same model and tuples as before for a policy with a role and two rules', () => {
    expect(
      openFgaModel({
        roles: { 'a b': { permissions: ['x.y', '*'] }, viewer: { permissions: [] } },
        rules: [
          {
            name: 'one',
            effect: 'deny',
            permissions: ['x.*', 'z'],
            when: { eq: [{ ref: 'resource.id' }, 'q'] },
          },
          {
            name: 'two',
            effect: 'allow',
            permissions: ['z'],
            when: { eq: [{ ref: 'context.k' }, 1] },
          },
        ],
      }),
    ).toMatchSnapshot()
  })

  it('has only the entry point when the policy has no rules', () => {
    expect(openFgaModel({ roles: {}, rules: [] })).toMatchSnapshot()
  })

  it('gives each model its own objects', () => {
    const policy = { roles: {}, rules: [] }
    const first = openFgaModel(policy).model
    const expected = structuredClone(openFgaModel(policy).model)
    const perm = first.type_definitions.find(t => t.type === 'permission')!
    const role = first.type_definitions.find(t => t.type === 'role')!
    // A change of one model must not reach the next model, or another relation of the same one.
    ;(role.relations!.assignee as { this: Record<string, unknown> }).this.changed = true
    perm.metadata!.relations!.denied!.directly_related_user_types!.push({ type: 'x' })
    perm.metadata!.relations!.granted_r_any!.directly_related_user_types![0]!.relation = 'changed'
    expect(openFgaModel(policy).model).toEqual(expected)
    expect(perm.metadata!.relations!.denied_r!.directly_related_user_types).toEqual([
      { type: 'rule', relation: 'active' },
    ])
    expect(perm.metadata!.relations!.granted!.directly_related_user_types![2]).toEqual({
      type: 'rule',
      relation: 'active',
    })
  })
})
