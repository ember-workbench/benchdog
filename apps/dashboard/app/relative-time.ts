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
  return dayAge(Math.floor(age / DAY)) ?? new Date(at).toISOString().slice(0, 10)
}

/** An age in days, or in weeks from 1 to 4 weeks. `null` for a year or more. */
function dayAge(days: number): string | null {
  if (days >= 7 && days < 28) return `${Math.floor(days / 7)} w`
  return days < 365 ? `${days} d` : null
}

/** The full local time, for the `title` of a relative time: `7 Dec 2026, 14:02:10`. */
export function fullTime(iso: string | null | undefined): string {
  const at = iso ? Date.parse(iso) : NaN
  if (Number.isNaN(at)) return ''
  return new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' })
}
