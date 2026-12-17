import type {
  DirectoryAdapter,
  DirectoryUser,
  GrantStore,
  StoreAuditInput,
} from '@benchdog-ts/authz'
import type { WorkOS } from '@workos-inc/node'

type Fetch = (url: string, init?: RequestInit) => Promise<Response>

export interface WorkosDirectoryOptions {
  /** The WorkOS API key (`sk_...`). */
  apiKey: string
  fetch?: Fetch
}

interface WorkosUser {
  id: string
  email?: string
  first_name?: string | null
  last_name?: string | null
}

const toUser = (u: WorkosUser): DirectoryUser => {
  const name = [u.first_name, u.last_name].filter(Boolean).join(' ')
  return { id: u.id, ...(u.email ? { email: u.email } : {}), ...(name ? { name } : {}) }
}

/**
 * WorkOS User Management as a directory (decision 12). WorkOS has no user ban: `block`
 * deactivates the organization memberships of the user, and `unblock` reactivates them.
 */
export function workosDirectory(options: WorkosDirectoryOptions): DirectoryAdapter {
  const request = options.fetch ?? ((url, init) => fetch(url, init))

  async function api<T>(method: string, path: string, body?: unknown): Promise<T | null> {
    const response = await request(`https://api.workos.com${path}`, {
      method,
      headers: {
        authorization: `Bearer ${options.apiKey}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    if (response.status === 404) return null
    if (!response.ok) throw new Error(`WorkOS: ${method} ${path} gave ${response.status}`)
    return response.status === 204 ? null : ((await response.json()) as T)
  }

  const memberships = async (id: string, organization?: string) => {
    const q = new URLSearchParams({
      user_id: id,
      ...(organization ? { organization_id: organization } : {}),
    })
    return (
      (
        await api<{ data: { id: string }[] }>(
          'GET',
          `/user_management/organization_memberships?${q}`,
        )
      )?.data ?? []
    )
  }
  const each = async (id: string, verb: 'deactivate' | 'reactivate') => {
    for (const m of await memberships(id))
      await api('PUT', `/user_management/organization_memberships/${m.id}/${verb}`)
  }

  return {
    async list({ query, limit = 50, cursor } = {}) {
      const q = new URLSearchParams({ limit: String(limit) })
      if (cursor) q.set('after', cursor)
      if (query) q.set('email', query)
      const page = await api<{ data: WorkosUser[]; list_metadata?: { after?: string | null } }>(
        'GET',
        `/user_management/users?${q}`,
      )
      const next = page?.list_metadata?.after
      return { users: (page?.data ?? []).map(toUser), ...(next ? { next } : {}) }
    },
    async get(id) {
      const found = await api<WorkosUser>('GET', `/user_management/users/${encodeURIComponent(id)}`)
      return found && toUser(found)
    },
    async invite({ email, tenant, roles }) {
      await api('POST', '/user_management/invitations', {
        email,
        ...(tenant ? { organization_id: tenant } : {}),
        ...(roles?.[0] ? { role_slug: roles[0] } : {}),
      })
      return {}
    },
    block: id => each(id, 'deactivate'),
    unblock: id => each(id, 'reactivate'),
    remove: async id =>
      void (await api('DELETE', `/user_management/users/${encodeURIComponent(id)}`)),
    async setIdpRoles(id, roles, tenant) {
      if (!tenant)
        throw new Error('WorkOS: a role belongs to an organization membership: give the tenant')
      if (roles.length !== 1) throw new Error('WorkOS: a membership has one role')
      const [membership] = await memberships(id, tenant)
      if (!membership) throw new Error(`WorkOS: the user is not in the organization ${tenant}`)
      await api('PUT', `/user_management/organization_memberships/${membership.id}`, {
        role_slug: roles[0],
      })
    },
  }
}

export interface DirectorySyncWebhookOptions {
  /** A WorkOS client: the webhook checks the signature with `workos.webhooks.verifyHeader`. */
  workos: WorkOS
  /** The secret of the webhook endpoint in the WorkOS dashboard. */
  secret: string
  store: GrantStore
  /** The directory group name → the Benchdog role that members of the group get. */
  groupRoles: Record<string, string>
  /** The grant subject of a directory user. Default: the directory user id. */
  subjectOf?(user: { id: string; email?: string }): string
}

const AUDIT: StoreAuditInput = {
  actor: { id: 'scim:workos' },
  source: 'external',
  reason: 'Directory Sync',
}

interface DirectorySyncEvent {
  event: string
  data: {
    id?: string
    organization_id?: string
    user?: { id: string; email?: string }
    group?: { name: string }
  }
}

type SubjectOf = (user: { id: string; email?: string }) => string

const grantOf = (subject: string, role: string, tenant: string | undefined) => ({
  subject,
  role,
  ...(tenant ? { tenant } : {}),
})

/** An event with the reads that each event needs: the organization and the role of the group. */
interface ParsedEvent {
  event: string
  data: DirectorySyncEvent['data']
  tenant: string | undefined
  role: string | undefined
}

/** These reads run for each event, as before: a body with no `data` fails here. */
function parseEvent(payload: string, options: DirectorySyncWebhookOptions): ParsedEvent {
  const event = JSON.parse(payload) as DirectorySyncEvent
  const { data } = event
  const tenant = data.organization_id
  const role = data.group ? options.groupRoles[data.group.name] : undefined
  return { event: event.event, data, tenant, role }
}

/** A user joins or leaves a group. `subjectOf` runs only for an event that this handles. */
async function applyGroupChange(
  options: DirectorySyncWebhookOptions,
  subjectOf: SubjectOf,
  { event, data, tenant, role }: ParsedEvent,
): Promise<void> {
  if (!data.user || !role) return
  if (event === 'dsync.group.user_added') {
    await options.store.grant(grantOf(subjectOf(data.user), role, tenant), AUDIT)
  }
  if (event === 'dsync.group.user_removed') {
    await options.store.revoke(grantOf(subjectOf(data.user), role, tenant), AUDIT)
  }
}

async function revokeDeletedUser(
  options: DirectorySyncWebhookOptions,
  subjectOf: SubjectOf,
  { data, tenant }: ParsedEvent,
): Promise<void> {
  if (!data.id) return
  for (const g of await options.store.grantsFor(subjectOf({ id: data.id })))
    if (g.tenant === tenant) await options.store.revoke(g, AUDIT)
}

async function isSignatureValid(
  options: DirectorySyncWebhookOptions,
  request: Request,
  payload: string,
): Promise<boolean> {
  try {
    await options.workos.webhooks.verifyHeader({
      payload,
      sigHeader: request.headers.get('workos-signature') ?? '',
      secret: options.secret,
    })
    return true
  } catch {
    return false
  }
}

/**
 * A route for WorkOS Directory Sync events (decision 12). A user that joins a group in
 * `groupRoles` gets the role in the organization of the directory; a user that leaves the
 * group, or is deleted, loses it. Each change goes to the authz audit log. A request with a bad
 * signature gets 401 and changes nothing. Benchdog does not run a SCIM server.
 */
export function directorySyncWebhook(options: DirectorySyncWebhookOptions) {
  const subjectOf = options.subjectOf ?? (u => u.id)
  return async (request: Request): Promise<Response> => {
    const payload = await request.text()
    if (!(await isSignatureValid(options, request, payload)))
      return Response.json({ error: 'invalid signature' }, { status: 401 })
    const parsed = parseEvent(payload, options)
    if (parsed.event === 'dsync.user.deleted') await revokeDeletedUser(options, subjectOf, parsed)
    else await applyGroupChange(options, subjectOf, parsed)
    return Response.json({ received: true })
  }
}
