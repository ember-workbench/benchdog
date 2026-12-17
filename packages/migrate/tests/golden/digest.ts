import { createHash } from 'node:crypto'

/** The JSON of a value. The order of the keys counts: a lock file keeps it. */
export const canonical = (value: unknown): string => JSON.stringify(value)

/** A short digest of the output of a call: its value, or the name and message of its error. */
export function outcome(run: () => unknown): string {
  let text: string
  try {
    text = canonical({ value: run() ?? null })
  } catch (error) {
    const failure = error as Error
    text = canonical({ error: `${failure.name}: ${failure.message}` })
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
