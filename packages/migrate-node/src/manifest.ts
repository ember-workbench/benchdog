import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import type { Manifest, Statement } from '@benchdog-ts/migrate/compiler'

import { MigrateError } from './errors.js'

export type Direction = 'forward' | 'reverse'

/** Checks that a value is a manifest that this package can read. */
export function checkManifest(data: unknown): Manifest {
  const spec = (data as { spec?: unknown } | null)?.spec
  if (spec !== 1) {
    throw new MigrateError(
      `The manifest has spec ${JSON.stringify(spec ?? null)}. This package reads spec 1.`,
    )
  }
  return data as Manifest
}

/** Reads one manifest: `benchdog/migrate/<id>.lock.json`. */
export function loadManifest(path: string): Manifest {
  return checkManifest(JSON.parse(readFileSync(path, 'utf8')))
}

/** Reads each `*.lock.json` file of a directory. A directory that is not there has none. */
export function loadManifestDir(dir: string): Manifest[] {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return []
  }
  return names
    .filter(name => name.endsWith('.lock.json'))
    .sort()
    .map(name => loadManifest(join(dir, name)))
}

/** The SQL and the parameter names of a statement. */
export function statementOf(manifest: Manifest, name: string): Statement {
  const statement = manifest.statements[name]
  if (!statement) throw new MigrateError(`The manifest of ${manifest.id} has no statement ${name}.`)
  return statement
}

export const hasStatement = (manifest: Manifest, name: string): boolean =>
  Object.hasOwn(manifest.statements, name)

/** The columns that a direction reads and the columns that it writes. */
export const readsOf = (manifest: Manifest, direction: Direction): string[] =>
  direction === 'forward' ? manifest.source.columns : manifest.target.columns
export const writesOf = (manifest: Manifest, direction: Direction): string[] =>
  direction === 'forward' ? manifest.target.columns : manifest.source.columns

/** `Forward` or `Reverse`: the part of a statement name. */
export const capital = (direction: Direction): 'Forward' | 'Reverse' =>
  direction === 'forward' ? 'Forward' : 'Reverse'

/** True for a plan with two tables: `move_field` and `table_rewrite`. */
export const twoTables = (manifest: Manifest): boolean =>
  manifest.shape === 'move_field' || manifest.shape === 'table_rewrite'

/** True for a plan with the source in a different store: Redis to a SQL database. */
export const crossStore = (manifest: Manifest): boolean => manifest.shape === 'cross_store'

/**
 * The value of a column in a row that has the two sides. In a plan with two tables, a target
 * column has an alias there, because the two tables can have equal column names.
 */
export function rowValue(
  manifest: Manifest,
  row: Record<string, unknown>,
  column: string,
  side: 'source' | 'target',
): unknown {
  return row[side === 'target' ? (manifest.target.aliases?.[column] ?? column) : column]
}

/** The input of a hook: the key and the columns that the direction reads. */
export function hookInput(
  manifest: Manifest,
  row: Record<string, unknown>,
  direction: Direction,
): Record<string, unknown> {
  const side = direction === 'forward' ? 'source' : 'target'
  const input: Record<string, unknown> = {}
  for (const column of readsOf(manifest, direction)) {
    input[column] = rowValue(manifest, row, column, side)
  }
  input[manifest.source.key] = row[manifest.source.key]
  return input
}

/** The value in the row of a column that the direction writes. */
export const writtenValue = (
  manifest: Manifest,
  row: Record<string, unknown>,
  column: string,
  direction: Direction,
): unknown => rowValue(manifest, row, column, direction === 'forward' ? 'target' : 'source')
