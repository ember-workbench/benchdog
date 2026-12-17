/**
 * Golden test. It pins the output of the planner, the compiler and the explainer, so that a
 * refactor cannot change the SQL or the order of the steps. Each output has a digest in
 * `golden/digests.json`. To write the digests again after a change of behaviour on purpose,
 * run: `BDM_GOLDEN_UPDATE=1 pnpm exec vitest run tests/golden.test.ts`.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import {
  backfillConfig,
  validatePlan,
  verifyPolicy,
  sourceStore,
  targetStore,
} from '../src/plan.js'
import { nextBatch } from '../src/backfill.js'
import { behaviour } from '../src/behaviour.js'
import { compareValues } from '../src/compare.js'
import { cleanupChecklist } from '../src/compiler/checklist.js'
import {
  djangoContractMigration,
  djangoExpandMigration,
  djangoLedgerFiles,
  djangoModelOf,
} from '../src/compiler/django.js'
import { compilePlan, initFiles } from '../src/compiler/index.js'
import { buildManifest, dialectOf } from '../src/compiler/manifest.js'
import {
  railsContractMigration,
  railsExpandMigration,
  railsLedgerMigration,
  railsModelName,
  railsVersion,
} from '../src/compiler/rails.js'
import {
  contractSql,
  expandSql,
  sqlContractMigration,
  sqlExpandMigration,
  sqlLedgerMigration,
} from '../src/compiler/sql.js'
import { sameTableStatements } from '../src/compiler/statements.js'
import {
  checkCrossStore,
  crossStoreStatements,
  outboxSql,
  plainMapping,
} from '../src/compiler/statements-cross.js'
import { linkOf, twoTableStatements } from '../src/compiler/statements-two.js'
import { syncTriggers } from '../src/compiler/triggers.js'
import { explainMigration, explainStatement, splitSql } from '../src/explain.js'
import { exprColumns, parseExpr, renderExpr } from '../src/expr.js'
import { lintMigration } from '../src/lint.js'
import { checkPlan, parsePlanText, planHash } from '../src/compiler/load.js'

import { outcome, revive } from './golden/digest.js'
import { FILES, STATEMENTS, STATEMENT_LISTS } from './golden/explain-corpus.js'
import { EXPRESSIONS } from './golden/expr-corpus.js'
import { MISC_CASES } from './golden/misc-cases.js'
import { PHASE_CASES } from './golden/phase-cases.js'

type Fn = (...args: never[]) => unknown

const FUNCTIONS: Record<string, Fn> = {
  'backfill/nextBatch': nextBatch as Fn,
  'behaviour/behaviour': behaviour as Fn,
  'compare/compareValues': compareValues as Fn,
  'compiler/checklist/cleanupChecklist': cleanupChecklist as Fn,
  'compiler/django/djangoContractMigration': ((
    plan,
    hash,
    options,
    previous,
    expand,
    triggers = null,
  ) => djangoContractMigration({ plan, hash, options, previous, expand, triggers })) as Fn,
  'compiler/django/djangoExpandMigration': ((plan, hash, options, previous, triggers = null) =>
    djangoExpandMigration({ plan, hash, options, previous, triggers })) as Fn,
  'compiler/django/djangoLedgerFiles': djangoLedgerFiles as Fn,
  'compiler/django/djangoModelOf': djangoModelOf as Fn,
  'compiler/index/compilePlan': compilePlan as Fn,
  'compiler/index/initFiles': initFiles as Fn,
  'compiler/index/contractSql': contractSql as Fn,
  'compiler/index/expandSql': expandSql as Fn,
  'compiler/load/checkPlan': checkPlan as Fn,
  'compiler/load/parsePlanText': parsePlanText as Fn,
  'compiler/load/planHash': planHash as Fn,
  'compiler/manifest/buildManifest': buildManifest as Fn,
  'compiler/manifest/dialectOf': dialectOf as Fn,
  'compiler/rails/railsContractMigration': ((plan, hash, options, previous, triggers = null) =>
    railsContractMigration({ plan, hash, options, previous, triggers })) as Fn,
  'compiler/rails/railsExpandMigration': ((plan, hash, options, previous, triggers = null) =>
    railsExpandMigration({ plan, hash, options, previous, triggers })) as Fn,
  'compiler/rails/railsLedgerMigration': railsLedgerMigration as Fn,
  'compiler/rails/railsModelName': railsModelName as Fn,
  'compiler/rails/railsVersion': railsVersion as Fn,
  'compiler/sql/contractSql': contractSql as Fn,
  'compiler/sql/expandSql': expandSql as Fn,
  'compiler/sql/sqlContractMigration': ((plan, hash, dialect, options, previous, triggers = null) =>
    sqlContractMigration({ plan, hash, dialect, options, previous, triggers })) as Fn,
  'compiler/sql/sqlExpandMigration': ((plan, hash, dialect, options, previous, triggers = null) =>
    sqlExpandMigration({ plan, hash, dialect, options, previous, triggers })) as Fn,
  'compiler/sql/sqlLedgerMigration': sqlLedgerMigration as Fn,
  'compiler/statements/sameTableStatements': sameTableStatements as Fn,
  'compiler/statements-cross/checkCrossStore': checkCrossStore as Fn,
  'compiler/statements-cross/crossStoreStatements': crossStoreStatements as Fn,
  'compiler/statements-cross/outboxSql': outboxSql as Fn,
  'compiler/statements-cross/plainMapping': plainMapping as Fn,
  'compiler/statements-two/linkOf': linkOf as Fn,
  'compiler/statements-two/twoTableStatements': twoTableStatements as Fn,
  'compiler/triggers/syncTriggers': syncTriggers as Fn,
  'explain/explainMigration': explainMigration as Fn,
  'explain/explainStatement': explainStatement as Fn,
  'explain/splitSql': splitSql as Fn,
  'expr/exprColumns': exprColumns as Fn,
  'expr/parseExpr': parseExpr as Fn,
  'expr/renderExpr': renderExpr as Fn,
  'lint/lintMigration': lintMigration as Fn,
  'plan/backfillConfig': backfillConfig as Fn,
  'plan/sourceStore': sourceStore as Fn,
  'plan/targetStore': targetStore as Fn,
  'plan/validatePlan': validatePlan as Fn,
  'plan/verifyPolicy': verifyPolicy as Fn,
}

const DIALECTS = ['postgres', 'mysql', 'sqlite'] as const

const DIGEST_FILE = fileURLToPath(new URL('./golden/digests.json', import.meta.url))
const RECORDED_FILE = fileURLToPath(new URL('./golden/recorded.jsonl', import.meta.url))

/** Each pinned call: its label, and a function that runs it and gives its digest. */
function calls(): [string, () => string][] {
  const list: [string, () => string][] = []
  DIALECTS.forEach(dialect => {
    STATEMENTS.forEach((sql, index) => {
      list.push([
        `statement:${dialect}:${index}`,
        () => outcome(() => explainStatement(sql, { dialect })),
      ])
    })
    STATEMENT_LISTS.forEach((statements, index) => {
      list.push([
        `list:${dialect}:${index}`,
        () => outcome(() => explainMigration(statements, { dialect })),
      ])
    })
    FILES.forEach((file, index) => {
      list.push([
        `file:${dialect}:${index}`,
        () =>
          outcome(() =>
            explainMigration(file.text, {
              dialect,
              ...(file.migrator === undefined
                ? {}
                : { migrator: file.migrator as 'rails' | 'django' | 'kysely' | 'alembic' }),
            }),
          ),
      ])
    })
  })
  FILES.forEach((file, index) => {
    list.push([`split:${index}`, () => outcome(() => splitSql(file.text))])
  })
  EXPRESSIONS.forEach((text, index) => {
    list.push([`parse:${index}`, () => outcome(() => parseExpr(text))])
    DIALECTS.forEach(dialect => {
      const columns = ['a', 'b', 'c', 'name']
      const variants = [
        { dialect, columns },
        { dialect, columns, qualifier: 's', percentEscape: true },
        { dialect, columns: ['a'] },
      ]
      variants.forEach((options, variant) => {
        list.push([
          `render:${dialect}:${index}:${variant}`,
          () => outcome(() => renderExpr(parseExpr(text), options)),
        ])
      })
    })
    list.push([`columns:${index}`, () => outcome(() => exprColumns(parseExpr(text)))])
  })
  PHASE_CASES.forEach(([label, run]) => list.push([`phase:${label}`, () => outcome(run)]))
  MISC_CASES.forEach(([label, run]) => list.push([`misc:${label}`, () => outcome(run)]))
  readFileSync(RECORDED_FILE, 'utf8')
    .split('\n')
    .filter(line => line !== '')
    .forEach((line, index) => {
      const record = JSON.parse(line) as { m: string; fn: string; args: unknown[] }
      const fn = FUNCTIONS[`${record.m}/${record.fn}`]
      if (!fn) throw new Error(`No function for ${record.m}/${record.fn}`)
      const args = revive(record.args) as never[]
      list.push([`recorded:${index}:${record.m}/${record.fn}`, () => outcome(() => fn(...args))])
    })
  return list
}

describe('golden outputs', () => {
  it('matches the digest of each pinned call', () => {
    const actual: Record<string, string> = {}
    for (const [label, run] of calls()) actual[label] = run()
    if (process.env.BDM_GOLDEN_UPDATE === '1') {
      writeFileSync(DIGEST_FILE, `${JSON.stringify(actual, null, 2)}\n`)
      return
    }
    const expected = JSON.parse(readFileSync(DIGEST_FILE, 'utf8')) as Record<string, string>
    const changed = Object.keys(expected).filter(label => actual[label] !== expected[label])
    expect(changed).toEqual([])
    expect(Object.keys(actual)).toEqual(Object.keys(expected))
  })
})
