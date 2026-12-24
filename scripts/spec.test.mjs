// Checks spec/: every vector file is valid against the JSON Schemas, and the schemas refuse the
// mistakes that the spec says a writer must refuse.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { describe, it } from 'node:test'

import Ajv2020 from 'ajv/dist/2020.js'
import addFormats from 'ajv-formats'
import { parse as parseYaml } from 'yaml'

const spec = new URL('../spec/', import.meta.url)
const json = path => JSON.parse(readFileSync(new URL(path, spec), 'utf8'))

const ajv = new Ajv2020({ allErrors: true, strict: true, allowUnionTypes: true })
addFormats(ajv)
for (const dir of ['schema/', 'schema/authz/', 'schema/migrate/']) {
  for (const file of readdirSync(new URL(dir, spec))) {
    if (file.endsWith('.json')) ajv.addSchema(json(`${dir}${file}`))
  }
}
const schema = name =>
  ajv.getSchema(`https://ember-workbench.dev/benchdog/schema/${name}.schema.json`)

const valid = (name, value) => {
  const validate = schema(name)
  const ok = validate(value)
  return { ok, errors: ajv.errorsText(validate.errors) }
}

describe('evaluation vectors', () => {
  for (const file of readdirSync(new URL('vectors/eval/', spec))) {
    const doc = json(`vectors/eval/${file}`)

    if (doc.schemaValid === false) {
      it(`${file} has a flag set that the schema refuses`, () => {
        assert.equal(valid('flagset', doc.flagSet).ok, false)
      })
    } else {
      it(`${file} has a valid flag set`, () => {
        const { ok, errors } = valid('flagset', doc.flagSet)
        assert.ok(ok, errors)
      })
    }

    it(`${file} has a key that matches each flag`, () => {
      for (const [key, flag] of Object.entries(doc.flagSet.flags)) assert.equal(flag.key, key)
    })

    it(`${file} has unique case names`, () => {
      const names = doc.cases.map(c => c.name)
      assert.equal(new Set(names).size, names.length)
    })
  }
})

describe('audit vectors', () => {
  const doc = json('vectors/audit.json')

  it('each sealed entry is a valid audit entry', () => {
    for (const { entry, hash } of doc.entries) {
      const { ok, errors } = valid('audit-entry', { ...entry, hash })
      assert.ok(ok, errors)
    }
  })
})

describe('flag schema refuses', () => {
  const refuses = flag => assert.equal(valid('flag', flag).ok, false)

  it('an unknown expression function', () =>
    refuses({ key: 'x', gates: { expression: { Eval: ['1'] } } }))
  it('an expression object with two functions', () =>
    refuses({ key: 'x', gates: { expression: { All: [true], Any: [true] } } }))
  it('an empty All', () => refuses({ key: 'x', gates: { expression: { All: [] } } }))
  it('an empty Any inside a rule', () =>
    refuses({
      key: 'x',
      rules: [{ id: 'r', expression: { Any: [] }, serve: { variation: 'on' } }],
    }))
  it('a percentage over 100', () => refuses({ key: 'x', gates: { percentageOfActors: 101 } }))
  it('a string flag without variations', () => refuses({ key: 'x', type: 'string' }))
  it('a string flag with a number value', () =>
    refuses({
      key: 'x',
      type: 'string',
      variations: [{ key: 'a', value: 1 }],
      offVariation: 'a',
      onVariation: 'a',
    }))
  it('a flag key with capitals', () => refuses({ key: 'NewCheckout' }))
  it('an unknown field', () => refuses({ key: 'x', gate: {} }))
  it('an empty owner', () => refuses({ key: 'x', owner: '' }))
  it('an owner over 200 characters', () => refuses({ key: 'x', owner: 'a'.repeat(201) }))
})

describe('flag schema accepts', () => {
  it('the smallest flag', () => assert.ok(valid('flag', { key: 'x' }).ok))
  it('an owner', () => assert.ok(valid('flag', { key: 'x', owner: 'payments@example.com' }).ok))
  it('a single argument that is not an array', () =>
    assert.ok(valid('flag', { key: 'x', gates: { expression: { Property: 'plan' } } }).ok))
})

describe('openapi.yaml', () => {
  const doc = parseYaml(readFileSync(new URL('openapi.yaml', spec), 'utf8'))

  const refs = []
  const walk = node => {
    if (Array.isArray(node)) node.forEach(walk)
    else if (node && typeof node === 'object') {
      if (typeof node.$ref === 'string') refs.push(node.$ref)
      Object.values(node).forEach(walk)
    }
  }
  walk(doc)

  const resolve = (root, pointer) =>
    pointer
      .split('/')
      .slice(1)
      .reduce((node, part) => node?.[part.replaceAll('~1', '/').replaceAll('~0', '~')], root)

  it('is OpenAPI 3.1 with paths', () => {
    assert.equal(doc.openapi, '3.1.0')
    assert.ok(Object.keys(doc.paths).length > 0)
  })

  it('has a target for each $ref', () => {
    assert.ok(refs.length > 0)
    for (const ref of refs) {
      const [file, pointer = ''] = ref.split('#')
      const root = file ? json(file) : doc
      assert.notEqual(resolve(root, `#${pointer}`), undefined, `${ref} has no target`)
    }
  })

  it('has a unique operationId for each operation', () => {
    const ids = Object.values(doc.paths).flatMap(item =>
      Object.values(item)
        .filter(op => op && typeof op === 'object' && 'operationId' in op)
        .map(op => op.operationId),
    )
    assert.equal(new Set(ids).size, ids.length)
  })
})

describe('authz vectors (SPEC 11)', () => {
  const authz = name => json(`vectors/authz/${name}.json`)
  const authzValid = (name, value) => valid(`authz/${name}`, value)
  const ok = (name, value) => {
    const { ok, errors } = authzValid(name, value)
    assert.ok(ok, errors)
  }
  const uniqueNames = cases => {
    const names = cases.map(c => c.name)
    assert.equal(new Set(names).size, names.length)
  }

  it('AUTHZ_VERSION is a version number', () =>
    assert.match(readFileSync(new URL('AUTHZ_VERSION', spec), 'utf8').trim(), /^\d+$/))

  for (const name of ['decide', 'plan']) {
    const doc = authz(name)
    it(`${name}.json has a valid policy`, () => ok('policy', doc.policy))
    it(`${name}.json has unique case names`, () => uniqueNames(doc.cases))
    it(`${name}.json has valid principals and contexts`, () => {
      for (const c of doc.cases) {
        ok('principal', c.principal)
        assert.equal(typeof c.context, 'object')
      }
    })
  }

  it('decide.json has valid resources and decisions', () => {
    for (const c of authz('decide').cases) {
      ok('resource', c.resource)
      ok('decision', c.expect)
    }
  })

  it('plan.json has valid samples, and matches only sample ids', () => {
    for (const c of authz('plan').cases) {
      const ids = c.resources.map(r => {
        ok('resource', r)
        assert.equal(r.kind, c.kind)
        return r.id
      })
      assert.ok(['always', 'never', 'condition'].includes(c.expect.plan))
      for (const id of c.expect.matches) assert.ok(ids.includes(id), `${c.name}: ${id}`)
    }
  })

  it('names only known engines in `unsupported` (SPEC 11.9)', () => {
    const engines = ['casbin', 'cerbos', 'opa', 'openfga']
    for (const name of ['decide', 'plan'])
      for (const c of authz(name).cases)
        for (const e of c.unsupported ?? []) assert.ok(engines.includes(e), `${c.name}: ${e}`)
  })

  it('marks each plan case that reads a resource attribute as unsupported for OpenFGA', () => {
    const doc = authz('plan')
    const reads = c => {
      const rules = doc.policy.rules.filter(r =>
        r.permissions.some(p => p === '*' || p === `${c.kind}.${c.action}` || p === `${c.kind}.*`),
      )
      return rules.some(r => JSON.stringify(r.when).includes('"resource.'))
    }
    const expected = doc.cases.filter(c => reads(c) && c.expect.plan === 'condition')
    for (const c of expected) assert.ok(c.unsupported?.includes('openfga'), c.name)
  })

  it('audit.json has valid authz audit entries (SPEC 11.10)', () => {
    const doc = authz('audit')
    for (const e of doc.entries) ok('audit-entry', { ...e.entry, hash: e.hash })
    for (const c of doc.chains) for (const e of c.entries) ok('audit-entry', e)
  })

  it('merge.json has valid grants and sorted roles', () => {
    const doc = authz('merge')
    uniqueNames(doc.cases)
    for (const c of doc.cases) {
      for (const g of c.grants) ok('grant', g)
      assert.deepEqual(c.roles, [...c.roles].sort())
    }
  })

  it('claims.json has a source for each IdP and a valid principal for each case', () => {
    const doc = authz('claims')
    uniqueNames(doc.cases)
    for (const c of doc.cases) {
      assert.ok(doc.idps[c.idp]?.source, c.idp)
      ok('principal', c.expect)
    }
  })
})

describe('authz schemas refuse', () => {
  const refuses = (name, value) => assert.equal(valid(`authz/${name}`, value).ok, false)
  const policy = rule => ({ roles: {}, rules: [rule] })
  const rule = when => ({ name: 'r', effect: 'deny', permissions: ['a.b'], when })

  it('an unknown condition operator', () => refuses('policy', policy(rule({ like: ['a', 'b'] }))))
  it('a condition object with two operators', () =>
    refuses('policy', policy(rule({ eq: [1, 1], ne: [1, 2] }))))
  it('a comparison with one operand', () => refuses('policy', policy(rule({ eq: [1] }))))
  it('an empty and', () => refuses('policy', policy(rule({ and: [] }))))
  it('a reference to an unknown root', () =>
    refuses('policy', policy(rule({ eq: [{ ref: 'request.ip' }, 1] }))))
  it('a reference with a nested key', () =>
    refuses('policy', policy(rule({ eq: [{ ref: 'resource.attributes.a.b' }, 1] }))))
  it('an object literal', () => refuses('policy', policy(rule({ eq: [{ a: 1 }, 1] }))))
  it('a bad permission pattern', () =>
    refuses('policy', { roles: { r: { permissions: ['a.*.b'] } }, rules: [] }))
  it('a rule with no name', () =>
    refuses('policy', {
      roles: {},
      rules: [{ effect: 'allow', permissions: ['a.b'], when: true }],
    }))
  it('an ALLOW decision with allow false', () =>
    refuses('decision', { allow: false, reason: 'ALLOW' }))
  it('a principal of an unknown kind', () =>
    refuses('principal', { id: 'u', kind: 'robot', roles: [], attributes: {} }))
  it('a resource grant with no id', () =>
    refuses('grant', { subject: 'u', role: 'r', resource: { kind: 'invoice' } }))
  it('a plan with a condition and a kind', () =>
    refuses('query-plan', { condition: true, plan: 'always' }))
})

describe('migrate vectors', () => {
  const migrate = name => json(`vectors/migrate/${name}.json`)
  const planValid = value => valid('migrate/plan', value)
  const doc = migrate('plan')
  const base = doc.cases[0].plan

  it('each vector file has the version in MIGRATE_VERSION', () => {
    const version = Number(readFileSync(new URL('MIGRATE_VERSION', spec), 'utf8').trim())
    for (const name of [
      'phases',
      'transitions',
      'behaviour',
      'capabilities',
      'plan',
      'backfill',
      'compare',
    ]) {
      assert.equal(migrate(name).specVersion, version, name)
    }
  })

  it('each plan is a valid plan', () => {
    for (const c of [...doc.cases, ...doc.config, ...doc.policy]) {
      const { ok, errors } = planValid(c.plan)
      assert.ok(ok, `${c.name}: ${errors}`)
    }
  })

  it('each phase and status of the vectors is in the migration schema', () => {
    const phases = migrate('phases')
    const defs = json('schema/migrate/migration.schema.json').$defs
    assert.deepEqual(defs.phase.enum, [...phases.phases, 'rolled_back'])
    assert.deepEqual(defs.status.enum, phases.statuses)
  })

  it('each store of the capabilities is a store of the plan schema', () => {
    const stores = json('schema/migrate/plan.schema.json').$defs.store.enum
    assert.deepEqual(Object.keys(migrate('capabilities').stores), stores)
  })

  it('each case name is unique', () => {
    for (const name of ['transitions', 'behaviour', 'backfill', 'compare', 'plan']) {
      const names = migrate(name).cases.map(c => c.name)
      assert.equal(new Set(names).size, names.length, name)
    }
  })

  describe('the plan schema refuses', () => {
    const refuses = patch => assert.equal(planValid({ ...base, ...patch }).ok, false)

    it('a raw SQL operation', () => refuses({ sql: 'UPDATE customers SET name = 1' }))
    it('a transform with a hook and expressions', () =>
      refuses({
        transform: {
          forward: { hook: 'A', columns: { first_name: 'name' } },
          reverse: base.transform.reverse,
        },
      }))
    it('a transform with no reverse', () =>
      refuses({ transform: { forward: base.transform.forward } }))
    it('an unknown shape', () => refuses({ shape: 'copy' }))
    it('an unknown store', () => refuses({ adapter: { migrator: 'rails', store: 'oracle' } }))
    it('an id with capitals', () => refuses({ id: 'SplitName' }))
    it('a column name with a quote', () =>
      refuses({ source: { table: 'customers', columns: ['na"me'] } }))
    it('a table name with a space', () =>
      refuses({ source: { table: 'customers; drop', columns: ['name'] } }))
    it('a ramp step over 100', () => refuses({ verify: { shadowReads: { ramp: [50, 101] } } }))
    it('a batch of zero', () => refuses({ backfill: { batch: 0 } }))
    it('an unknown throttle', () => refuses({ backfill: { throttle: ['cpu'] } }))
    it('a spec version that is not 1', () => refuses({ spec: 2 }))
    it('a deadline that is not a date', () => refuses({ deadline: 'soon' }))
    it('no owner', () => {
      const { owner: _owner, ...rest } = base
      assert.equal(planValid(rest).ok, false)
    })
  })
})
