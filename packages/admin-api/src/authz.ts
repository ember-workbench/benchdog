import {
  createAuthz,
  memoryEngine,
  policyWithStoreRoles,
  sameGrant,
  verifyAuthzAuditChain,
} from '@benchdog-ts/authz'
import type {
  AuthzStore,
  DirectoryAdapter,
  Grant,
  GrantStore,
  Policy,
  Principal,
  Resource,
  RoleDefinition,
  StoreAuditInput,
} from '@benchdog-ts/authz'

import { DASHBOARD_PERMISSIONS, DASHBOARD_ROLES } from './index.js'
import type {
  AuthzAdminContext,
  AuthzAdminHandler,
  DashboardPermission,
  Role,
  User,
} from './index.js'

/** A change to the authz store, as an approval request keeps it. */
export type AuthzChange =
  | { kind: 'putRole'; name: string; role: RoleDefinition }
  | { kind: 'deleteRole'; name: string }
  | { kind: 'grant'; grant: Grant }
  | { kind: 'revoke'; grant: Grant }

export type AuthzApprovalState = 'pending' | 'rejected' | 'applied'

/** An authz change that waits for a second person (four eyes). */
export interface AuthzApproval {
  id: string
  state: AuthzApprovalState
  requestedBy: string
  requestedAt: string
  reason: string
  decidedBy: string | null
  decisionReason?: string
  change: AuthzChange
}

/** Where authz approval requests are kept. */
export interface AuthzApprovalStore {
  create(approval: AuthzApproval): Promise<void>
  get(id: string): Promise<AuthzApproval | undefined>
  list(state?: AuthzApprovalState): Promise<AuthzApproval[]>
  /** Moves a pending request to `next`. Gives `undefined` when it is not pending. */
  decide(
    id: string,
    next: Pick<AuthzApproval, 'state' | 'decidedBy' | 'decisionReason'>,
  ): Promise<AuthzApproval | undefined>
}

/** Authz approval requests in memory. */
export class MemoryAuthzApprovalStore implements AuthzApprovalStore {
  readonly #items = new Map<string, AuthzApproval>()
  async create(approval: AuthzApproval) {
    this.#items.set(approval.id, structuredClone(approval))
  }
  async get(id: string) {
    const item = this.#items.get(id)
    return item && structuredClone(item)
  }
  async list(state?: AuthzApprovalState) {
    return [...this.#items.values()]
      .filter(a => !state || a.state === state)
      .sort((a, b) => a.requestedAt.localeCompare(b.requestedAt))
      .map(a => structuredClone(a))
  }
  async decide(id: string, next: Pick<AuthzApproval, 'state' | 'decidedBy' | 'decisionReason'>) {
    const item = this.#items.get(id)
    if (!item || item.state !== 'pending') return undefined
    Object.assign(item, next)
    return structuredClone(item)
  }
}

/** The permissions of the authz admin routes. */
export type AuthzAdminPermission =
  'authz.read' | 'authz.role.write' | 'authz.grant.write' | 'authz.approve' | 'authz.user.manage'

export interface AuthzAdminOptions {
  store: AuthzStore
  /** The base policy in code (SPEC 11.2). The store roles are added to it (SPEC 11.10). */
  policy: Policy
  /** When true, each change waits for a second person. */
  protected?: boolean
  approvals?: AuthzApprovalStore
  /** The principal of a subject (for example from the directory), for effective and explain. */
  principalFor?(subject: string): Promise<Principal | null> | Principal | null
  /**
   * Who can do what. Default: read with a role in one environment or more; write with `admin`
   * in one environment or more; approve with `approver` or `admin` in one environment or more.
   * A8 changes the dashboard to use Authz itself (ADR 0105).
   */
  can?(
    user: User,
    permission: AuthzAdminPermission,
    context: AuthzAdminContext,
  ): boolean | Promise<boolean>
  /**
   * Grants for the dashboard itself (ADR 0105), for example `{ subject: 'val', role: 'editor',
   * tenant: 'development' }`: the tenant is the environment. They join the grant that the
   * `roleFor` shim makes from the role of the host. Deny wins (ADR 0104).
   */
  dashboardGrants?: GrantStore
  /** The policy of the dashboard. Default: `DASHBOARD_POLICY`. */
  dashboardPolicy?: Policy
  /** The users for the Users page. Default: the subjects of the grants. */
  listUsers?(): Promise<{ id: string; name?: string }[]> | { id: string; name?: string }[]
  /**
   * The IdP directory (decision 12): the Users page lists its users, and the user routes
   * invite, block, unblock and remove users and set their IdP roles. See the
   * `@benchdog-ts/directory-*` packages. With no directory, the user routes give 404.
   */
  directory?: DirectoryAdapter
}

/** The dashboard permissions as a policy: the four built-in roles (ADR 0105). */
export const DASHBOARD_POLICY: Policy = {
  roles: Object.fromEntries(
    (Object.entries(DASHBOARD_ROLES) as [Role, DashboardPermission[]][]).map(
      ([role, permissions]) => [role, { permissions: [...permissions] }],
    ),
  ),
  rules: [],
}

/** The authz admin permission → the dashboard permission that gives it. */
const ADMIN_PERMISSION: Record<AuthzAdminPermission, DashboardPermission> = {
  'authz.read': 'flag.read',
  'authz.role.write': 'authz.role.write',
  'authz.grant.write': 'authz.grant.write',
  'authz.approve': 'approval.approve',
  'authz.user.manage': 'authz.user.manage',
}

class Problem extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

const json = (body: unknown, status = 200) =>
  new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: body === null ? {} : { 'content-type': 'application/json' },
  })

const invalid = (message: string) => new Problem(422, 'INVALID', message)

const PATTERN = /^(\*|[^\s.*]+(\.[^\s.*]+)*\.(\*|[^\s.*]+))$/

const readBody = async (request: Request): Promise<Record<string, unknown>> => {
  try {
    const body: unknown = await request.json()
    if (body && typeof body === 'object' && !Array.isArray(body))
      return body as Record<string, unknown>
  } catch {
    // Falls through to the error below.
  }
  throw invalid('The body must be a JSON object')
}

const readReason = (value: unknown): string => {
  if (typeof value !== 'string' || value.trim() === '' || value.length > 1000)
    throw invalid('A reason (1 to 1000 characters) is required')
  return value
}

const readRole = (body: Record<string, unknown>): RoleDefinition => {
  const { permissions, description } = body
  if (
    !Array.isArray(permissions) ||
    !permissions.every(p => typeof p === 'string' && PATTERN.test(p))
  )
    throw invalid('"permissions" must be a list of permission patterns (SPEC 11.1)')
  if (description !== undefined && typeof description !== 'string')
    throw invalid('"description" must be a string')
  return {
    permissions: permissions as string[],
    ...(description === undefined ? {} : { description }),
  }
}

const text = (x: unknown) => typeof x === 'string' && x !== ''

/** Checks the subject, the role and the effect of a grant body. */
const checkGrantWho = (g: Record<string, unknown>) => {
  if (!text(g.subject) || !text(g.role)) throw invalid('A grant has a "subject" and a "role"')
  if (g.effect !== undefined && g.effect !== 'allow' && g.effect !== 'deny')
    throw invalid('"effect" is "allow" or "deny"')
}

/** Checks the tenant and the resource of a grant body. Gives the resource. */
const checkGrantScope = (g: Record<string, unknown>) => {
  if (g.tenant !== undefined && !text(g.tenant)) throw invalid('"tenant" must be a string')
  const r = g.resource as Record<string, unknown> | undefined
  if (r !== undefined && (!r || !text(r.kind) || !text(r.id)))
    throw invalid('"resource" has a "kind" and an "id"')
  return r
}

const readGrant = (value: unknown): Grant => {
  if (!value || typeof value !== 'object') throw invalid('"grant" is required')
  const g = value as Record<string, unknown>
  checkGrantWho(g)
  const r = checkGrantScope(g)
  return {
    subject: g.subject as string,
    role: g.role as string,
    effect: g.effect === 'deny' ? 'deny' : 'allow',
    ...(g.tenant === undefined ? {} : { tenant: g.tenant as string }),
    ...(r === undefined ? {} : { resource: { kind: r.kind as string, id: r.id as string } }),
  }
}

const readResource = (value: unknown): Resource => {
  const r = value as Record<string, unknown> | undefined
  if (!r || !text(r.kind)) throw invalid('"resource" has a "kind"')
  const attributes = r.attributes ?? {}
  if (typeof attributes !== 'object' || Array.isArray(attributes))
    throw invalid('"attributes" must be an object')
  return {
    kind: r.kind as string,
    ...(text(r.id) ? { id: r.id as string } : {}),
    ...(text(r.tenant) ? { tenant: r.tenant as string } : {}),
    attributes: attributes as Record<string, unknown>,
  }
}

/** What each route needs: the options, the stores and the checks of one `authzAdmin` call. */
interface Deps {
  options: AuthzAdminOptions
  store: AuthzStore
  approvals: AuthzApprovalStore
  allows: NonNullable<AuthzAdminHandler['allows']>
  can: NonNullable<AuthzAdminOptions['can']>
  policy: () => Promise<Policy>
  principalOf: (subject: string) => Promise<Principal>
  apply: (change: AuthzChange, audit: StoreAuditInput) => Promise<unknown>
}

/** One request, as a route reads it. */
interface Call {
  d: Deps
  request: Request
  method: string
  path: string
  url: URL
  context: AuthzAdminContext
}

/** A route gives a response, or `undefined` to let the next route try the request. */
type Route = (call: Call) => Promise<Response | undefined>

const unauthenticated = () => new Problem(401, 'UNAUTHENTICATED', 'Sign in first')

const need = async (call: Call, permission: AuthzAdminPermission): Promise<User> => {
  const user = call.context.user
  if (!user) throw unauthenticated()
  if (!(await call.d.can(user, permission, call.context)))
    throw new Problem(403, 'FORBIDDEN', `This needs ${permission}`)
  return user
}

const auditOf = (call: Call, u: User, reason: string): StoreAuditInput => {
  const source = call.request.headers.get('x-benchdog-source')
  return {
    actor: { id: u.id, ...(u.name ? { name: u.name } : {}) },
    source: source === 'dashboard' || source === 'cli' ? source : 'api',
    reason,
  }
}

/** Applies a change, or keeps it as an approval request (202) when the store is protected. */
const change = async (
  call: Call,
  pending: { user: User; next: AuthzChange; reason: string },
  done: () => Response,
) => {
  const { user: u, next, reason } = pending
  if (call.d.options.protected) {
    const approval: AuthzApproval = {
      id: globalThis.crypto.randomUUID(),
      state: 'pending',
      requestedBy: u.id,
      requestedAt: new Date().toISOString(),
      reason,
      decidedBy: null,
      change: next,
    }
    await call.d.approvals.create(approval)
    return json(approval, 202)
  }
  await call.d.apply(next, auditOf(call, u, reason))
  return done()
}

const meRoute: Route = async call => {
  if (call.method !== 'GET' || call.path !== '/me') return undefined
  const user = call.context.user
  if (!user) throw unauthenticated()
  const permissions: Record<string, string[]> = {}
  for (const e of call.context.environments) {
    const list: string[] = []
    for (const p of DASHBOARD_PERMISSIONS)
      if (await call.d.allows(user, p, e.name, call.context)) list.push(p)
    permissions[e.name] = list.sort()
  }
  return json({ permissions })
}

const directoryListRoute: Route = async call => {
  const { directory } = call.d.options
  if (call.method !== 'GET' || call.path !== '/users' || !directory) return undefined
  await need(call, 'authz.read')
  const query = call.url.searchParams.get('q') ?? undefined
  const cursor = call.url.searchParams.get('cursor') ?? undefined
  return json(
    await directory.list({
      ...(query ? { query } : {}),
      ...(cursor ? { cursor } : {}),
    }),
  )
}

const inviteUser = async (directory: DirectoryAdapter, body: Record<string, unknown>) => {
  if (!text(body.email)) throw invalid('"email" is required')
  const roles = Array.isArray(body.roles) ? body.roles.filter(text) : undefined
  return json(
    await directory.invite({
      email: body.email as string,
      ...(text(body.name) ? { name: body.name as string } : {}),
      ...(text(body.tenant) ? { tenant: body.tenant as string } : {}),
      ...(roles ? { roles: roles as string[] } : {}),
    }),
    201,
  )
}

const setIdpRoles = async (
  directory: DirectoryAdapter,
  id: string,
  body: Record<string, unknown>,
) => {
  if (!Array.isArray(body.roles) || !body.roles.every(text))
    throw invalid('"roles" must be a list of role names')
  await directory.setIdpRoles(
    id,
    body.roles as string[],
    text(body.tenant) ? (body.tenant as string) : undefined,
  )
  return json({ id, roles: body.roles })
}

type UserAction = (
  directory: DirectoryAdapter,
  id: string,
  body: Record<string, unknown>,
) => Promise<Response>

/** The change routes of one user, by method and sub-path (`block`, `unblock`, `idp-roles`). */
const USER_ACTIONS: Record<string, UserAction> = {
  'POST block': async (directory, id) => (await directory.block(id), json({ id })),
  'POST unblock': async (directory, id) => (await directory.unblock(id), json({ id })),
  'PUT idp-roles': setIdpRoles,
  'DELETE ': async (directory, id) => (await directory.remove(id), json(null, 204)),
}

const changeUser = async (
  directory: DirectoryAdapter,
  target: { method: string; id: string; sub: string | undefined },
  body: Record<string, unknown>,
): Promise<Response | undefined> => {
  const { method, id, sub } = target
  if (method === 'POST' && id === 'invite' && !sub) return inviteUser(directory, body)
  return USER_ACTIONS[`${method} ${sub ?? ''}`]?.(directory, id, body)
}

const userRoute: Route = async call => {
  const m = /^\/users\/(invite|[^/]+)(?:\/(block|unblock|idp-roles))?$/.exec(call.path)
  if (!m) return undefined
  const { directory } = call.d.options
  if (!directory) throw new Problem(404, 'NOT_FOUND', 'The host has no directory adapter')
  const id = decodeURIComponent(m[1]!)
  if (call.method === 'GET' && !m[2] && id !== 'invite') {
    await need(call, 'authz.read')
    const found = await directory.get(id)
    if (!found) throw new Problem(404, 'NOT_FOUND', `No user "${id}"`)
    return json(found)
  }
  await need(call, 'authz.user.manage')
  const body = await readBody(call.request)
  readReason(body.reason)
  return changeUser(directory, { method: call.method, id, sub: m[2] }, body)
}

const usersRoute: Route = async call => {
  if (call.method !== 'GET' || call.path !== '/users') return undefined
  await need(call, 'authz.read')
  const { options, store } = call.d
  const users = options.listUsers
    ? await options.listUsers()
    : [...new Set((await store.list()).map(g => g.subject))].sort().map(id => ({ id }))
  return json({ users })
}

const rolesRoute: Route = async call => {
  if (call.method !== 'GET' || call.path !== '/roles') return undefined
  await need(call, 'authz.read')
  const roles = await call.d.store.roles()
  return json({
    code: call.d.options.policy.roles,
    store: roles,
    roles: (await call.d.policy()).roles,
  })
}

const putRole = async (call: Call, name: string) => {
  const u = await need(call, 'authz.role.write')
  const body = await readBody(call.request)
  const reason = readReason(body.reason)
  const role = readRole(body)
  return change(call, { user: u, next: { kind: 'putRole', name, role }, reason }, () =>
    json({ name, ...role }),
  )
}

const deleteRole = async (call: Call, name: string) => {
  const u = await need(call, 'authz.role.write')
  const reason = readReason((await readBody(call.request)).reason)
  if (!Object.hasOwn(await call.d.store.roles(), name))
    throw new Problem(404, 'NOT_FOUND', `No store role "${name}"`)
  return change(call, { user: u, next: { kind: 'deleteRole', name }, reason }, () =>
    json(null, 204),
  )
}

const roleRoute: Route = async call => {
  const m = /^\/roles\/([^/]+)$/.exec(call.path)
  if (!m) return undefined
  const name = decodeURIComponent(m[1]!)
  if (call.method === 'PUT') return putRole(call, name)
  if (call.method === 'DELETE') return deleteRole(call, name)
  return undefined
}

const grantsRoute: Route = async call => {
  if (call.method !== 'GET' || call.path !== '/grants') return undefined
  await need(call, 'authz.read')
  const subject = call.url.searchParams.get('subject')
  const { store } = call.d
  return json({ grants: subject ? await store.grantsFor(subject) : await store.list() })
}

const hasGrant = async (store: AuthzStore, grant: Grant) =>
  (await store.grantsFor(grant.subject)).some(g => sameGrant(g, grant))

const grantRoute: Route = async call => {
  if (call.method !== 'POST' || call.path !== '/grants') return undefined
  const u = await need(call, 'authz.grant.write')
  const body = await readBody(call.request)
  const reason = readReason(body.reason)
  const grant = readGrant(body.grant)
  const had = await hasGrant(call.d.store, grant)
  return change(call, { user: u, next: { kind: 'grant', grant }, reason }, () =>
    json({ grant }, had ? 200 : 201),
  )
}

const revokeRoute: Route = async call => {
  if (call.method !== 'POST' || call.path !== '/grants/revoke') return undefined
  const u = await need(call, 'authz.grant.write')
  const body = await readBody(call.request)
  const reason = readReason(body.reason)
  const grant = readGrant(body.grant)
  if (!(await hasGrant(call.d.store, grant))) throw new Problem(404, 'NOT_FOUND', 'No such grant')
  return change(call, { user: u, next: { kind: 'revoke', grant }, reason }, () => json({ grant }))
}

/** The tenant and the resource of the query of an effective-permissions request. */
const effectiveScope = (params: URLSearchParams) => {
  const tenant = params.get('tenant') ?? undefined
  const kind = params.get('kind')
  const id = params.get('id')
  return {
    ...(tenant ? { tenant } : {}),
    ...(kind ? { resource: { kind, ...(id ? { id } : {}) } } : {}),
  }
}

const effectiveRoute: Route = async call => {
  const m = /^\/subjects\/([^/]+)\/effective$/.exec(call.path)
  if (call.method !== 'GET' || !m) return undefined
  await need(call, 'authz.read')
  const subject = decodeURIComponent(m[1]!)
  const scope = effectiveScope(call.url.searchParams)
  const current = await call.d.policy()
  const principal = await createAuthz({
    engine: memoryEngine(current),
    grants: call.d.store,
  }).principalFor(await call.d.principalOf(subject), scope)
  const permissions = new Set(principal.permissions ?? [])
  for (const r of principal.roles)
    for (const p of current.roles[r]?.permissions ?? []) permissions.add(p)
  return json({
    subject,
    ...(scope.tenant ? { tenant: scope.tenant } : {}),
    roles: principal.roles,
    permissions: [...permissions].sort(),
  })
}

const explainRoute: Route = async call => {
  if (call.method !== 'POST' || call.path !== '/explain') return undefined
  await need(call, 'authz.read')
  const body = await readBody(call.request)
  if (!text(body.subject) || !text(body.action))
    throw invalid('"subject" and "action" are required')
  const ctx = (body.context ?? {}) as Record<string, unknown>
  const authz = createAuthz({
    engine: memoryEngine(await call.d.policy(), { explain: true }),
    grants: call.d.store,
  })
  return json(
    await authz.can(
      await call.d.principalOf(body.subject as string),
      body.action as string,
      readResource(body.resource),
      ctx,
    ),
  )
}

const auditRoute: Route = async call => {
  if (call.method !== 'GET' || call.path !== '/audit') return undefined
  await need(call, 'authz.read')
  const entries = await call.d.store.auditLog()
  return json({ entries, chain: await verifyAuthzAuditChain(entries) })
}

const approvalsRoute: Route = async call => {
  if (call.method !== 'GET' || call.path !== '/approvals') return undefined
  await need(call, 'authz.read')
  const state = call.url.searchParams.get('state')
  return json({
    approvals: await call.d.approvals.list((state as AuthzApprovalState | null) ?? undefined),
  })
}

const decideRoute: Route = async call => {
  const m = /^\/approvals\/([^/]+)\/(approve|reject)$/.exec(call.path)
  if (call.method !== 'POST' || !m) return undefined
  const u = await need(call, 'authz.approve')
  const reason = readReason((await readBody(call.request)).reason)
  const { approvals } = call.d
  const approval = await approvals.get(decodeURIComponent(m[1]!))
  if (!approval) throw new Problem(404, 'NOT_FOUND', 'No such approval request')
  if (approval.requestedBy === u.id)
    throw new Problem(403, 'FORBIDDEN', 'A second person must decide')
  const decided = await approvals.decide(approval.id, {
    state: m[2] === 'approve' ? 'applied' : 'rejected',
    decidedBy: u.id,
    decisionReason: reason,
  })
  if (!decided) throw new Problem(409, 'CONFLICT', 'The request is not pending')
  if (decided.state === 'applied')
    await call.d.apply(decided.change, {
      actor: { id: decided.requestedBy },
      source: 'api',
      reason: `${decided.reason} (approved by ${u.id}: ${reason})`,
    })
  return json(decided)
}

/** The routes, in the order that they try a request. */
const ROUTES: Route[] = [
  meRoute,
  directoryListRoute,
  userRoute,
  usersRoute,
  rolesRoute,
  roleRoute,
  grantsRoute,
  grantRoute,
  revokeRoute,
  effectiveRoute,
  explainRoute,
  auditRoute,
  approvalsRoute,
  decideRoute,
]

const problemResponse = (e: Problem) =>
  new Response(
    JSON.stringify({ type: 'about:blank', title: e.message, status: e.status, code: e.code }),
    {
      status: e.status,
      headers: { 'content-type': 'application/problem+json' },
    },
  )

const route = async (call: Call): Promise<Response> => {
  try {
    for (const candidate of ROUTES) {
      const response = await candidate(call)
      if (response) return response
    }
    throw new Problem(404, 'NOT_FOUND', `No route for ${call.method} /authz${call.path}`)
  } catch (e) {
    if (!(e instanceof Problem)) throw e
    return problemResponse(e)
  }
}

/** The dashboard check: does the user have the permission in the environment? */
const dashboardCheck = (options: AuthzAdminOptions): NonNullable<AuthzAdminHandler['allows']> => {
  // The dogfood (ADR 0105): the roleFor shim gives a grant for the environment, and the
  // dashboard grants join it.
  const dashboard = createAuthz({
    engine: memoryEngine(options.dashboardPolicy ?? DASHBOARD_POLICY),
    grants: {
      grantsFor: async () => [],
      grant: async () => {},
      revoke: async () => {},
      list: async () => [],
    },
  })
  return async (user, permission, environment, context) => {
    const role = await context.roleFor(user, environment)
    const grants: Grant[] = [
      ...(role ? [{ subject: user.id, role, tenant: environment }] : []),
      ...((await options.dashboardGrants?.grantsFor(user.id)) ?? []),
    ]
    const principal = await createAuthz({
      engine: memoryEngine(options.dashboardPolicy ?? DASHBOARD_POLICY),
      grants: {
        grantsFor: async () => grants,
        grant: async () => {},
        revoke: async () => {},
        list: async () => grants,
      },
    }).principalFor(
      { id: user.id, kind: 'user', roles: [], attributes: {} },
      { tenant: environment },
    )
    const dot = permission.lastIndexOf('.')
    const decision = await dashboard.can(principal, permission.slice(dot + 1), {
      kind: permission.slice(0, dot),
      tenant: environment,
      attributes: {},
    })
    return decision.allow
  }
}

/** The authz admin routes for `createAdminApi({ authz })` (A6). */
export function authzAdmin(options: AuthzAdminOptions): AuthzAdminHandler {
  const { store } = options
  const allows = dashboardCheck(options)
  const deps: Deps = {
    options,
    store,
    approvals: options.approvals ?? new MemoryAuthzApprovalStore(),
    allows,
    can:
      options.can ??
      (async (user, permission, context) => {
        for (const e of context.environments)
          if (await allows(user, ADMIN_PERMISSION[permission], e.name, context)) return true
        return false
      }),
    policy: async () => policyWithStoreRoles(options.policy, await store.roles()),
    principalOf: async subject =>
      (await options.principalFor?.(subject)) ?? {
        id: subject,
        kind: 'user',
        roles: [],
        attributes: {},
      },
    apply: (next, audit) => applyChange(store, next, audit),
  }
  return {
    allows,
    handle: (request, path, url, context) =>
      route({ d: deps, request, method: request.method, path, url, context }),
  }
}

const applyChange = async (store: AuthzStore, change: AuthzChange, audit: StoreAuditInput) => {
  switch (change.kind) {
    case 'putRole':
      return store.putRole(change.name, change.role, audit)
    case 'deleteRole':
      return store.deleteRole(change.name, audit)
    case 'grant':
      return store.grant(change.grant, audit)
    case 'revoke':
      return store.revoke(change.grant, audit)
  }
}
