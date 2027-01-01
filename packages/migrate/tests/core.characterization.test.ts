import { describe, expect, it } from 'vitest'

import { ExprError, exprColumns, parseExpr, quoteName, renderExpr } from '../src/expr.js'
import type { Dialect } from '../src/expr.js'
import { compareValues, nextPhase, transition, verifyPolicy } from '../src/index.js'
import type { CompareRules, Phase } from '../src/index.js'
import { lintMigration } from '../src/lint.js'
import { plan } from './characterization/plans.js'

// These tests pin the output of the small modules as it is: the SQL of each expression, the strings
// that the lint rules read, and the edges that spec/vectors/migrate does not have.

const DIALECTS: readonly Dialect[] = ['postgres', 'mysql', 'sqlite']

const EXPRESSIONS: readonly string[] = [
  '1.50',
  "'it''s 5% \\ of a'",
  'null',
  'true OR False',
  '-a - -b',
  'NOT NOT a = 1 AND b <> 2 OR a != 3',
  'a < 1 AND a <= 1 AND a > 1 AND a >= 1',
  "a LIKE 'x%' AND b % 2 = 0",
  'a IS NULL AND (b IS NOT NULL)',
  "a IN (1, b, 'c') AND a NOT IN (2)",
  "a || b || 'c'",
  'a + b * 2 / 3 - 4',
  "CASE WHEN a = 1 THEN 'x' WHEN b = 2 THEN 'y' ELSE a END",
  'CASE WHEN a = 1 THEN b END',
  'lower(upper(trim(ltrim(rtrim(a)))))',
  'length(a) + round(b) + round(b, 2) + abs(a) + floor(a) + ceil(b)',
  "coalesce(a, b, nullif(a, '')) || replace(a, 'b', 'c')",
  'substr(a, 1) || substr(a, 1, 2)',
  'greatest(a, b, 1) - least(a, b)',
  'left(a, 2)',
  'right(a, 2)',
  "split_part(a, ' ', 1)",
  ...['text', 'integer', 'bigint', 'decimal', 'float', 'boolean', 'date', 'datetime', 'json'].map(
    type => `cast(a AS ${type})`,
  ),
  'other = 1',
]

const REFUSED: readonly string[] = [
  '',
  "'no end",
  'a ; b',
  'a b',
  'a =',
  'a IS 1',
  'a NOT LIKE b',
  'a IN ()',
  'a IN (1',
  '(a',
  'CASE ELSE 1 END',
  'CASE WHEN a THEN b',
  'CASE WHEN a b END',
  'CAST(a AS money)',
  'CAST(a, text)',
  'pg_sleep(1)',
  'toString(a)',
  'lower()',
  'round(a, 1, 2)',
  'coalesce(a)',
  'lower(a',
  '* a',
  'AND',
  '('.repeat(70),
]

const attempt = (run: () => string): string => {
  try {
    return run()
  } catch (error) {
    if (error instanceof ExprError) return `${error.code}: ${error.message}`
    throw error
  }
}

describe('the expressions', () => {
  it.each(DIALECTS)('%s: the SQL of each expression', dialect => {
    const columns = ['a', 'b']
    const sql = EXPRESSIONS.map(text => {
      const e = parseExpr(text)
      const plain = attempt(() => renderExpr(e, { dialect, columns }))
      const escaped = attempt(() =>
        renderExpr(e, { dialect, columns, qualifier: 't', percentEscape: true }),
      )
      return `${text}\n  ${plain}\n  ${escaped}`
    })
    expect(`\n${sql.join('\n')}\n`).toMatchSnapshot()
  })

  it('the tree and the columns of each expression', () => {
    const trees = EXPRESSIONS.map(text => {
      const e = parseExpr(text)
      return `${text}\n  ${JSON.stringify(e)}\n  ${exprColumns(e).join(', ')}`
    })
    expect(`\n${trees.join('\n')}\n`).toMatchSnapshot()
  })

  it('the error of each text that is not in the grammar', () => {
    const errors = REFUSED.map(
      text => `${text}\n  ${attempt(() => JSON.stringify(parseExpr(text)))}`,
    )
    expect(`\n${errors.join('\n')}\n`).toMatchSnapshot()
    expect(attempt(() => quoteName('a b', 'mysql'))).toBe('expr_column: "a b" is not a name')
  })
})

describe('the strings of a migration that the lint rules read', () => {
  const names = (text: string, migrator: 'rails' | 'django'): unknown => {
    const { schema, data, destructive } = lintMigration(text, migrator)
    return { schema, data, destructive }
  }

  it.each([
    'execute(%q(drop table a; update b (x) set (y)))',
    'execute %Q{drop table a \\} update b set c = 1}',
    'execute %[delete from a[1]]',
    'execute %|drop table a|',
    'x = a %(drop table b)',
    'text = %q(drop table a)',
    'execute <<~SQL\n  drop table a\nSQL\nexecute "drop column b"',
    'execute(<<~\'SQL\', <<-"TEXT")\n  drop table a\n  SQL\n  delete from b\n  TEXT',
    'text = <<~TEXT\n  drop table a\nTEXT',
    'text = <<SQL\n  drop table a\nSQL',
    'execute <<~SQL\n  drop table a',
    'sql = "drop table a"\ntext = "drop table b"',
    'sql = "drop table a" +\n  "delete from b"\nputs "update c set d"',
    'sql ||= ["drop table a",\n  "delete from b"]; puts "drop column d"',
    'SQL_TEXT = { a: "drop table a" }\n"delete from b"',
    'sql == "drop table a"',
    'exec_query("drop table a", "b") || puts("delete from c")',
    'execute_batch [\n  "drop table a",\n  "delete from b",\n]',
    'execute "drop table \\"a\\"\\nupdate b set c = 1"  # update d set e',
    'execute "drop table a',
  ])('rails: %s', text => {
    expect(names(text, 'rails')).toMatchSnapshot()
  })

  it.each([
    'migrations.RunSQL("drop table a", reverse_sql="delete from b")',
    'migrations.RunSQL("""drop table a""")\ntext = "delete from b"',
    "migrations.RunSQL('''drop table a",
    'SQL: str = "drop table a"',
    'migrations.RunSQL(["drop table a", ("delete from b", None)])\n"update c set d"',
    'x = a %(drop table b)',
  ])('django: %s', text => {
    expect(names(text, 'django')).toMatchSnapshot()
  })
})

describe('the edges that the vectors do not have', () => {
  it('has no phase after the last phase, and none for a phase with no order', () => {
    expect([nextPhase('closed'), nextPhase('rolled_back'), nextPhase('planned')]).toEqual([
      null,
      null,
      'expanded',
    ])
  })

  it('refuses a retreat to a phase that is not there', () => {
    const policy = verifyPolicy(plan('same_table', 'sql', 'postgres'))
    const actor = { kind: 'person', id: 'a' } as const
    const back = (to?: string): unknown =>
      transition(
        { phase: 'soaking', status: 'paused' },
        { action: 'retreat', actor, ...(to === undefined ? {} : { to: to as Phase }) },
        policy,
      )
    expect(back()).toEqual({ ok: false, code: 'unknown_phase' })
    expect(back('other')).toEqual({ ok: false, code: 'unknown_phase' })
    expect(back('planned')).toEqual({ ok: false, code: 'no_edge' })
    expect(back('verifying')).toEqual({ ok: true, phase: 'verifying', status: 'paused' })
  })

  it.each<[unknown, unknown, CompareRules, boolean]>([
    [null, undefined, {}, true],
    ['', null, { emptyIsNull: true }, true],
    ['1', 1, {}, false],
    ['1.0', 1, { numericStrings: true }, true],
    [1.004, 1, { numericScale: 2 }, true],
    [1.01, 1, { numericScale: 2 }, false],
    [[1], 1, {}, false],
    [[1], { 0: 1 }, {}, false],
    [[1, 2], [1], {}, false],
    [{ a: 1 }, { a: 1, b: 2 }, {}, false],
    [{ a: 1 }, { b: 1 }, {}, false],
    [{ a: ' X ' }, { a: 'x' }, { trim: true, caseInsensitive: true }, true],
    [{ a: 1 }, 1, {}, false],
    [true, 1, {}, false],
    ['2026-01-01 00:00:00.1234', '2026-01-01T00:00:00.123Z', { timestampPrecision: 'ms' }, true],
    ['2026-01-01 00:00:00.9', '2026-01-01T00:00:00Z', { timestampPrecision: 's' }, true],
  ])('compares %j with %j under %j', (a, b, rules, same) => {
    expect(compareValues(a, b, rules)).toBe(same)
    expect(compareValues(b, a, rules)).toBe(same)
  })
})
