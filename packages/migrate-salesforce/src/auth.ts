import { createPrivateKey, sign } from 'node:crypto'
import type { KeyObject } from 'node:crypto'

import { OptionError, SalesforceError } from './errors.js'

/** The login host of the sandboxes. It is the default: sandboxes come first. */
export const SANDBOX_LOGIN_URL = 'https://test.salesforce.com'
/** The login host of production. The caller must give it as an option. */
export const PRODUCTION_LOGIN_URL = 'https://login.salesforce.com'
/** The default life of an assertion. It is an option of this package, not a fact of the org. */
export const DEFAULT_ASSERTION_LIFETIME_SECONDS = 120

/** The access token and the host of the org that it is for. */
export interface Session {
  accessToken: string
  instanceUrl: string
}

/** A source of sessions. `refresh` gets a new session after the org refused the token. */
export interface Auth {
  session(): Promise<Session>
  refresh(): Promise<Session>
}

/** A function that gives a ready session, for example from a secret store. */
export type SessionProvider = () => Promise<Session> | Session

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>

export interface JwtBearerOptions {
  /** The consumer key of the External Client App. It is the `iss` claim. */
  clientId: string
  /** The Salesforce user name. It is the `sub` claim. */
  username: string
  /** The RSA private key: PEM text, or a KeyObject. The org has its certificate. */
  privateKey: string | Buffer | KeyObject
  /** The login host. The default is the sandbox host. Production needs this option. */
  loginUrl?: string
  /** The `aud` claim. The default is the login host. */
  audience?: string
  /** The life of the assertion, in seconds. */
  assertionLifetimeSeconds?: number
  fetch?: FetchLike
  now?: () => Date
}

const base64url = (value: string | Buffer): string => Buffer.from(value).toString('base64url')

function cleanUrl(url: string, what: string): string {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new OptionError(`The ${what} ${JSON.stringify(url)} is not a URL.`)
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new OptionError(`The ${what} ${JSON.stringify(url)} is not an HTTP URL.`)
  }
  return url.replace(/\/+$/, '')
}

/** Builds and signs the assertion of the JWT bearer flow with RS256. */
export function jwtAssertion(options: JwtBearerOptions): string {
  const loginUrl = cleanUrl(options.loginUrl ?? SANDBOX_LOGIN_URL, 'login URL')
  const lifetime = options.assertionLifetimeSeconds ?? DEFAULT_ASSERTION_LIFETIME_SECONDS
  const now = Math.floor((options.now?.() ?? new Date()).getTime() / 1000)
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const claims = base64url(
    JSON.stringify({
      iss: options.clientId,
      sub: options.username,
      aud: options.audience ?? loginUrl,
      exp: now + lifetime,
    }),
  )
  const key =
    typeof options.privateKey === 'string' || Buffer.isBuffer(options.privateKey)
      ? createPrivateKey(options.privateKey)
      : options.privateKey
  const signature = sign('RSA-SHA256', Buffer.from(`${header}.${claims}`), key)
  return `${header}.${claims}.${base64url(signature)}`
}

function checkSession(value: unknown, context: string): Session {
  const session = value as Partial<Session> | null
  if (
    session === null ||
    typeof session !== 'object' ||
    typeof session.accessToken !== 'string' ||
    session.accessToken === '' ||
    typeof session.instanceUrl !== 'string'
  ) {
    throw new OptionError(`${context} did not give an access token and an instance URL.`)
  }
  return {
    accessToken: session.accessToken,
    instanceUrl: cleanUrl(session.instanceUrl, 'instance URL'),
  }
}

/** Keeps one session. Calls at the same time share one request. */
function cached(load: () => Promise<Session>): Auth {
  let current: Promise<Session> | null = null
  const fresh = (): Promise<Session> => {
    const next = load()
    current = next
    next.catch(() => {
      if (current === next) current = null
    })
    return next
  }
  return { session: () => current ?? fresh(), refresh: fresh }
}

/**
 * The JWT bearer flow. It posts a signed assertion to the token endpoint and keeps the access
 * token and the instance URL. This flow gives no refresh token: `refresh` signs a new assertion.
 */
export function jwtBearerAuth(options: JwtBearerOptions): Auth {
  if (!options.clientId || !options.username || !options.privateKey) {
    throw new OptionError('jwtBearerAuth needs clientId, username and privateKey.')
  }
  const loginUrl = cleanUrl(options.loginUrl ?? SANDBOX_LOGIN_URL, 'login URL')
  const send = options.fetch ?? fetch
  return cached(async () => {
    const body = new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwtAssertion(options),
    })
    const response = await send(`${loginUrl}/services/oauth2/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: body.toString(),
    })
    const text = await response.text()
    if (!response.ok) throw new SalesforceError(response.status, text, 'The token request failed')
    let parsed: { access_token?: unknown; instance_url?: unknown }
    try {
      parsed = JSON.parse(text) as typeof parsed
    } catch {
      throw new SalesforceError(response.status, text, 'The token answer is not JSON')
    }
    return checkSession(
      { accessToken: parsed.access_token, instanceUrl: parsed.instance_url },
      'The token endpoint',
    )
  })
}

/** An `Auth` from a function that gives a ready session. `refresh` calls the function again. */
export function sessionAuth(provider: SessionProvider): Auth {
  return cached(async () => checkSession(await provider(), 'The session provider'))
}
