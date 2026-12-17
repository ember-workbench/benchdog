/**
 * Calls with inputs that the types do not allow, and calls on very deep values. The first version
 * of each function gave a fixed result for them: undefined, a fixed error, or a value. The golden
 * test pins these results, so a refactor cannot change them.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { nextBatch } from '../../src/backfill.js'
import { compareValues } from '../../src/compare.js'
import { cleanupChecklist } from '../../src/compiler/checklist.js'
import { checkPlan, parsePlanText } from '../../src/compiler/load.js'
import { buildManifest } from '../../src/compiler/manifest.js'
import { expandSql } from '../../src/compiler/sql.js'
import { sameTableStatements } from '../../src/compiler/statements.js'
import { crossStoreStatements } from '../../src/compiler/statements-cross.js'
import { twoTableStatements } from '../../src/compiler/statements-two.js'
import { compilePlan } from '../../src/compiler/index.js'
import { splitSql } from '../../src/explain.js'
import { exprColumns, parseExpr, renderExpr } from '../../src/expr.js'
import { gateOpen, transition } from '../../src/phases.js'
import { validatePlan, verifyPolicy } from '../../src/plan.js'
import type { Plan } from '../../src/types.js'

type Call = [string, () => unknown]
type Json = Record<string, unknown>

export const EDGE_CASES: Call[] = []

const add = (label: string, run: () => unknown): void => {
  EDGE_CASES.push([label, run])
}

const VECTORS = fileURLToPath(new URL('../../../../spec/vectors/migrate/compile/', import.meta.url))

function load(name: string): { plan: Json; expressions: never } {
  const text = readFileSync(`${VECTORS}${name}/plan.yaml`, 'utf8')
  const checked = checkPlan(parsePlanText(text))
  if (!checked.ok) throw new Error(`the vector ${name} is not a plan`)
  return {
    plan: structuredClone(checked.plan) as unknown as Json,
    expressions: checked.expressions as never,
  }
}

const as = <T>(value: unknown): T => value as T
const set = (target: unknown, path: string[], value: unknown): void => {
  let at = target as Json
  for (const key of path.slice(0, -1)) at = at[key] as Json
  at[path[path.length - 1]!] = value
}

const POLICY = verifyPolicy(load('sql_normalize_email').plan as unknown as Plan)
const PERSON = { kind: 'person', id: 'a' }
const STYLE = { dialect: 'postgres', paramStyle: 'numbered' } as const

// A gate, an action or a node that the types do not allow.
const ODD = [
  'nope',
  'toString',
  'constructor',
  'valueOf',
  'hasOwnProperty',
  '__proto__',
  '',
  undefined,
  null,
  3,
]
ODD.forEach((name, index) => {
  add(`gate:${index}`, () => gateOpen(as(name), {}, POLICY))
  add(`action:${index}`, () =>
    transition(
      { phase: 'planned', status: 'active' },
      { action: as(name), actor: as(PERSON), to: 'expanded' },
      POLICY,
    ),
  )
  add(`node:${index}`, () => renderExpr(as({ t: name }), { dialect: 'postgres', columns: [] }))
  add(`fn:${index}`, () =>
    renderExpr(as({ t: 'call', fn: name, args: [] }), { dialect: 'postgres', columns: [] }),
  )
  add(`migrator:${index}`, () => {
    const { plan, expressions } = load('sql_normalize_email')
    const manifest = buildManifest(as(plan), expressions, {}, as({}))
    return cleanupChecklist({ ...manifest, migrator: as(name) })
  })
})
const BOXED: unknown[] = [
  ['advance'],
  ['rollback'],
  ['pause'],
  new String('advance'),
  { toString: () => 'rollback' },
]
BOXED.forEach((action, index) => {
  add(`boxed-action:${index}`, () =>
    transition(
      { phase: 'verifying', status: 'active' },
      { action: as(action), actor: as(PERSON) },
      POLICY,
    ),
  )
  add(`boxed-gate:${index}`, () => gateOpen(as(action), { expandApplied: true }, POLICY))
})
add('node:undefined-nested', () =>
  renderExpr(as({ t: 'un', op: 'NOT', e: { t: 'x' } }), { dialect: 'postgres', columns: [] }),
)
add('node:no-options', () => renderExpr(as({ t: 'num', v: '1' }), as(undefined)))
for (const dialect of ['mysql', 'sqlite', 'xxx', 'rails']) {
  add(`split_part:${dialect}`, () =>
    renderExpr(parseExpr("split_part(a, ' ', 1)"), as({ dialect, columns: ['a'] })),
  )
}
add('exprColumns:in-no-list', () => exprColumns(as({ t: 'in', e: { t: 'col', name: 'a' } })))
add('exprColumns:call-no-args', () => exprColumns(as({ t: 'call', fn: 'lower' })))
add('exprColumns:case-no-whens', () => exprColumns(as({ t: 'case', else: null })))
add('render:in-no-list', () =>
  renderExpr(as({ t: 'in', e: { t: 'col', name: 'a' } }), { dialect: 'postgres', columns: ['a'] }),
)

// Depth.
const SUM = (count: number, joiner = ' + '): string =>
  Array.from({ length: count }, () => 'a').join(joiner)
for (const count of [2000, 5000]) {
  add(
    `render:sum:${count}`,
    () => renderExpr(parseExpr(SUM(count)), { dialect: 'postgres', columns: ['a'] }).length,
  )
  add(`columns:sum:${count}`, () => exprColumns(parseExpr(SUM(count))))
}
add('compile:concat:5000', () => {
  const { plan } = load('sql_normalize_email')
  set(
    plan,
    ['transform', 'forward', 'columns', 'email_normalized'],
    SUM(5000, ' || ').replaceAll('a', 'email'),
  )
  const result = compilePlan(plan, { now: new Date(0) })
  return result.ok
})
const NEST = (depth: number, wrap: (inner: unknown) => unknown): unknown => {
  let value: unknown = 1
  for (let i = 0; i < depth; i++) value = wrap(value)
  return value
}
for (const depth of [500, 1000]) {
  add(`compare:array:${depth}`, () =>
    compareValues(
      NEST(depth, v => [v]),
      NEST(depth, v => [v]),
    ),
  )
  add(`compare:object:${depth}`, () =>
    compareValues(
      NEST(depth, v => ({ a: v })),
      NEST(depth, v => ({ a: v })),
    ),
  )
}

// A backfill with no limits.
const CONFIG = {
  batch: 1000,
  minBatch: 100,
  maxBatch: 10000,
  targetBatchMs: 1000,
  sleepMs: 100,
  backoffMs: 5000,
}
for (const throttle of [['fixed'], ['load'], ['replication_lag', 'load'], ['observe_guard']]) {
  for (const signals of [
    { load: 0.9 },
    { replicationLagMs: 1, load: 0.9 },
    { observeGuard: 'harm', load: 1 },
    {},
  ]) {
    add(`nextBatch:${throttle.join('+')}:${JSON.stringify(signals)}`, () =>
      nextBatch(as({ batchSize: 1000 }), as({ ...CONFIG, throttle }), as(signals)),
    )
  }
}
add('nextBatch:no-config', () => nextBatch(as({ batchSize: 1 }), as(undefined), {}))
add('nextBatch:no-config-null', () => nextBatch(as({ batchSize: 1 }), as(null), {}))
add('validatePlan:no-transform', () => {
  const { plan } = load('sql_normalize_email')
  delete plan.transform
  return validatePlan(as(plan))
})
add('validatePlan:no-target', () => {
  const { plan } = load('sql_normalize_email')
  delete plan.target
  return validatePlan(as(plan))
})

// Two names that are not valid: the first one in the order of the first version is the one named.
const BAD = ['bad table', 'bad key']
add('same-table:bad-table-and-key', () => {
  const { plan, expressions } = load('sql_normalize_email')
  set(plan, ['source', 'table'], BAD[0])
  set(plan, ['source', 'key'], BAD[1])
  return sameTableStatements(as(plan), expressions, STYLE)
})
add('manifest:bad-table-and-key', () => {
  const { plan, expressions } = load('sql_normalize_email')
  set(plan, ['source', 'table'], BAD[0])
  set(plan, ['source', 'key'], BAD[1])
  return buildManifest(as(plan), expressions, {}, as({}))
})
add('two-table:bad-table-key-is-column', () => {
  const { plan, expressions } = load('sql_move_email')
  set(plan, ['source', 'table'], BAD[0])
  set(plan, ['source', 'key'], 'email')
  return twoTableStatements(as(plan), expressions, STYLE)
})
add('two-table:bad-table-and-key', () => {
  const { plan, expressions } = load('sql_move_email')
  set(plan, ['source', 'table'], BAD[0])
  set(plan, ['source', 'key'], BAD[1])
  return twoTableStatements(as(plan), expressions, STYLE)
})
add('cross:bad-table-and-key', () => {
  const { plan, expressions } = load('redis_sessions')
  set(plan, ['target', 'table'], BAD[0])
  set(plan, ['target', 'key'], BAD[1])
  return crossStoreStatements(as(plan), expressions, STYLE)
})
add('cross:bad-id-and-column', () => {
  const { plan, expressions } = load('redis_sessions')
  set(plan, ['id'], 'bad-id')
  set(plan, ['target', 'columns', '0', 'name'], 'bad col')
  return crossStoreStatements(as(plan), expressions, STYLE)
})
add('expand:cross:bad-table-and-id', () => {
  const { plan } = load('redis_sessions')
  set(plan, ['target', 'table'], BAD[0])
  set(plan, ['id'], 'bad-id')
  return expandSql(as(plan), 'postgres', null)
})
for (const [name, call] of [
  ['two-table', (p: Json, e: never) => twoTableStatements(as(p), e, STYLE)],
  ['cross', (p: Json, e: never) => crossStoreStatements(as(p), e, STYLE)],
  ['same-table', (p: Json, e: never) => sameTableStatements(as(p), e, STYLE)],
] as const) {
  add(`${name}:no-target-columns`, () => {
    const { plan, expressions } = load(
      name === 'two-table'
        ? 'sql_move_email'
        : name === 'cross'
          ? 'redis_sessions'
          : 'sql_normalize_email',
    )
    delete (plan.target as Json).columns
    return call(plan, expressions)
  })
}

// A key that is not a string must not find an entry of a table.
const ONE = { t: 'num', v: '1' }
const CALLS: [string, unknown, string][] = [
  ['length-array', ['length'], 'mysql'],
  ['split_part-array', ['split_part'], 'mysql'],
  ['right-array', ['right'], 'sqlite'],
]
for (const [label, fn, dialect] of CALLS) {
  add(`call:${label}`, () =>
    renderExpr(as({ t: 'call', fn, args: [ONE] }), as({ dialect, columns: [] })),
  )
}
add('call:dialect-array-mysql', () =>
  renderExpr(as({ t: 'call', fn: 'length', args: [ONE] }), as({ dialect: ['mysql'], columns: [] })),
)
add('call:dialect-array-sqlite', () =>
  renderExpr(as({ t: 'call', fn: 'ceil', args: [ONE] }), as({ dialect: ['sqlite'], columns: [] })),
)
for (const [index, migrator] of [
  ['rails'],
  new String('rails'),
  ['django'],
  ['alembic'],
].entries()) {
  add(`migrator-boxed:${index}`, () => {
    const { plan, expressions } = load('sql_normalize_email')
    const manifest = buildManifest(as(plan), expressions, {}, as({}))
    return cleanupChecklist({ ...manifest, migrator: as(migrator) })
  })
}

// A sparse list.
const OPTIONS = { dialect: 'postgres', columns: ['a'] } as const
const SPARSE: unknown[] = []
SPARSE[1] = ONE
add('sparse:in', () => renderExpr(as({ t: 'in', e: ONE, list: SPARSE }), OPTIONS))
add('sparse:call', () => renderExpr(as({ t: 'call', fn: 'lower', args: SPARSE }), OPTIONS))
add('sparse:left', () =>
  renderExpr(as({ t: 'call', fn: 'left', args: SPARSE }), { dialect: 'sqlite', columns: [] }),
)
add('sparse:case', () => renderExpr(as({ t: 'case', whens: new Array(1), else: null }), OPTIONS))
const WHENS: unknown[] = [{ when: ONE, then: ONE }]
WHENS.length = 2
add('sparse:case-pair', () => renderExpr(as({ t: 'case', whens: WHENS, else: ONE }), OPTIONS))
add('sparse:columns', () => exprColumns(as({ t: 'in', e: ONE, list: SPARSE })))

// A function in the place of a node is a value, not a task.
add('function:render', () => renderExpr(as({ t: 'un', op: 'NOT', e: () => [ONE] }), OPTIONS))
add('function:columns', () =>
  exprColumns(as({ t: 'un', op: 'NOT', e: () => [{ t: 'col', name: 'x' }] })),
)
add('function:render-list', () =>
  renderExpr(as({ t: 'call', fn: 'lower', args: [() => [ONE]] }), OPTIONS),
)

// A value that holds itself stops with a RangeError.
add('cycle:render', () => {
  const node: Json = { t: 'un', op: 'NOT' }
  node.e = node
  return renderExpr(as(node), OPTIONS)
})
add('cycle:render-bin', () => {
  const node: Json = { t: 'bin', op: '+' }
  node.l = node
  node.r = node
  return renderExpr(as(node), OPTIONS)
})
add('cycle:columns', () => {
  const node: Json = { t: 'un', op: 'NOT' }
  node.e = node
  return exprColumns(as(node))
})
add('cycle:compare-array', () => {
  const a: unknown[] = []
  a[0] = a
  const b: unknown[] = []
  b[0] = b
  return compareValues(a, b)
})
add('cycle:compare-object', () => {
  const a: Json = {}
  a.a = a
  const b: Json = {}
  b.a = b
  return compareValues(a, b)
})
for (const depth of [2150]) {
  add(`compare:array:${depth}`, () =>
    compareValues(
      NEST(depth, v => [v]),
      NEST(depth, v => [v]),
    ),
  )
  add(`compare:object:${depth}`, () =>
    compareValues(
      NEST(depth, v => ({ a: v })),
      NEST(depth, v => ({ a: v })),
    ),
  )
}

// The text of an error names the same value as before.
add('splitSql:array', () => splitSql(as([1, 2])))
add('validatePlan:order-of-reads', () => {
  const { plan } = load('sql_normalize_email')
  set(plan, ['backfill'], { batch: 1n })
  set(plan, ['source', 'store'], 'nope')
  set(plan, ['sync'], { mode: 'trigger' })
  return validatePlan(as(plan))
})
