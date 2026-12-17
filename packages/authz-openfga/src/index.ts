import { UnsupportedPlanError } from '@benchdog-ts/authz'
import type {
  Context,
  Decision,
  Policy,
  PolicyEngine,
  Principal,
  QueryPlan,
  Resource,
} from '@benchdog-ts/authz'
import { CredentialsMethod, OpenFgaClient } from '@openfga/sdk'

import { objectId, openFgaModel, patternChain } from './model.js'
import type { TupleKey } from './model.js'

export { objectId, openFgaModel, patternChain, readsResource, refCel } from './model.js'
export type { OpenFgaModel, TupleKey } from './model.js'

export interface OpenFgaOptions {
  /** The OpenFGA HTTP API, for example `http://127.0.0.1:8080`. */
  url: string
  storeId: string
  /** An API token, for an OpenFGA with preshared-key authentication. */
  token?: string
}

const clientOf = (options: OpenFgaOptions & { modelId?: string }) =>
  new OpenFgaClient({
    apiUrl: options.url,
    storeId: options.storeId,
    ...(options.modelId ? { authorizationModelId: options.modelId } : {}),
    ...(options.token
      ? { credentials: { method: CredentialsMethod.ApiToken, config: { token: options.token } } }
      : {}),
  })

const tupleKey = (t: TupleKey) => `${t.user}|${t.relation}|${t.object}|${t.condition?.name ?? ''}`

/** The OpenFGA write limit for one request. */
const BATCH = 100

type Client = ReturnType<typeof clientOf>

const isPolicyObject = (object: string) => /^(role|rule|permission):/.test(object)

/** The policy tuples (on `role`, `rule` and `permission` objects) that the store has. */
async function readPolicyTuples(client: Client): Promise<TupleKey[]> {
  const existing: TupleKey[] = []
  let token: string | undefined
  do {
    const page = await client.read(
      {},
      { pageSize: 100, ...(token ? { continuationToken: token } : {}) },
    )
    for (const { key } of page.tuples)
      if (isPolicyObject(key.object))
        existing.push({
          user: key.user,
          relation: key.relation,
          object: key.object,
          ...(key.condition ? { condition: { name: key.condition.name } } : {}),
        })
    token = page.continuation_token || undefined
  } while (token)
  return existing
}

/** Sends the deletes, then the writes, in batches of `BATCH`. */
async function applyChanges(client: Client, deletes: TupleKey[], writes: TupleKey[]) {
  for (let i = 0; i < deletes.length; i += BATCH)
    await client.write({
      deletes: deletes
        .slice(i, i + BATCH)
        .map(({ user, relation, object }) => ({ user, relation, object })),
    })
  for (let i = 0; i < writes.length; i += BATCH)
    await client.write({ writes: writes.slice(i, i + BATCH) })
}

/**
 * The sync: writes the default model of the policy, and makes the policy tuples in the store
 * equal to the tuples of the model. It deletes the old policy tuples (on `role`, `rule` and
 * `permission` objects). Returns the new model id.
 */
export async function syncOpenFga(
  policy: Policy,
  options: OpenFgaOptions,
): Promise<{ modelId: string; written: number; deleted: number }> {
  const { model, tuples } = openFgaModel(policy)
  const client = clientOf(options)
  const { authorization_model_id: modelId } = await client.writeAuthorizationModel(model)
  const existing = await readPolicyTuples(client)
  const want = new Set(tuples.map(tupleKey))
  const have = new Set(existing.map(tupleKey))
  const deletes = existing.filter(t => !want.has(tupleKey(t)))
  const writes = tuples.filter(t => !have.has(tupleKey(t)))
  await applyChanges(clientOf({ ...options, modelId }), deletes, writes)
  return { modelId, written: writes.length, deleted: deletes.length }
}

interface PermissionQuery {
  principal: Principal
  permission: string
  context: object
}

export interface OpenFgaEngineOptions extends OpenFgaOptions {
  /** The model id that `syncOpenFga` gave. */
  modelId: string
}

/**
 * The OpenFGA engine adapter. The core gives the effective roles (ADR 0104), so the roles and
 * the direct permissions of the principal are contextual tuples. The engine cannot report the
 * rule that decided, so a decision has no `policy` (SPEC 11.5 allows this).
 */
export function openFgaEngine(options: OpenFgaEngineOptions): PolicyEngine {
  const client = clientOf(options)

  const userOf = (p: Principal) => `user:${objectId(p.id)}`
  const contextual = (p: Principal, permission: string): TupleKey[] => [
    ...p.roles.map(r => ({ user: userOf(p), relation: 'assignee', object: `role:${objectId(r)}` })),
    ...(p.permissions ?? []).map(x => ({
      user: userOf(p),
      relation: 'granted',
      object: `permission:${objectId(x)}`,
    })),
    ...patternChain(permission),
  ]
  const facts = (
    p: Principal,
    r: Pick<Resource, 'id' | 'tenant' | 'attributes'>,
    ctx: Context,
  ) => ({
    principal: {
      id: p.id,
      ...(p.tenant === undefined ? {} : { tenant: p.tenant }),
      attributes: p.attributes,
    },
    resource: {
      ...(r.id === undefined ? {} : { id: r.id }),
      ...(r.tenant === undefined ? {} : { tenant: r.tenant }),
      attributes: r.attributes,
    },
    context: ctx,
  })

  async function has(relation: string, q: PermissionQuery): Promise<boolean> {
    const { allowed } = await client.check({
      user: userOf(q.principal),
      relation,
      object: `permission:${objectId(q.permission)}`,
      contextualTuples: contextual(q.principal, q.permission),
      context: q.context,
    })
    return allowed === true
  }

  // skillsaw-exempt CQ-PARAM: Public API. The PolicyEngine interface sets the parameters.
  async function check(
    p: Principal,
    action: string,
    r: Resource,
    ctx: Context = {},
  ): Promise<Decision> {
    const permission = `${r.kind}.${action}`
    const query = { principal: p, permission, context: facts(p, r, ctx) }
    const [denied, granted] = await Promise.all([
      has('check_denied', query),
      has('check_granted', query),
    ])
    if (denied) return { allow: false, reason: 'DENY' }
    return granted ? { allow: true, reason: 'ALLOW' } : { allow: false, reason: 'NO_MATCH' }
  }

  return {
    check,
    checkMany: (p, checks, ctx) =>
      Promise.all(checks.map(c => check(p, c.action, c.resource, ctx))),
    // OpenFGA has no partial evaluation, and ListObjects gives only ids. The plan uses the
    // rules that do not read the resource. When a rule that reads the resource can change the
    // result, the plan cannot hold it (SPEC 11.7).
    // skillsaw-exempt CQ-PARAM: Public API. The PolicyEngine interface sets the parameters.
    async plan(p, action, kind, ctx = {}): Promise<QueryPlan> {
      const permission = `${kind}.${action}`
      const query = { principal: p, permission, context: facts(p, { attributes: {} }, ctx) }
      const [denied, granted, grantedByResource, deniedByResource] = await Promise.all([
        has('denied', query),
        has('granted', query),
        has('granted_r_any', query),
        has('denied_r_any', query),
      ])
      if (denied || (!granted && !grantedByResource)) return 'never'
      if (granted && !deniedByResource) return 'always'
      throw new UnsupportedPlanError(
        `OpenFGA: the plan for ${permission} depends on resource attributes.`,
      )
    },
  }
}
