import type { Authz } from './authz.js'
import type { Context, Decision, Principal, Resource } from './types.js'

/** The result of a check in a host adapter: 401 (no principal), 403 (denied) or 200. */
export type Outcome =
  | { status: 401 }
  | { status: 403; decision: Decision }
  | { status: 200; principal: Principal; decision: Decision }

/**
 * The check of a host adapter (A5). With no principal it is 401. A decision that does not allow
 * (also `ERROR`) is 403. The host adapters for Express, Fastify, Hono, NestJS, Next.js and Remix
 * use it.
 */
// skillsaw-exempt CQ-PARAM: Public API. A change of the parameters breaks the callers.
export async function authorize(
  authz: Authz,
  principal: Principal | null | undefined,
  action: string,
  resource: Resource,
  context: Context = {},
): Promise<Outcome> {
  if (!principal) return { status: 401 }
  const decision = await authz.can(principal, action, resource, context)
  return decision.allow ? { status: 200, principal, decision } : { status: 403, decision }
}

/** The JSON body of a 401 or a 403. A 403 has the reason and the deciding policy. */
export function deniedBody(outcome: Exclude<Outcome, { status: 200 }>): Record<string, string> {
  if (outcome.status === 401) return { error: 'unauthenticated' }
  const { reason, policy } = outcome.decision
  return { error: 'forbidden', reason, ...(policy === undefined ? {} : { policy }) }
}

/** The options that each host adapter takes. */
export interface AuthzHostOptions<Request> {
  authz: Authz
  /** The principal of a request (from an identity adapter), or null. */
  principal(request: Request): Principal | null | Promise<Principal | null>
  /** The ABAC context of a request (SPEC 11.1). Default: `{}`. */
  context?(request: Request): Context
}
