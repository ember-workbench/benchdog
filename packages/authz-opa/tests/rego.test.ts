import { UnsupportedPlanError } from '@benchdog-ts/authz'
import type { Condition, Policy } from '@benchdog-ts/authz'
import { describe, expect, it } from 'vitest'

import { compileRego } from '../src/rego.js'
import { conditionFromCompile, regoModule } from '../src/index.js'
import type { CompileResult, Term } from '../src/index.js'

// Terms in the shape of the OPA Compile API (`/v1/compile`).
const v = (value: string): Term => ({ type: 'var', value })
const s = (value: string): Term => ({ type: 'string', value })
const n = (value: number): Term => ({ type: 'number', value })
const ref = (...parts: string[]): Term => ({
  type: 'ref',
  value: [v(parts[0]!), ...parts.slice(1).map(s)],
})
const op = (name: string): Term => ({
  type: 'ref',
  value: name.split('.').map((p, i) => (i === 0 ? v(p) : s(p))),
})
const get = (key: string, root = 'attributes'): Term => ({
  type: 'call',
  value: [
    op('object.get'),
    root === 'attributes' ? ref('input', 'resource', 'attributes') : ref('input', 'resource'),
    s(key),
    { type: 'null', value: {} },
  ],
})

describe('regoModule', () => {
  const module = regoModule(
    {
      roles: { viewer: { permissions: ['invoice.read'] } },
      rules: [
        {
          name: 'big',
          effect: 'deny',
          permissions: ['invoice.approve'],
          when: { gt: [{ ref: 'resource.attributes.amount' }, 10000] },
        },
      ],
    },
    'benchdog.authz',
  )

  it('declares the package and the Rego v1 syntax', () => {
    expect(module).toMatch(/^package benchdog\.authz$/m)
    expect(module).toContain('import rego.v1')
  })

  it('reads a missing value as null (SPEC 11.3)', () => {
    expect(module).toContain('object.get(input.resource.attributes, "amount", null)')
  })

  it('compares only numbers', () => {
    expect(module).toContain('bd_gt(a, b) if {\n\tis_number(a)\n\tis_number(b)\n\ta > b\n}')
  })

  it('rejects a reference that SPEC 11.3 does not define', () => {
    expect(() =>
      regoModule(
        {
          roles: {},
          rules: [
            {
              name: 'x',
              effect: 'allow',
              permissions: ['*'],
              when: { eq: [{ ref: 'resource.kind' }, 'a'] },
            },
          ],
        },
        'benchdog.authz',
      ),
    ).toThrow(/resource\.kind/)
  })
})

describe('conditionFromCompile', () => {
  it('reads no query as false and an empty query as true', () => {
    expect(conditionFromCompile({ result: {} })).toBe(false)
    expect(conditionFromCompile({ result: { queries: [[]] } })).toBe(true)
  })

  it('reads object.get with a value as an equality', () => {
    const result: CompileResult = {
      result: { queries: [[{ index: 0, terms: [...(get('ownerId').value as Term[]), s('u1')] }]] },
    }
    expect(conditionFromCompile(result)).toEqual({
      eq: [{ ref: 'resource.attributes.ownerId' }, 'u1'],
    })
  })

  it('drops the is_number guard of a comparison', () => {
    const result: CompileResult = {
      result: {
        queries: [
          [
            { index: 0, terms: [op('is_number'), get('amount')] },
            { index: 1, terms: [op('gt'), get('amount'), n(10000)] },
          ],
        ],
      },
    }
    expect(conditionFromCompile(result)).toEqual({
      gt: [{ ref: 'resource.attributes.amount' }, 10000],
    })
  })

  it('reads two queries as or, and a negated support rule as not', () => {
    const result: CompileResult = {
      result: {
        queries: [
          [{ index: 0, terms: [op('eq'), get('tenant', 'resource'), s('t1')] }],
          [{ index: 0, negated: true, terms: ref('data', 'partial', '__not1__') }],
        ],
        support: [
          {
            package: { path: [v('data'), s('partial')] },
            rules: [
              {
                head: { name: '__not1__', value: { type: 'boolean', value: true } },
                body: [{ index: 0, terms: [op('neq'), get('visibility'), s('public')] }],
              },
            ],
          },
        ],
      },
    }
    expect(conditionFromCompile(result)).toEqual({
      or: [
        { eq: [{ ref: 'resource.tenant' }, 't1'] },
        { not: { ne: [{ ref: 'resource.attributes.visibility' }, 'public'] } },
      ],
    })
  })

  it('follows a variable that object.get binds', () => {
    const result: CompileResult = {
      result: {
        queries: [
          [
            { index: 0, terms: [...(get('team').value as Term[]), v('__local0__')] },
            {
              index: 1,
              terms: [
                op('internal.member_2'),
                v('__local0__'),
                { type: 'array', value: [s('a'), s('b')] },
              ],
            },
          ],
        ],
      },
    }
    expect(conditionFromCompile(result)).toEqual({
      in: [{ ref: 'resource.attributes.team' }, ['a', 'b']],
    })
  })

  it('throws UnsupportedPlanError for a built-in that the plan grammar does not have', () => {
    const result: CompileResult = {
      result: { queries: [[{ index: 0, terms: [op('startswith'), get('name'), s('a')] }]] },
    }
    expect(() => conditionFromCompile(result)).toThrow(UnsupportedPlanError)
  })
})

describe('regoModule: full output', () => {
  const policy: Policy = {
    roles: { viewer: { permissions: ['invoice.read'] }, admin: { permissions: ['*'] } },
    rules: [
      {
        name: 'big',
        effect: 'deny' as const,
        permissions: ['invoice.approve'],
        when: {
          and: [
            { gt: [{ ref: 'resource.attributes.amount' }, 10000] },
            { not: { eq: [{ ref: 'principal.id' }, 'u1'] } },
          ],
        },
      },
      {
        name: 'own',
        effect: 'allow' as const,
        permissions: ['invoice.*'],
        when: {
          or: [
            { eq: [{ ref: 'resource.tenant' }, { ref: 'principal.tenant' }] },
            { in: [{ ref: 'context.ip' }, ['a', 'b']] },
            { ne: [{ ref: 'principal.attributes.team' }, 'x'] },
            { lt: [1, 2] },
            { lte: [1, 2] },
            { gte: [1, 2] },
            true,
            false,
          ],
        },
      },
    ],
  }

  it('writes the same module as before', () => {
    expect(regoModule(policy, 'benchdog.authz')).toMatchSnapshot()
  })

  it('names the Rego rule of each policy rule', () => {
    expect(compileRego(policy, 'p').names.when).toEqual(
      new Map([
        ['big', 'bd_c0'],
        ['own', expect.stringMatching(/^bd_c\d+$/)],
      ]),
    )
  })

  it('rejects a condition that SPEC 11.3 does not define', () => {
    const bad = {
      roles: {},
      rules: [{ name: 'x', effect: 'allow' as const, permissions: ['*'], when: { like: [1, 2] } }],
    }
    expect(() => regoModule(bad as never, 'p')).toThrow(
      'Authz: "like" is not a condition of SPEC 11.3.',
    )
  })

  it('writes each kind of reference', () => {
    const mod = regoModule(
      {
        roles: {},
        rules: [
          {
            name: 'r',
            effect: 'allow' as const,
            permissions: ['*'],
            when: {
              and: [
                { eq: [{ ref: 'context.ip' }, 'a'] },
                { eq: [{ ref: 'principal.attributes.team' }, 'a'] },
                { eq: [{ ref: 'resource.id' }, 'a'] },
              ],
            },
          },
        ],
      },
      'p',
    )
    expect(mod).toContain('object.get(input.context, "ip", null)')
    expect(mod).toContain('object.get(input.principal.attributes, "team", null)')
    expect(mod).toContain('object.get(input.resource, "id", null)')
  })

  it.each(['context.a.b', 'principal.name', 'resource.attributes', 'other.id', 'principal'])(
    'rejects the reference %s',
    path => {
      const bad: Policy = {
        roles: {},
        rules: [
          {
            name: 'x',
            effect: 'allow' as const,
            permissions: ['*'],
            when: { eq: [{ ref: path }, 1] },
          },
        ],
      }
      expect(() => regoModule(bad, 'p')).toThrow(
        `Authz: "${path}" is not a reference of SPEC 11.3.`,
      )
    },
  )
})

describe('conditionFromCompile: more cases', () => {
  const q = (...terms: Term[][]): CompileResult => ({
    result: { queries: [terms.map((t, index) => ({ index, terms: t }))] },
  })
  const unsupported = (r: CompileResult) => () => conditionFromCompile(r)

  it('reads a boolean term', () => {
    expect(
      conditionFromCompile({
        result: { queries: [[{ index: 0, terms: { type: 'boolean', value: false } }]] },
      }),
    ).toBe(false)
  })

  it('rejects a term that is not a rule', () => {
    const r = { result: { queries: [[{ index: 0, terms: s('x') }]] } }
    expect(unsupported(r)).toThrow(UnsupportedPlanError)
    const r2 = { result: { queries: [[{ index: 0, terms: ref('data', 'nope') }]] } }
    expect(unsupported(r2)).toThrow(/the term/)
  })

  it('reads eq of two values, and drops it when a side is free', () => {
    expect(conditionFromCompile(q([op('eq'), s('a'), n(1)]))).toEqual({ eq: ['a', 1] })
    expect(conditionFromCompile(q([op('equal'), v('x'), v('y')]))).toBe(true)
  })

  it('reads comparison operators', () => {
    for (const name of ['lt', 'lte', 'gt', 'gte'])
      expect(conditionFromCompile(q([op(name), n(1), n(2)]))).toEqual({ [name]: [1, 2] })
    expect(conditionFromCompile(q([op('neq'), n(1), n(2)]))).toEqual({ ne: [1, 2] })
  })

  it('rejects a free variable in a comparison', () => {
    expect(unsupported(q([op('gt'), v('x'), n(2)]))).toThrow(
      'OPA: the plan has a free variable, which a query plan cannot hold.',
    )
  })

  it('reads object.get with a free output as no condition', () => {
    expect(conditionFromCompile(q([...(get('a').value as Term[]), v('z')]))).toBe(true)
  })

  it('reads a list of literals and rejects other lists', () => {
    expect(
      conditionFromCompile(
        q([
          op('internal.member_2'),
          s('a'),
          { type: 'array', value: [s('a'), { type: 'null', value: null }] },
        ]),
      ),
    ).toEqual({ in: ['a', ['a', null]] })
    expect(
      unsupported(q([op('internal.member_2'), s('a'), { type: 'array', value: [v('x')] }])),
    ).toThrow('a list that is not of literals')
  })

  it('rejects a term that has no value form', () => {
    expect(unsupported(q([op('eq'), { type: 'object', value: [] }, n(1)]))).toThrow(/the term/)
    expect(
      unsupported(
        q([
          op('eq'),
          {
            type: 'call',
            value: [op('count'), ref('input', 'x'), s('k'), { type: 'null', value: null }],
          },
          n(1),
        ]),
      ),
    ).toThrow(/the term/)
  })

  it('rejects a reference outside input.resource', () => {
    expect(unsupported(q([op('eq'), ref('input', 'principal', 'id'), n(1)]))).toThrow(
      'the reference input.principal.id',
    )
    expect(unsupported(q([op('eq'), ref('input', 'resource', 'x', 'y'), n(1)]))).toThrow(
      /the reference/,
    )
    expect(conditionFromCompile(q([op('eq'), ref('input', 'resource', 'id'), s('a')]))).toEqual({
      eq: [{ ref: 'resource.id' }, 'a'],
    })
  })

  it('keeps an is_array guard only when in uses the value', () => {
    const a = get('team')
    expect(
      conditionFromCompile(q([op('is_array'), a], [op('internal.member_2'), s('a'), a])),
    ).toEqual({ in: ['a', { ref: 'resource.attributes.team' }] })
    expect(unsupported(q([op('is_array'), a]))).toThrow('a type test (is_array)')
  })

  it('writes a number guard as a tautology when no comparison uses the value', () => {
    expect(conditionFromCompile(q([op('is_number'), get('amount')]))).toEqual({
      or: [
        { lt: [{ ref: 'resource.attributes.amount' }, 0] },
        { gte: [{ ref: 'resource.attributes.amount' }, 0] },
      ],
    })
  })

  it('rejects a number guard of a free variable', () => {
    expect(unsupported(q([op('is_number'), v('x')]))).toThrow('a type test (is_number)')
  })

  it('reads a negated type test', () => {
    const neg = (name: string, t: Term): CompileResult => ({
      result: { queries: [[{ index: 0, negated: true, terms: [op(name), t] }]] },
    })
    expect(conditionFromCompile(neg('is_number', get('amount')))).toEqual({
      not: {
        or: [
          { lt: [{ ref: 'resource.attributes.amount' }, 0] },
          { gte: [{ ref: 'resource.attributes.amount' }, 0] },
        ],
      },
    })
    expect(unsupported(neg('is_array', get('amount')))).toThrow('a type test (is_array)')
    expect(unsupported(neg('is_number', v('x')))).toThrow('a type test (is_number)')
  })

  it('binds a variable with assign and uses it in either order', () => {
    const lt = [op('lt'), get('k'), v('x')]
    for (const bind of [
      [op('assign'), v('x'), n(5)],
      [op('eq'), n(5), v('x')],
      [op('equal'), v('x'), n(5)],
    ])
      expect(conditionFromCompile(q(bind, lt))).toEqual({
        lt: [{ ref: 'resource.attributes.k' }, 5],
      })
  })

  it('does not bind from a negated expression', () => {
    // `not x = 5` does not make `x` 5, so the comparison with `x` has no value.
    const r: CompileResult = {
      result: {
        queries: [
          [
            { index: 0, negated: true, terms: [op('eq'), v('x'), n(5)] },
            { index: 1, terms: [op('lt'), get('k'), v('x')] },
          ],
        ],
      },
    }
    expect(unsupported(r)).toThrow('a free variable')
  })

  it('rejects an unknown built-in', () => {
    expect(unsupported(q([op('sum'), n(1)]))).toThrow(
      'OPA: the plan has the built-in sum, which a query plan cannot hold.',
    )
  })

  it('holds a condition that is nested as deep as before', () => {
    // Each level of nesting uses one stack frame, as it did before the health refactor.
    let when: Condition = { eq: [1, 1] }
    for (let i = 0; i < 4000; i++) when = { not: when }
    const text = regoModule(
      { roles: {}, rules: [{ name: 'deep', effect: 'allow', permissions: ['a.b'], when }] },
      'benchdog.authz',
    )
    expect(text).toContain('bd_c3999')
  })
})
