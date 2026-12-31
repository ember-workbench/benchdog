import type { AddressInfo } from 'node:net'

import { authzHostContract, authzHostFixture } from '@benchdog-ts/authz-tests/host'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import type { Context } from 'hono'

import { authz, can, principalOf, requirePrincipal, scope } from '../src/authz.js'

authzHostContract('Hono', async () => {
  const f = authzHostFixture()
  const app = new Hono()
  app.use(
    authz({
      authz: f.authz,
      principal: c => f.principal(c.req.header('authorization')),
      context: c => f.context(c.req.header('x-freeze')),
    }),
  )
  app.get('/me', requirePrincipal(), c => c.json({ id: principalOf(c)!.id }))
  app.get('/invoices', requirePrincipal(), async c =>
    c.json({ ids: f.list(await scope(c, 'read', 'invoice')) }),
  )
  const invoice = (c: Context) => f.invoice(c.req.param('id')!)
  const show = (c: Context) => c.json({ id: c.req.param('id'), by: principalOf(c)!.id })
  app.get('/invoices/:id', can('read', invoice), show)
  app.post('/invoices/:id/approve', can('approve', invoice), show)
  return new Promise(resolve => {
    const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, info => {
      resolve({
        baseUrl: `http://127.0.0.1:${(info as AddressInfo).port}`,
        close: () => new Promise<void>(done => server.close(() => done())),
      })
    })
  })
})
