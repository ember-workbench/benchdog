import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'

import { createAdminApi } from '@benchdog-ts/admin-api'
import type { AdminApiOptions } from '@benchdog-ts/admin-api'

type FetchHandler = (request: Request) => Promise<Response>

interface NodeRequest extends IncomingMessage {
  /** Set by Express: the path where the router is mounted. */
  baseUrl?: string
  /** Set by express.json() and other body parsers. */
  body?: unknown
}

const headersOf = (req: NodeRequest): Headers => {
  const headers = new Headers()
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue
    for (const v of Array.isArray(value) ? value : [value]) headers.append(name, v)
  }
  return headers
}

/** The text or the bytes of a body that a parser read, or the JSON of its value. */
const parsedBody = (body: unknown): string | Uint8Array<ArrayBuffer> =>
  typeof body === 'string' || body instanceof Uint8Array
    ? (body as string | Uint8Array<ArrayBuffer>)
    : JSON.stringify(body)

const originOf = (req: NodeRequest): string => {
  const host = req.headers.host ?? 'localhost'
  const proto = (req.headers['x-forwarded-proto'] as string | undefined)?.split(',')[0] ?? 'http'
  return `${proto}://${host}`
}

const toRequest = (req: NodeRequest): Request => {
  const headers = headersOf(req)
  const method = req.method ?? 'GET'
  const init: RequestInit & { duplex?: 'half' } = { method, headers }
  if (method !== 'GET' && method !== 'HEAD') {
    if (req.body !== undefined && req.readableEnded) {
      // A body parser read the stream first.
      init.body = parsedBody(req.body)
      headers.delete('content-length')
    } else {
      init.body = Readable.toWeb(req) as ReadableStream
      init.duplex = 'half'
    }
  }
  // Inside a mounted router, req.url is the path below the mount point.
  return new Request(new URL(req.url ?? '/', originOf(req)), init)
}

/** Runs the handler. A request that is no correct `Request` rejects: it does not throw. */
const respond = async (handler: FetchHandler, req: NodeRequest): Promise<Response> =>
  handler(toRequest(req))

const send = async (response: Response, res: ServerResponse): Promise<void> => {
  res.statusCode = response.status
  response.headers.forEach((value, name) => {
    // Each cookie is a header of its own: setHeader() keeps only the last one.
    if (name === 'set-cookie') res.appendHeader(name, value)
    else res.setHeader(name, value)
  })
  if (!response.body) {
    res.end()
    return
  }
  res.flushHeaders()
  const body = Readable.fromWeb(response.body as NodeReadableStream)
  // The status is sent: a body that fails can only close the connection.
  body.on('error', error => {
    console.error(error)
    res.destroy()
  })
  // A client that goes away (for example from the flag stream) stops the body.
  res.on('close', () => body.destroy())
  body.pipe(res)
}

/** Serves a Fetch handler on a plain Node `http` server. */
export function toNodeHandler(handler: FetchHandler) {
  return (req: IncomingMessage, res: ServerResponse): void => {
    respond(handler, req)
      .then(response => send(response, res))
      .catch(error => {
        res.statusCode = 500
        res.end()
        console.error(error)
      })
  }
}

/**
 * Express middleware for the Benchdog admin and client API. Mount it where the dashboard looks
 * for the API:
 *
 * ```ts
 * app.use('/benchdog/api', benchdog({ store, environments, authenticate, roleFor }))
 * ```
 */
export function benchdog(options: Omit<AdminApiOptions, 'basePath'>) {
  const handler = createAdminApi(options)
  return (req: NodeRequest, res: ServerResponse, next: (error?: unknown) => void): void => {
    respond(handler, req)
      .then(response => send(response, res))
      .catch(next)
  }
}

export type { AdminApiOptions, EnvironmentConfig, Role, User } from '@benchdog-ts/admin-api'
