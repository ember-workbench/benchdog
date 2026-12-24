import { Readable } from 'node:stream'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'

import { createAdminApi } from '@benchdog-ts/admin-api'
import type { AdminApiOptions } from '@benchdog-ts/admin-api'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'

const headersOf = (request: FastifyRequest): Headers => {
  const headers = new Headers()
  for (const [name, value] of Object.entries(request.headers)) {
    if (value === undefined) continue
    for (const v of Array.isArray(value) ? value : [value]) headers.append(name, v)
  }
  return headers
}

const toRequest = (request: FastifyRequest): Request => {
  const headers = headersOf(request)
  const body =
    typeof request.body === 'string' && request.body.length > 0 ? request.body : undefined
  return new Request(`${request.protocol}://${request.host}${request.url}`, {
    method: request.method,
    headers,
    ...(body === undefined ? {} : { body }),
  })
}

/**
 * A Fastify plugin for the Benchdog admin API:
 *
 * ```ts
 * await app.register(benchdog, { store, environments, authenticate, roleFor, prefix: '/benchdog/api' })
 * ```
 */
export async function benchdog(
  app: FastifyInstance,
  options: Omit<AdminApiOptions, 'basePath'>,
): Promise<void> {
  const handler = createAdminApi({ ...options, basePath: app.prefix })
  // Inside this plugin only: keep the JSON body as text, and let the API read it.
  app.removeAllContentTypeParsers()
  app.addContentTypeParser('*', { parseAs: 'string' }, (_req, body, done) => done(null, body))

  app.all('/*', async (request: FastifyRequest, reply: FastifyReply) => {
    const response = await handler(toRequest(request))
    reply.code(response.status)
    response.headers.forEach((value, name) => void reply.header(name, value))
    if (!response.body) return reply.send()
    return reply.send(Readable.fromWeb(response.body as NodeReadableStream))
  })
}

// Without the fastify-plugin wrapper, the parsers above stay inside this plugin's scope.
export type { AdminApiOptions, EnvironmentConfig, Role, User } from '@benchdog-ts/admin-api'
