// The input of the characterization test of the compiler: a plan for each branch of the files that
// `compilePlan` writes. The plans of spec/vectors/migrate/compile have the usual cases.

import type { MigratorName, Plan, Shape, StoreName, TargetColumn } from '../../src/types.js'

/** One column of each type, with each of its options. */
export const EACH_TYPE: TargetColumn[] = [
  { name: 'a_text', type: 'text' },
  { name: 'a_string', type: 'string' },
  { name: 'a_short_string', type: 'string', limit: 40, nullable: false },
  { name: 'an_integer', type: 'integer', nullable: false },
  { name: 'a_bigint', type: 'bigint', nullable: true },
  { name: 'a_decimal', type: 'decimal' },
  { name: 'a_precise_decimal', type: 'decimal', precision: 12 },
  { name: 'a_scaled_decimal', type: 'decimal', precision: 12, scale: 4, nullable: false },
  { name: 'a_float', type: 'float' },
  { name: 'a_boolean', type: 'boolean' },
  { name: 'a_date', type: 'date' },
  { name: 'a_datetime', type: 'datetime' },
  { name: 'a_json', type: 'json' },
  { name: 'a_uuid', type: 'uuid' },
  { name: 'a_binary', type: 'binary' },
]

const TABLES: Record<Shape, { source: string; target: string }> = {
  same_table: { source: 'order_entries', target: 'order_entries' },
  move_field: { source: 'order_entries', target: 'boxes' },
  table_rewrite: { source: 'order_entries', target: 'boxes' },
  cross_store: { source: 'session', target: 'sessions' },
}

/** A plan of one shape, with a hook in each direction. `change` sets the other fields. */
export function plan(
  shape: Shape,
  migrator: MigratorName,
  store: StoreName,
  change: Partial<Plan> = {},
): Plan {
  const { source, target } = TABLES[shape]
  return {
    id: `pin_${shape}`,
    spec: 1,
    shape,
    adapter: { migrator, store },
    source: {
      ...(shape === 'cross_store' ? { store: 'redis' } : {}),
      table: source,
      columns: ['old_a', 'old_b'],
    },
    target: {
      table: target,
      columns: EACH_TYPE,
      ...(shape === 'move_field' ? { joinKey: 'entry_id' } : {}),
    },
    transform: { forward: { hook: 'Entries::Forward' }, reverse: { hook: 'Entries::Reverse' } },
    flag: `migrate.pin_${shape}`,
    owner: 'team-a',
    ...change,
  }
}

const TWO_COLUMNS: TargetColumn[] = [
  { name: 'new_a', type: 'string', nullable: false },
  { name: 'new_b', type: 'text' },
]

/** The fields of a plan with two columns on each side and an expression for each of them. */
export const expressions = (shape: Shape, key?: string): Partial<Plan> => ({
  source: { ...plan(shape, 'sql', 'postgres').source, ...(key === undefined ? {} : { key }) },
  target: { ...plan(shape, 'sql', 'postgres').target, columns: TWO_COLUMNS },
  transform: {
    forward: { columns: { new_a: "lower(old_a) || '%'", new_b: 'coalesce(old_b, old_a)' } },
    reverse: {
      columns: { old_a: 'new_a', old_b: "CASE WHEN new_b = '' THEN NULL ELSE new_b END" },
    },
  },
  verify: { invariants: ["new_a <> '50%'", 'new_b IS NULL OR length(new_b) % 2 = 0'] },
})
