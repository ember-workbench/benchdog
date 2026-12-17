import { canonicalJson } from '@benchdog-ts/core'
import type { AuditSource, ChainResult } from '@benchdog-ts/core'

import type { Grant } from './types.js'

/** The actions of the authz audit chain (SPEC 11.10). */
export type AuthzAuditAction =
  | 'authz.role.create'
  | 'authz.role.update'
  | 'authz.role.delete'
  | 'authz.grant.create'
  | 'authz.grant.delete'

/** One entry of the authz audit chain: the section 8 format, with `environment: "authz"`. */
export interface AuthzAuditEntry {
  seq: number
  at: string
  environment: 'authz'
  action: AuthzAuditAction
  actor: { id: string; name?: string }
  source: AuditSource
  reason?: string
  before: Record<string, unknown> | null
  after: Record<string, unknown> | null
  prevHash: string
  hash: string
}

/** Who made a change, from where, and why. */
export interface AuthzAuditInput {
  actor: { id: string; name?: string }
  source: AuditSource
  reason?: string
}

/** The actor of a change that gives no audit input (a change in code). */
export const CODE_AUDIT: AuthzAuditInput = { actor: { id: 'benchdog:code' }, source: 'code' }

const GENESIS = '0'.repeat(64)

/** Canonical JSON (RFC 8785), as SPEC section 8 says. */
export const authzAuditCanonical = (value: unknown): string => canonicalJson(value)

/** The lowercase hex SHA-256 of the canonical JSON of a value. */
export async function hashCanonical(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalJson(value))
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('')
}

export const hashAuthzAuditEntry = (entry: Omit<AuthzAuditEntry, 'hash'>): Promise<string> =>
  hashCanonical(entry)

/** Checks the authz chain with the rules of SPEC section 8. */
export async function verifyAuthzAuditChain(
  entries: readonly AuthzAuditEntry[],
): Promise<ChainResult> {
  let prev = GENESIS
  for (const [index, entry] of entries.entries()) {
    if (entry.seq !== index + 1) return { valid: false, seq: entry.seq, error: 'SEQ_GAP' }
    if (entry.prevHash !== prev)
      return { valid: false, seq: entry.seq, error: 'PREV_HASH_MISMATCH' }
    const { hash, ...body } = entry
    if ((await hashAuthzAuditEntry(body)) !== hash)
      return { valid: false, seq: entry.seq, error: 'HASH_MISMATCH' }
    prev = hash
  }
  return { valid: true }
}

const isoSeconds = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z')

/** The next entry of the chain, sealed. A store calls it in the same step as the change. */
// skillsaw-exempt CQ-PARAM: Public API. A change of the parameters breaks the callers.
export async function nextAuthzAuditEntry(
  last: AuthzAuditEntry | undefined,
  action: AuthzAuditAction,
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
  input: AuthzAuditInput,
  now: number,
): Promise<AuthzAuditEntry> {
  const body: Omit<AuthzAuditEntry, 'hash'> = {
    seq: (last?.seq ?? 0) + 1,
    at: isoSeconds(now),
    environment: 'authz',
    action,
    actor: input.actor,
    source: input.source,
    ...(input.reason === undefined ? {} : { reason: input.reason }),
    before: before === null ? null : structuredClone(before),
    after: after === null ? null : structuredClone(after),
    prevHash: last?.hash ?? GENESIS,
  }
  return { ...body, hash: await hashAuthzAuditEntry(body) }
}

/** A grant as the audit chain keeps it: with `effect`, and no undefined fields. */
export const grantRecord = (g: Grant): Record<string, unknown> => ({
  subject: g.subject,
  role: g.role,
  effect: g.effect ?? 'allow',
  ...(g.tenant === undefined ? {} : { tenant: g.tenant }),
  ...(g.resource === undefined ? {} : { resource: { kind: g.resource.kind, id: g.resource.id } }),
})
