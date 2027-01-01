import { createHash } from 'node:crypto'

import { describe, expect, it } from 'vitest'

import { explainMigration, explainStatement, splitSql } from '../src/explain.js'
import type { Explanation, ExplainFinding } from '../src/explain.js'
import type { Dialect } from '../src/expr.js'
import { FILES } from './characterization/files.js'
import { SEQUENCES, SQL_FILES, STATEMENTS } from './characterization/statements.js'

// These tests pin the full output of the explainer as it is: each value, each rule and each text.
// A change of the code that is not a change of behavior does not change a snapshot. The other
// tests say what is correct.

const DIALECTS: readonly Dialect[] = ['postgres', 'mysql', 'sqlite']

/** Each text of a record, by its mark. A snapshot has the mark, so that a record is short. */
const texts = new Map<string, string>()
const mark = (text: string): string => {
  const id = createHash('sha256').update(text).digest('hex').slice(0, 6)
  texts.set(id, text)
  return `#${id}`
}

const from = (item: { source: string; rule: string; why: string }): string =>
  `${item.source}:${item.rule} ${mark(item.why)}`
const finding = (item: ExplainFinding): string =>
  `${item.code} ${item.severity} ${item.source}:${item.rule} ${mark(item.message)}`

/** One record as lines. It has each field of the record. */
function lines(record: Explanation): string[] {
  const { locks, rewrite, reversible, dataLoss, nMinusOne } = record
  const on = locks.table === undefined ? '' : ` on ${locks.table}`
  return [
    JSON.stringify(record.statement),
    ...(record.sql === undefined ? [] : [`  sql ${JSON.stringify(record.sql)}`]),
    `  ${record.kind} ${record.table ?? '(no table)'}`,
    `  locks ${locks.level}${on}, reads ${locks.blocksReads}, writes ${locks.blocksWrites}, ${from(locks)}`,
    `  rewrite ${rewrite.value} ${from(rewrite)}`,
    `  reversible ${reversible.value} ${from(reversible)}`,
    `  dataLoss ${dataLoss.risk} ${from(dataLoss)}`,
    `  nMinusOne ${nMinusOne.compatible} ${from(nMinusOne)}`,
    ...record.findings.map(item => `  - ${finding(item)}`),
  ]
}

const all = (records: readonly Explanation[]): string => `\n${records.flatMap(lines).join('\n')}\n`

describe('the output of the explainer', () => {
  it.each(DIALECTS)('%s: each statement', dialect => {
    expect(all(STATEMENTS.map(sql => explainStatement(sql, { dialect })))).toMatchSnapshot()
  })

  for (const [name, statements] of Object.entries(SEQUENCES)) {
    it.each(DIALECTS)(`%s: ${name}`, dialect => {
      expect(all(explainMigration(statements, { dialect }).statements)).toMatchSnapshot()
    })
  }

  for (const [name, text] of Object.entries(SQL_FILES)) {
    it(`splits a SQL file: ${name}`, () => {
      const parts = (dialect: Dialect): string[] =>
        explainMigration(text, { dialect, migrator: 'sql' }).statements.map(item => item.statement)
      expect({
        splitSql: splitSql(text),
        postgres: parts('postgres'),
        mysql: parts('mysql'),
        sqlite: parts('sqlite'),
      }).toMatchSnapshot()
    })
  }

  for (const [name, { text, migrator }] of Object.entries(FILES)) {
    it(`reads a migration file: ${name}`, () => {
      const result = explainMigration(text, {
        dialect: 'postgres',
        ...(migrator ? { migrator } : {}),
      })
      const head = `${result.dialect} ${result.format}`
      const found = result.findings.map(item => `\n- ${finding(item)}`).join('')
      expect(`${head}${found}${all(result.statements)}`).toMatchSnapshot()
    })
  }

  // It is the last test, so that it has the texts of the tests before it.
  it('has these texts', () => {
    const list = [...texts].sort(([a], [b]) => (a < b ? -1 : 1))
    expect(list.map(([id, text]) => `#${id} ${text}`).join('\n')).toMatchSnapshot()
  })
})
