const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

/**
 * The age of a time, short, as the boards of the console show it (FR-13 of the console workspace
 * PRD): `now`, `2 min`, `3 h`, `5 d`, `3 w`, `74 d`. A time of more than a year ago is its date.
 * A time in the future (clock skew) is `now`. No time, or a time that does not parse, is `''`.
 */
export function relativeTime(iso: string | null | undefined, now = Date.now()): string {
  const at = iso ? Date.parse(iso) : NaN
  if (Number.isNaN(at)) return ''
  const age = now - at
  if (age < MIN) return 'now'
  if (age < HOUR) return `${Math.floor(age / MIN)} min`
  if (age < DAY) return `${Math.floor(age / HOUR)} h`
  const days = Math.floor(age / DAY)
  if (days < 7) return `${days} d`
  if (days < 28) return `${Math.floor(days / 7)} w`
  if (days < 365) return `${days} d`
  return new Date(at).toISOString().slice(0, 10)
}

/** The full local time, for the `title` of a relative time: `7 Dec 2026, 14:02:10`. */
export function fullTime(iso: string | null | undefined): string {
  const at = iso ? Date.parse(iso) : NaN
  if (Number.isNaN(at)) return ''
  return new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' })
}
