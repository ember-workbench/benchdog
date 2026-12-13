/** The version of SPEC section 11 that this core implements (`spec/AUTHZ_VERSION`). */
export const AUTHZ_SPEC_VERSION = '1'

export * from './types.js'
export { evalCondition, jsonEqual, partial, combine, negate } from './condition.js'
export type { Scope } from './condition.js'
export {
  decide,
  decisionFor,
  decisionRows,
  evaluatePlan,
  patternMatches,
  plan,
  planFromRows,
  toPlan,
} from './decide.js'
export type { DecisionRow } from './decide.js'
export { claimGrants, effectiveRoles, inScope } from './merge.js'
export type { Target } from './merge.js'
export { MemoryGrantStore, memoryEngine, roleRecord, sameGrant } from './memory.js'
export {
  CODE_AUDIT,
  authzAuditCanonical,
  grantRecord,
  hashAuthzAuditEntry,
  hashCanonical,
  nextAuthzAuditEntry,
  verifyAuthzAuditChain,
} from './audit.js'
export type { AuthzAuditAction, AuthzAuditEntry, AuthzAuditInput } from './audit.js'
export { celCondition } from './cel.js'
export { authorize, deniedBody } from './host.js'
export type { AuthzHostOptions, Outcome } from './host.js'
export { buildFilter } from './filter.js'
export type { FilterBuilder, FilterFields, FilterOp } from './filter.js'
export { AuthzClient, decisionKey, decisionsFor } from './client.js'
export type { DecisionsPayload } from './client.js'
export { createAuthz } from './authz.js'
export { policyWithStoreRoles, sampledDecisions } from './sinks.js'
export type { SampledDecisionsOptions, TracerLike } from './sinks.js'
export type { Authz, AuthzOptions, DecisionEvent } from './authz.js'
export { GitHubOrgError, githubOrgRoles } from './github.js'
export type { GitHubOrgRoles, GitHubOrgRolesOptions } from './github.js'
