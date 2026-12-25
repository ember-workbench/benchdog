import type { Change, FlagSet, Json } from '@benchdog-ts/core'

/** One line of a diff: kept (` `), removed (`-`) or added (`+`). */
export interface DiffLine {
  sign: ' ' | '-' | '+'
  text: string
}

/** A change in a few words: `Save the flag new-checkout`. */
export function describe(c: Change): string {
  switch (c.kind) {
    case 'putFlag':
      return `Save the flag ${c.flag.key}`
    case 'deleteFlag':
      return `Delete the flag ${c.key}`
    case 'putSegment':
      return `Save the segment ${c.name}`
    case 'deleteSegment':
      return `Delete the segment ${c.name}`
  }
}

/** `Flag` or `Segment`: the kind of thing that a change saves or deletes. */
export const kindOf = (c: Change) => (c.kind.endsWith('Flag') ? 'Flag' : 'Segment')

/** The key of the flag, or the name of the segment, that a change saves or deletes. */
export const subjectOf = (c: Change) =>
  c.kind === 'putFlag' ? c.flag.key : c.kind === 'deleteFlag' ? c.key : c.name

/** `[i][j]`: the length of the longest common run of `before[i..]` and `after[j..]`. */
function commonRuns(before: string[], after: string[]): number[][] {
  const n = before.length
  const m = after.length
  const lcs = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      lcs[i]![j] =
        before[i] === after[j]
          ? lcs[i + 1]![j + 1]! + 1
          : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!)
  return lcs
}

/** The lines of `before` and `after`, with the longest run of common lines kept (LCS). */
export function diffLines(before: string[], after: string[]): DiffLine[] {
  const lcs = commonRuns(before, after)
  const out: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < before.length && j < after.length) {
    if (before[i] === after[j]) {
      out.push({ sign: ' ', text: before[i]! })
      i++
      j++
    } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) out.push({ sign: '-', text: before[i++]! })
    else out.push({ sign: '+', text: after[j++]! })
  }
  while (i < before.length) out.push({ sign: '-', text: before[i++]! })
  while (j < after.length) out.push({ sign: '+', text: after[j++]! })
  return out
}

const lines = (value: unknown) =>
  value === undefined ? [] : JSON.stringify(value as Json, null, 2).split('\n')

/** The change as a diff against the flag or the segment of today, in the JSON of the API. */
export function changeDiff(c: Change, set: Pick<FlagSet, 'flags' | 'segments'>): DiffLine[] {
  const isFlag = kindOf(c) === 'Flag'
  const key = subjectOf(c)
  // A key can be a name of `Object.prototype` (`constructor`), so only an own key counts.
  const all: object = (isFlag ? set.flags : set.segments) ?? {}
  const now = Object.hasOwn(all, key) ? (all as Record<string, unknown>)[key] : undefined
  const next = c.kind === 'putFlag' ? c.flag : c.kind === 'putSegment' ? c.expression : undefined
  return diffLines(lines(now), lines(next))
}
