/**
 * Roles from the teams of a GitHub organization. Benchdog does no login flow (ADR 0103): the host
 * verifies the GitHub login, and this module only maps that login to a role.
 *
 * The GitHub calls for one lookup of one login (the token function is called once before them):
 *
 * 1. `GET /orgs/{org}/memberships/{login}`. A 404 or a pending membership stops the lookup: no
 *    role. An active owner gets `ownerRole` when it is set.
 * 2. `GET /orgs/{org}/teams/{slug}/memberships/{login}` for each team of the map, from the
 *    highest role down. The first active membership gives the role, and the lookup stops.
 *
 * So a lookup makes 1 to 1 + (number of teams) calls, and each login has at most one lookup in
 * each cache period. We do not list the team members: that costs a page for each team even for
 * one user, it does not show pending invitations in the same way, and the cost of a lookup then
 * grows with the size of the org, not with the number of active users.
 */

/** The longest cache period: 5 minutes. A removed person loses the role in this time or less. */
const GITHUB_ORG_MAX_CACHE_MS = 5 * 60_000

/** Options for {@link githubOrgRoles}. */
export interface GitHubOrgRolesOptions<Role extends string> {
  /** The GitHub organization, for example `Ember-Workbench`. */
  org: string
  /** The start of the team slugs of this app, for example `benchdog-`. */
  teamPrefix: string
  /** The roles, from the lowest to the highest. A person with two teams gets the higher role. */
  roles: readonly Role[]
  /**
   * Team slug without the prefix → role. Default: the plural of each role (`admins` → `admin`,
   * `deputies` → `deputy`).
   */
  teams?: Readonly<Record<string, Role>>
  /** The role of an org owner. When it is not set, an owner needs a team like any other person. */
  ownerRole?: Role
  /**
   * Gives a token for one lookup: an installation token of a GitHub App with the organization
   * permission "Members: read", or a user token with `read:org`. It is called again for each
   * lookup, because these tokens expire.
   */
  token: () => Promise<string>
  /** Default: the global `fetch`. */
  fetch?: typeof globalThis.fetch
  /** Default: `https://api.github.com`. For GitHub Enterprise Server: `https://HOST/api/v3`. */
  apiUrl?: string
  /** How long a result stays in the cache. Default and maximum: 5 minutes. 0 turns it off. */
  cacheMs?: number
  /** The clock, for tests. Default: `Date.now`. */
  now?: () => number
}

/** The roles of the logins of one organization. */
export interface GitHubOrgRoles<Role extends string> {
  /**
   * The role of a GitHub login that the host already verified, or `undefined` for no access.
   * Throws a {@link GitHubOrgError} when GitHub does not answer: the host must then refuse access.
   */
  roleFor(login: string): Promise<Role | undefined>
  /** Removes one login (any case) from the cache, or all logins. */
  invalidate(login?: string): void
}

/** GitHub did not answer, or answered with an error that is not a 404. */
export class GitHubOrgError extends Error {
  /** The HTTP status, or undefined for a network error or a token error. */
  readonly status: number | undefined

  constructor(message: string, options: { status?: number; cause?: unknown } = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'GitHubOrgError'
    this.status = options.status
  }
}

/** A GitHub login: letters, digits and single hyphens, not at the start or the end. */
const LOGIN = /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i

/** The plural of a role name, for the default team map. */
function plural(role: string): string {
  if (/(?:s|x|z|ch|sh)$/.test(role)) return `${role}es`
  if (/[^aeiou]y$/.test(role)) return `${role.slice(0, -1)}ies`
  return `${role}s`
}

/** Checks the cache period and the number of roles. */
function checkBasics(roleCount: number, cacheMs: number): void {
  if (!Number.isFinite(cacheMs) || cacheMs < 0 || cacheMs > GITHUB_ORG_MAX_CACHE_MS) {
    throw new RangeError(`cacheMs must be 0 to ${GITHUB_ORG_MAX_CACHE_MS}, not ${cacheMs}`)
  }
  if (roleCount === 0) throw new TypeError('roles must have one role or more')
}

/** Checks the options and gives the team list, the highest role first. */
function teamsOf<Role extends string>(
  options: GitHubOrgRolesOptions<Role>,
  cacheMs: number,
): { slug: string; role: Role }[] {
  const { teamPrefix, roles, ownerRole } = options
  checkBasics(roles.length, cacheMs)
  const rank = new Map<string, number>(roles.map((r, i) => [r, i]))
  const known = (role: string, where: string) => {
    if (!rank.has(role)) throw new TypeError(`${where}: "${role}" is not in roles`)
  }
  if (ownerRole !== undefined) known(ownerRole, 'ownerRole')
  const map: Record<string, Role> =
    options.teams ?? Object.fromEntries(roles.map(r => [plural(r), r]))
  for (const [suffix, role] of Object.entries(map)) known(role, `teams.${suffix}`)
  // The highest role first, so the lookup can stop at the first active team.
  return Object.entries(map)
    .map(([suffix, role]) => ({ slug: `${teamPrefix}${suffix}`, role }))
    .sort((a, b) => rank.get(b.role)! - rank.get(a.role)!)
}

/**
 * Maps a verified GitHub login to the highest role of its teams in an organization. It works with
 * any framework: give `roleFor` to the host adapter.
 */
export function githubOrgRoles<const Role extends string>(
  options: GitHubOrgRolesOptions<Role>,
): GitHubOrgRoles<Role> {
  const { org, ownerRole, token } = options
  const cacheMs = options.cacheMs ?? GITHUB_ORG_MAX_CACHE_MS
  const teams = teamsOf(options, cacheMs)

  const apiUrl = (options.apiUrl ?? 'https://api.github.com').replace(/\/+$/, '')
  const now = options.now ?? Date.now
  const cache = new Map<string, { role: Role | undefined; at: number }>()
  const inflight = new Map<string, Promise<Role | undefined>>()

  /** The body of a 2xx answer, or null for a 404. Throws for any other answer. */
  async function get(path: string, auth: string): Promise<Record<string, unknown> | null> {
    const fetch = options.fetch ?? globalThis.fetch
    let response: Response
    try {
      response = await fetch(`${apiUrl}${path}`, {
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${auth}`,
          'x-github-api-version': '2022-11-28',
          'user-agent': '@benchdog-ts/authz',
        },
      })
    } catch (cause) {
      throw new GitHubOrgError(`GitHub GET ${path} failed: ${String(cause)}`, { cause })
    }
    if (response.status === 404) return null
    if (!response.ok) {
      const status = [response.status, response.statusText].filter(Boolean).join(' ')
      throw new GitHubOrgError(`GitHub GET ${path} failed: ${status}${limits(response.headers)}`, {
        status: response.status,
      })
    }
    return (await response.json()) as Record<string, unknown>
  }

  async function lookup(login: string): Promise<Role | undefined> {
    let auth: string
    try {
      auth = await token()
    } catch (cause) {
      throw new GitHubOrgError(`The GitHub token function failed: ${String(cause)}`, { cause })
    }
    const user = encodeURIComponent(login)
    const orgPath = `/orgs/${encodeURIComponent(org)}`
    const membership = await get(`${orgPath}/memberships/${user}`, auth)
    if (membership?.state !== 'active') return undefined
    if (ownerRole !== undefined && membership.role === 'admin') return ownerRole
    for (const team of teams) {
      const got = await get(
        `${orgPath}/teams/${encodeURIComponent(team.slug)}/memberships/${user}`,
        auth,
      )
      if (got?.state === 'active') return team.role
    }
    return undefined
  }

  function keep(key: string, role: Role | undefined, at: number) {
    if (cacheMs <= 0) return
    if (cache.size >= 1000) prune(now())
    cache.set(key, { role, at })
  }

  function prune(at: number) {
    for (const [key, entry] of cache) if (at - entry.at >= cacheMs) cache.delete(key)
  }

  return {
    roleFor(login) {
      if (!LOGIN.test(login)) return Promise.resolve(undefined)
      const key = login.toLowerCase()
      const hit = cache.get(key)
      if (hit && now() - hit.at < cacheMs) return Promise.resolve(hit.role)
      const running = inflight.get(key)
      if (running) return running
      const at = now()
      const promise = lookup(key).then(
        role => {
          // Keep the result only when no invalidate came during the lookup.
          if (inflight.get(key) === promise) {
            inflight.delete(key)
            keep(key, role, at)
          }
          return role
        },
        (error: unknown) => {
          if (inflight.get(key) === promise) inflight.delete(key)
          cache.delete(key)
          throw error
        },
      )
      inflight.set(key, promise)
      return promise
    },
    invalidate(login) {
      if (login === undefined) {
        cache.clear()
        inflight.clear()
      } else {
        cache.delete(login.toLowerCase())
        inflight.delete(login.toLowerCase())
      }
    },
  }
}

/** The rate limit headers of a GitHub answer, as text for an error. */
function limits(headers: Headers): string {
  const parts: string[] = []
  const remaining = headers.get('x-ratelimit-remaining')
  const limit = headers.get('x-ratelimit-limit')
  const reset = Number(headers.get('x-ratelimit-reset'))
  const retry = headers.get('retry-after')
  if (remaining !== null) {
    parts.push(`${remaining}${limit === null ? '' : ` of ${limit}`} remaining`)
  }
  if (reset > 0) parts.push(`resets at ${new Date(reset * 1000).toISOString()}`)
  if (retry !== null) parts.push(`retry after ${retry} s`)
  return parts.length === 0 ? '' : ` (rate limit: ${parts.join(', ')})`
}
