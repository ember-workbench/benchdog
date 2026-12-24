import { compareValues } from '@benchdog-ts/migrate'
import type { Manifest } from '@benchdog-ts/migrate/compiler'

import { CrossStore } from './cross-store.js'
import { num } from './db.js'
import { MigrateError } from './errors.js'
import type { Row } from './executor.js'
import type { CheckRow } from './ledger.js'
import { capital, hasStatement, statementOf, writesOf, writtenValue } from './manifest.js'
import type { Direction } from './manifest.js'
import type { Hook, Runtime } from './runtime.js'

/** The result of one check. The ledger has a row for it. */
export interface CheckResult {
  kind: CheckRow['kind']
  direction: Direction
  name: string | null
  rowsCompared: number
  mismatches: number
  /** The keys of the first 20 rows that did not pass. */
  sampleKeys: unknown[]
}

/** The offline checks: the invariants of the plan and the full diff of the two sides. */
export class Verifier {
  readonly #runtime: Runtime
  readonly #manifest: Manifest
  readonly #forwardBad = new Map<string, string[]>()

  constructor(runtime: Runtime, manifest: Manifest) {
    this.#runtime = runtime
    this.#manifest = manifest
  }

  /**
   * Runs the checks of a direction and writes a row for each one. The forward direction
   * compares the new side with the transform of the old side.
   */
  async run(direction: Direction = 'forward'): Promise<CheckResult[]> {
    const results = direction === 'forward' ? await this.invariants() : []
    if (this.#manifest.policy.fullDiff || direction === 'reverse') {
      results.push(await this.fullDiff(direction))
    }
    return results
  }

  async invariants(): Promise<CheckResult[]> {
    const { db } = this.#runtime
    const results: CheckResult[] = []
    for (const { name } of this.#manifest.invariants) {
      const mismatches = num((await db.run(statementOf(this.#manifest, name))).rows[0]?.n)
      const keys =
        mismatches === 0
          ? []
          : (await db.run(statementOf(this.#manifest, `${name}Keys`))).rows.map(row => row.k)
      results.push(
        await this.#record(
          'invariant',
          'forward',
          { rowsCompared: await this.#total(), mismatches, keys },
          name,
        ),
      )
    }
    return results
  }

  /**
   * The forward diff is exact: the new side is the transform of the old side. The reverse
   * diff runs after the cut over. A row passes it when the old side is the reverse transform
   * of the new side, or when the row is as the forward transform left it: no write changed
   * the row after the cut over, and the old side is still correct.
   */
  async fullDiff(direction: Direction): Promise<CheckResult> {
    const manifest = this.#manifest
    if (!manifest.crossStore && !this.#hasTransform(direction)) {
      throw new MigrateError(`The plan of ${manifest.id} has no ${direction} transform.`)
    }
    if (manifest.crossStore) {
      const diff = await new CrossStore(this.#runtime, manifest).diff(direction)
      return this.#record('full_diff', direction, {
        rowsCompared: diff.compared,
        mismatches: diff.keys.length,
        keys: diff.keys,
      })
    }
    const hook = this.#runtime.hookOf(manifest, direction)
    this.#forwardBad.clear()
    const { compared, keys } = await this.#scan(direction)
    // A target row with no source row is a mismatch of a table rewrite.
    if (direction === 'forward') keys.push(...(await this.#orphans()))
    // The database counts the mismatches of an expression transform, not the rows.
    const rows = hook ? compared : await this.#total()
    return this.#record('full_diff', direction, {
      rowsCompared: rows,
      mismatches: keys.length,
      keys,
    })
  }

  /** The count of the rows that the ranges hold, and the keys of the rows that do not match. */
  async #scan(direction: Direction): Promise<{ compared: number; keys: unknown[] }> {
    let compared = 0
    const keys: unknown[] = []
    let lo: unknown = null
    for (;;) {
      const hi = await this.#rangeEnd(lo)
      if (hi == null) break
      const [count, rows] = await this.#badRows(lo, hi, direction)
      const bad = direction === 'reverse' ? await this.#afterForward(rows, lo, hi) : rows
      compared += count
      for (const row of bad) keys.push(row[this.#manifest.source.key])
      lo = hi
    }
    return { compared, keys }
  }

  /** The rows of a reverse diff that are not as the forward transform left them. */
  async #afterForward(rows: Row[], lo: unknown, hi: unknown): Promise<Row[]> {
    const bad: Row[] = []
    for (const row of rows) if (await this.#forwardBadRow(row, lo, hi)) bad.push(row)
    return bad
  }

  async #orphans(): Promise<unknown[]> {
    const { db } = this.#runtime
    if (!hasStatement(this.#manifest, 'orphans')) return []
    if (num((await db.run(statementOf(this.#manifest, 'orphans'))).rows[0]?.n) === 0) return []
    return (await db.run(statementOf(this.#manifest, 'orphanKeys'))).rows.map(row => row.k)
  }

  async #total(): Promise<number> {
    return num((await this.#runtime.db.run(statementOf(this.#manifest, 'total'))).rows[0]?.n)
  }

  async #record(
    kind: CheckRow['kind'],
    direction: Direction,
    {
      rowsCompared,
      mismatches,
      keys,
    }: { rowsCompared: number; mismatches: number; keys: unknown[] },
    name: string | null = null,
  ): Promise<CheckResult> {
    await this.#runtime.ledger.addCheck(this.#manifest.id, {
      kind,
      direction,
      name,
      rowsCompared,
      mismatches,
      sampleKeys: keys,
    })
    return { kind, direction, name, rowsCompared, mismatches, sampleKeys: keys.slice(0, 20) }
  }

  async #rangeEnd(lo: unknown): Promise<unknown> {
    const name = lo === null ? 'rangeEndFirst' : 'rangeEnd'
    const limit = this.#manifest.backfill.batch
    return (await this.#runtime.db.run(statementOf(this.#manifest, name), { lo, limit })).rows[0]
      ?.hi
  }

  #hasTransform(direction: Direction): boolean {
    const name = direction === 'forward' ? this.#manifest.forwardHook : this.#manifest.reverseHook
    return name !== null || hasStatement(this.#manifest, `diff${capital(direction)}`)
  }

  /** The count of the rows of a range, and the rows that are not the transform of a direction. */
  async #badRows(lo: unknown, hi: unknown, direction: Direction): Promise<[number, Row[]]> {
    const { db } = this.#runtime
    const manifest = this.#manifest
    const suffix = lo === null ? 'First' : ''
    const binds = { lo, hi }
    const hook = this.#runtime.hookOf(manifest, direction)
    if (hook) {
      const { rows } = await db.run(statementOf(manifest, `selectRange${suffix}`), binds)
      const bad: Row[] = []
      for (const row of rows) if (!(await this.#same(row, hook, direction))) bad.push(row)
      return [rows.length, bad]
    }
    const name = `diff${capital(direction)}`
    const count = num((await db.run(statementOf(manifest, `${name}${suffix}`), binds)).rows[0]?.n)
    if (count === 0) return [0, []]
    return [0, (await db.run(statementOf(manifest, `${name}Rows${suffix}`), binds)).rows]
  }

  /** True when the row is not as the forward transform left it. */
  async #forwardBadRow(row: Row, lo: unknown, hi: unknown): Promise<boolean> {
    if (!this.#hasTransform('forward')) return true
    const hook = this.#runtime.hookOf(this.#manifest, 'forward')
    if (hook) return !(await this.#same(row, hook, 'forward'))
    const range = JSON.stringify([lo, hi])
    let bad = this.#forwardBad.get(range)
    if (!bad) {
      const rows = (await this.#badRows(lo, hi, 'forward'))[1]
      bad = rows.map(item => String(item[this.#manifest.source.key]))
      this.#forwardBad.set(range, bad)
    }
    return bad.includes(String(row[this.#manifest.source.key]))
  }

  async #same(row: Row, hook: Hook, direction: Direction): Promise<boolean> {
    const manifest = this.#manifest
    const values = await this.#runtime.hookValues(manifest, row, hook, direction)
    return writesOf(manifest, direction).every(column =>
      compareValues(
        values[column],
        writtenValue(manifest, row, column, direction),
        manifest.compare,
      ),
    )
  }
}
