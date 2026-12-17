import { describe, expect, it } from 'vitest'

import { inspectSchema, tableStatistics } from '../src/index.js'
import type { Conn, Row } from '../src/index.js'

/** A connection that answers each query with the rows of the first matching rule. */
function fakeConn(dialect: Conn['dialect'], rules: [RegExp, Row[]][]): Conn {
  return {
    dialect,
    query: async sql => {
      const rule = rules.find(([pattern]) => pattern.test(sql))
      return { rows: rule ? rule[1] : [], affected: 0 }
    },
    close: async () => {},
  }
}

const MYSQL_RULES: [RegExp, Row[]][] = [
  [
    /information_schema\.COLUMNS/,
    [
      {
        table_name: 'users',
        name: 'id',
        type: 'int',
        nullable: 'NO',
        default_value: null,
      },
      {
        table_name: 'users',
        name: 'email',
        type: 'varchar(320)',
        nullable: 'YES',
        default_value: "''",
      },
      { table_name: 'other', name: 'id', type: 'int', nullable: 'NO', default_value: null },
    ],
  ],
  [
    /information_schema\.STATISTICS WHERE TABLE_SCHEMA/,
    [
      { table_name: 'users', name: 'PRIMARY', non_unique: 0, column_name: 'id' },
      { table_name: 'users', name: 'idx_email', non_unique: 1, column_name: 'email' },
      { table_name: 'users', name: 'idx_email', non_unique: 1, column_name: null },
    ],
  ],
  [
    /KEY_COLUMN_USAGE/,
    [
      {
        table_name: 'users',
        name: 'fk_team',
        column_name: 'team_id',
        referenced_table: 'teams',
        referenced_column: 'id',
      },
    ],
  ],
  [
    /information_schema\.TRIGGERS/,
    [{ table_name: 'users', name: 'touch', timing: 'BEFORE', event: 'UPDATE', body: 'SET x = 1' }],
  ],
]

describe('inspectSchema on MySQL (fake connection)', () => {
  it('reads the columns, the keys, the indexes, the foreign keys and the triggers', async () => {
    const schema = await inspectSchema(fakeConn('mysql', MYSQL_RULES), ['users'])
    expect(schema.tables).toEqual([
      {
        name: 'users',
        columns: [
          { name: 'id', type: 'int', nullable: false, default: null },
          { name: 'email', type: 'varchar(320)', nullable: true, default: "''" },
        ],
        primaryKey: ['id'],
        indexes: [
          { name: 'PRIMARY', unique: true, primary: true, columns: ['id'] },
          { name: 'idx_email', unique: false, primary: false, columns: ['email', '(expression)'] },
        ],
        foreignKeys: [
          {
            name: 'fk_team',
            columns: ['team_id'],
            referencedTable: 'teams',
            referencedColumns: ['id'],
          },
        ],
        checks: [],
        triggers: [{ name: 'touch', definition: 'BEFORE UPDATE SET x = 1' }],
      },
    ])
  })
})

describe('tableStatistics (fake connection)', () => {
  it('on MySQL gives the sizes and the distinct estimate of indexed columns', async () => {
    const conn = fakeConn('mysql', [
      ...MYSQL_RULES,
      [/TABLE_ROWS/, [{ row_estimate: 12, table_bytes: 100, index_bytes: 40 }]],
      [
        /max\(CARDINALITY\)/,
        [
          { name: 'email', distinct_estimate: 9 },
          { name: 'unknown', distinct_estimate: 3 },
        ],
      ],
    ])
    const stats = await tableStatistics(conn, 'users')
    expect(stats).toMatchObject({
      dialect: 'mysql',
      rowEstimate: 12,
      tableBytes: 100,
      indexBytes: 40,
      totalBytes: 140,
      analyzedAt: null,
    })
    expect(stats.columns.map(column => column.distinctEstimate)).toEqual([null, 9])
    expect(stats.notes).toHaveLength(1)
  })

  it('on MySQL leaves the total empty when a size is not known', async () => {
    const conn = fakeConn('mysql', [
      ...MYSQL_RULES,
      [/TABLE_ROWS/, [{ row_estimate: 12, table_bytes: 100, index_bytes: null }]],
    ])
    expect(await tableStatistics(conn, 'users')).toMatchObject({
      indexBytes: null,
      totalBytes: null,
    })
  })

  it('refuses a table that is not there', async () => {
    await expect(tableStatistics(fakeConn('mysql', []), 'users')).rejects.toMatchObject({
      code: 'table_missing',
    })
  })

  const PG_RULES: [RegExp, Row[]][] = [
    [
      /pg_catalog\.pg_attribute a ON a\.attrelid = t\.oid/,
      [
        { table_name: 'users', name: 'id', type: 'integer', nullable: false },
        { table_name: 'users', name: 'email', type: 'text', nullable: true },
        { table_name: 'users', name: 'bio', type: 'text', nullable: true },
      ],
    ],
  ]

  it('on PostgreSQL turns a negative n_distinct into a part of the row count', async () => {
    const conn = fakeConn('postgres', [
      ...PG_RULES,
      [
        /pg_stat_user_tables/,
        [
          {
            schema_name: 'public',
            row_estimate: 200,
            table_bytes: 1,
            index_bytes: 2,
            total_bytes: 3,
            last_analyze: new Date('2026-01-02T00:00:00Z'),
            last_autoanalyze: '2026-01-03T00:00:00.000Z',
          },
        ],
      ],
      [
        /pg_stats/,
        [
          { name: 'id', null_frac: 0, n_distinct: -1, avg_width: 4 },
          { name: 'email', null_frac: 0.25, n_distinct: 7, avg_width: 20 },
        ],
      ],
    ])
    const stats = await tableStatistics(conn, 'users')
    expect(stats).toMatchObject({
      rowEstimate: 200,
      totalBytes: 3,
      analyzedAt: '2026-01-03T00:00:00.000Z',
      notes: [],
    })
    expect(stats.columns).toEqual([
      { name: 'id', nullFraction: 0, distinctEstimate: 200, averageWidth: 4 },
      { name: 'email', nullFraction: 0.25, distinctEstimate: 7, averageWidth: 20 },
      { name: 'bio', nullFraction: null, distinctEstimate: null, averageWidth: null },
    ])
  })

  it('on PostgreSQL says when the table has no statistics', async () => {
    const conn = fakeConn('postgres', [
      ...PG_RULES,
      [/pg_stat_user_tables/, [{ schema_name: 'public', row_estimate: -1 }]],
      [/pg_stats/, [{ name: 'id', null_frac: 0, n_distinct: -1, avg_width: 4 }]],
    ])
    const stats = await tableStatistics(conn, 'users')
    expect(stats.rowEstimate).toBeNull()
    expect(stats.analyzedAt).toBeNull()
    expect(stats.columns[0]?.distinctEstimate).toBeNull()
    expect(stats.notes).toEqual(['The table has no planner statistics. Run ANALYZE on it.'])
  })

  it('on PostgreSQL says when pg_stats has no row', async () => {
    const conn = fakeConn('postgres', [
      ...PG_RULES,
      [/pg_stat_user_tables/, [{ schema_name: 'public', row_estimate: 5 }]],
    ])
    const stats = await tableStatistics(conn, 'users')
    expect(stats.notes).toEqual([
      'pg_stats has no row for this table. The role cannot read it, or ANALYZE did not run.',
    ])
  })
})
