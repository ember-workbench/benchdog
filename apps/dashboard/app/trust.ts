import { consentDecision } from '@benchdog-ts/core'
import type { AuditEntry, ConsentState } from '@benchdog-ts/core'

import { LIST_KEYS } from './components/key-hints.gts'

/** The keys of a TRUST list with no page for a row: J and K, and Esc (no ↵). */
export const SELECT_KEYS = LIST_KEYS.filter(k => k.does !== 'opens')

/** The kind of an audit action, such as `flag` for `flag.update`: the chips of the audit log. */
export const auditKind = (action: string) => action.split('.')[0] ?? action

/** One line of the diff of an audit entry: `-` for the value before, `+` for the value after. */
export interface DiffLine {
  sign: '-' | '+'
  text: string
}

type Doc = Record<string, unknown> | null | undefined

/** Each top-level key that changed, as `key: <JSON>` lines (WI-14: the before and after diff). */
export function auditDiff(before: Doc, after: Doc): DiffLine[] {
  const a = before ?? {}
  const b = after ?? {}
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap(key => keyDiff(key, a, b))
}

function keyDiff(key: string, a: object, b: object): DiffLine[] {
  const was = JSON.stringify((a as Record<string, unknown>)[key])
  const now = JSON.stringify((b as Record<string, unknown>)[key])
  if (was === now) return []
  return [
    ...(key in a ? [{ sign: '-' as const, text: `${key}: ${was}` }] : []),
    ...(key in b ? [{ sign: '+' as const, text: `${key}: ${now}` }] : []),
  ]
}

const cell = (value: unknown) => {
  const text = value === undefined || value === null ? '' : String(value)
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/** The audit entries as CSV: only the rows in view (the console workspace PRD, Security). */
export function auditCsv(entries: readonly AuditEntry[]): string {
  const head = 'seq,at,actor,action,object,reason,source\n'
  return (
    head +
    entries
      .map(e =>
        [e.seq, e.at, e.actor.name ?? e.actor.id, e.action, e.flag ?? e.segment, e.reason, e.source]
          .map(cell)
          .join(','),
      )
      .map(line => `${line}\n`)
      .join('')
  )
}

/** Starts a download of `text` as the file `name`. */
export function download(name: string, text: string, type = 'text/csv') {
  const url = URL.createObjectURL(new Blob([text], { type }))
  const link = Object.assign(document.createElement('a'), { href: url, download: name })
  link.click()
  URL.revokeObjectURL(url)
}

const says = (state: ConsentState, kind: string) =>
  ({ full: 'Yes', anonymous: 'Yes, without user id', drop: 'No' })[consentDecision(state, kind)]

/**
 * What each choice of the consent banner lets through (OBSERVE.md section 3.1). The rows come from
 * `consentDecision` of the core, so the table says what the SDKs do.
 */
export function consentRows() {
  const choices: [string, ConsentState][] = [
    ['Accept all', { choice: { analytics: true, replay: true, marketing: true }, gpc: false }],
    ['Refuse all', { choice: { analytics: false, replay: false, marketing: false }, gpc: false }],
  ]
  return choices.map(([choice, state]) => ({
    choice,
    events: says(state, 'event'),
    replay: says(state, 'replay'),
    errors: says(state, 'error'),
    traces: says(state, 'span'),
  }))
}
