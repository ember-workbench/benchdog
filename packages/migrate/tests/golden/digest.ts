import { createHash } from 'node:crypto'

/** Marks the values that JSON drops or changes, so that the digest tells them apart. */
function mark(_key: string, value: unknown): unknown {
  if (value === undefined) return { $undefined: true }
  if (typeof value === 'number' && !Number.isFinite(value)) return { $number: String(value) }
  if (typeof value === 'bigint') return { $bigint: String(value) }
  return value
}

/** The JSON of a value. The order of the keys counts: a lock file keeps it. */
export const canonical = (value: unknown): string => JSON.stringify(value, mark) ?? '"$none"'

/** The type and the message of a thrown value. */
function failure(error: unknown): string {
  if (error instanceof Error) return `${error.constructor.name}: ${error.message}`
  return `thrown ${typeof error}: ${String(error)}`
}

/**
 * A short digest of the output of a call: its value (undefined, null and a dropped key are three
 * different values), or the type and the message of its error.
 */
export function outcome(run: () => unknown): string {
  let text: string
  try {
    text = canonical({ value: run() })
  } catch (error) {
    text = canonical({ error: failure(error) })
  }
  return createHash('sha256').update(text).digest('hex').slice(0, 16)
}

/** Reads the `undefined` and the dates of a recorded argument. */
export function revive(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(revive)
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    if ('$u' in record) return undefined
    if ('$d' in record) return new Date(record.$d as number)
    return Object.fromEntries(Object.entries(record).map(([key, item]) => [key, revive(item)]))
  }
  return value
}
