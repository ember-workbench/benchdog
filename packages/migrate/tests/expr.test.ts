import { describe, expect, it } from 'vitest'

import { ExprError, exprColumns, parseExpr, renderExpr } from '../src/expr.js'
import type { Dialect } from '../src/expr.js'

const sql = (text: string, dialect: Dialect = 'postgres', columns = ['a', 'b', 'name']): string =>
  renderExpr(parseExpr(text), { dialect, columns })

const code = (run: () => unknown): string => {
  try {
    run()
  } catch (error) {
    if (error instanceof ExprError) return error.code
    throw error
  }
  return 'ok'
}

describe('the expression grammar', () => {
  it('quotes each column and puts parentheses on each operation', () => {
    expect(sql("a || ' ' || b")).toBe(`(("a" || ' ') || "b")`)
    expect(sql('a + b * 2')).toBe('("a" + ("b" * 2))')
    expect(sql('(a + b) * 2')).toBe('(("a" + "b") * 2)')
    expect(sql('-a - -b')).toBe('((-"a") - (-"b"))')
  })

  it('gives AND a higher order than OR, and NOT a higher order than AND', () => {
    expect(sql('a = 1 OR b = 2 AND NOT a = 3')).toBe(
      '(("a" = 1) OR (("b" = 2) AND (NOT ("a" = 3))))',
    )
  })

  it('has IS NULL, IN, LIKE, CASE and CAST', () => {
    expect(sql('a IS NOT NULL')).toBe('("a" IS NOT NULL)')
    expect(sql("a NOT IN (1, 2) AND name LIKE 'x%'")).toBe(
      `(("a" NOT IN (1, 2)) AND ("name" LIKE 'x%'))`,
    )
    expect(sql("CASE WHEN a > 1 THEN 'big' ELSE 'small' END")).toBe(
      `(CASE WHEN ("a" > 1) THEN 'big' ELSE 'small' END)`,
    )
    expect(sql('cast(a AS decimal)')).toBe('CAST("a" AS numeric)')
    expect(sql('a != 1')).toBe('("a" <> 1)')
  })

  it('has keywords and functions in any case', () => {
    expect(sql('LOWER(name) is null or TRUE')).toBe('((lower("name") IS NULL) OR TRUE)')
  })

  it('doubles a quote in a string', () => {
    expect(sql("'it''s'")).toBe("'it''s'")
    expect(sql("'a\\b'", 'mysql')).toBe("'a\\\\b'")
  })

  it('doubles a percent sign for a driver that reads it as a parameter', () => {
    const e = parseExpr("name LIKE '10%' AND a % 2 = 0")
    expect(
      renderExpr(e, { dialect: 'postgres', columns: ['a', 'name'], percentEscape: true }),
    ).toBe(`(("name" LIKE '10%%') AND (("a" %% 2) = 0))`)
  })

  it('writes the SQL of each store', () => {
    expect(sql('a || b', 'mysql')).toBe('CONCAT(`a`, `b`)')
    expect(sql('length(name)', 'mysql')).toBe('CHAR_LENGTH(`name`)')
    expect(sql('TRUE', 'sqlite')).toBe('1')
    expect(sql('greatest(a, b)', 'sqlite')).toBe('max("a", "b")')
    expect(sql('cast(a AS datetime)', 'mysql')).toBe('CAST(`a` AS DATETIME(6))')
  })

  it('puts a qualifier before each column', () => {
    const e = parseExpr('a + 1')
    expect(renderExpr(e, { dialect: 'postgres', columns: ['a'], qualifier: 'src' })).toBe(
      '("src"."a" + 1)',
    )
  })

  it('lists the columns of an expression', () => {
    expect(exprColumns(parseExpr('coalesce(a, b) || CASE WHEN name IS NULL THEN a END'))).toEqual([
      'a',
      'b',
      'name',
    ])
  })

  it('refuses text that is not in the grammar', () => {
    for (const text of [
      '',
      'a +',
      '(a',
      "'abc",
      'a; DROP TABLE x',
      '(SELECT 1)',
      'a = $1',
      '"a"',
      'a::text',
      'CASE END',
      'cast(a AS varchar)',
      'a IS 1',
      '1 2',
    ]) {
      expect(
        code(() => parseExpr(text)),
        text,
      ).toBe('expr_syntax')
    }
  })

  it('refuses a function that is not in the list, and a wrong number of arguments', () => {
    expect(code(() => parseExpr('pg_sleep(10)'))).toBe('expr_function')
    expect(code(() => parseExpr('now()'))).toBe('expr_function')
    expect(code(() => parseExpr('lower(a, b)'))).toBe('expr_function')
    expect(code(() => parseExpr('constructor(a)'))).toBe('expr_function')
  })

  it('reads two minus signs as two operators, not as a comment', () => {
    expect(sql('a -- b')).toBe('("a" - (-"b"))')
  })

  it('refuses a column that the expression cannot read', () => {
    expect(code(() => sql('secret'))).toBe('expr_column')
  })

  it('refuses a function that the store does not have', () => {
    expect(code(() => sql("split_part(name, ' ', 1)", 'sqlite'))).toBe('expr_unsupported')
    expect(sql("split_part(name, ' ', 1)")).toBe(`split_part("name", ' ', 1)`)
  })

  it('refuses an expression that is too deep', () => {
    expect(code(() => parseExpr(`${'('.repeat(100)}a${')'.repeat(100)}`))).toBe('expr_syntax')
  })
})
