import { authzHostContract, authzHostFixture } from '@benchdog-ts/authz-tests/host'
import Fastify from 'fastify'
import type { FastifyRequest } from 'fastify'

import { authz, can, principalOf, requirePrincipal, scope } from '../src/authz.js'

authzHostContract('Fastify', async () => {
  const f = authzHostFixture()
  const app = Fastify()
  authz(app, {
    authz: f.authz,
    principal: request => f.principal(request.headers.authorization),
    context: request => f.context(request.headers['x-freeze'] as string | undefined),
  })
  app.get('/me', { preHandler: requirePrincipal() }, async request => ({
    id: principalOf(request)!.id,
  }))
  app.get('/invoices', { preHandler: requirePrincipal() }, async request => ({
    ids: f.list(await scope(request, 'read', 'invoice')),
  }))
  const invoice = (request: FastifyRequest) => f.invoice((request.params as { id: string }).id)
  const show = async (request: FastifyRequest) => ({
    id: (request.params as { id: string }).id,
    by: principalOf(request)!.id,
  })
  app.get('/invoices/:id', { preHandler: can('read', invoice) }, show)
  app.post('/invoices/:id/approve', { preHandler: can('approve', invoice) }, show)
  const address = await app.listen({ port: 0, host: '127.0.0.1' })
  return { baseUrl: address, close: () => app.close() }
})
