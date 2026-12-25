import { byCodeUnit, encoder } from './text.js'
import type { Json } from './types.js'

/** The `action` of an audit entry (SPEC section 8). */
export type AuditAction =
  | 'flag.create'
  | 'flag.update'
  | 'flag.delete'
  | 'flag.promote'
  | 'flag.kill'
  | 'segment.create'
  | 'segment.update'
  | 'segment.delete'
  | 'approval.request'
  | 'approval.approve'
  | 'approval.reject'
  | 'schedule.apply'
  | 'rollout.step'
  | 'rollout.halted'
  | 'rollout.completed'

/** Where a change came from. */
export type AuditSource = 'dashboard' | 'api' | 'cli' | 'code' | 'worker' | 'external'

/** One entry of the audit hash chain (SPEC section 8). */
export interface AuditEntry {
  seq: number
  at: string
  environment: string
  flag?: string
  segment?: string
  action: AuditAction
  actor: { id: string; name?: string }
  source: AuditSource
  reason?: string
  before?: { [key: string]: Json } | null
  after?: { [key: string]: Json } | null
  prevHash: string
  hash: string
}

/** The `prevHash` of the first entry. */
// The mark lets a bundler drop it from the RUM SDK, which has a size limit.
export const GENESIS_HASH = /* @__PURE__ */ '0'.repeat(64)

/** The result of {@link verifyAuditChain}. */
export type ChainResult =
  | { valid: true }
  | { valid: false; seq: number; error: 'SEQ_GAP' | 'PREV_HASH_MISMATCH' | 'HASH_MISMATCH' }

/**
 * Canonical JSON (RFC 8785). JavaScript's `JSON.stringify` already gives the RFC's string
 * escapes and number forms, so only the key order needs work.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value)) {
      throw new TypeError('Canonical JSON has no form for a non-finite number')
    }
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => byCodeUnit(a, b))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`
}

const hex = (buffer: ArrayBuffer): string =>
  Array.from(new Uint8Array(buffer), b => b.toString(16).padStart(2, '0')).join('')

/** The SHA-256 hash of an entry without its `hash` field (SPEC section 8). */
export async function hashAuditEntry(
  entry: Omit<AuditEntry, 'hash'> | AuditEntry,
): Promise<string> {
  const { hash: _hash, ...body } = entry as AuditEntry
  const digest = await globalThis.crypto.subtle.digest(
    'SHA-256',
    encoder.encode(canonicalJson(body)),
  )
  return hex(digest)
}

/** Adds `prevHash` and `hash` to an entry. */
export async function sealAuditEntry(
  entry: Omit<AuditEntry, 'hash' | 'prevHash'>,
  prevHash: string,
): Promise<AuditEntry> {
  const body = { ...entry, prevHash }
  return { ...body, hash: await hashAuditEntry(body) }
}

/** Checks a chain in order (SPEC section 8). */
export async function verifyAuditChain(entries: readonly AuditEntry[]): Promise<ChainResult> {
  let prev = GENESIS_HASH
  for (const [index, entry] of entries.entries()) {
    if (entry.seq !== index + 1) return { valid: false, seq: entry.seq, error: 'SEQ_GAP' }
    if (entry.prevHash !== prev) {
      return { valid: false, seq: entry.seq, error: 'PREV_HASH_MISMATCH' }
    }
    if ((await hashAuditEntry(entry)) !== entry.hash) {
      return { valid: false, seq: entry.seq, error: 'HASH_MISMATCH' }
    }
    prev = entry.hash
  }
  return { valid: true }
}
