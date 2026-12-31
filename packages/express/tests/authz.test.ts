import type { AddressInfo } from 'node:net'

import { authzHostContract, authzHostFixture } from '@benchdog-ts/authz-tests/host'
import express from 'express'

import { authz, can, principalOf, requirePrincipal, scope } from '../src/authz.js'

authzHostContract('Express', async () => {
  const f = authzHostFixture()
  const app = express()
  app.use(
    authz({
      authz: f.authz,
      principal: req => f.principal(req.get('authorization')),
      context: req => f.context(req.get('x-freeze')),
    }),
  )
  app.get('/me', requirePrincipal(), (req, res) => {
    res.json({ id: principalOf(req)!.id })
  })
  app.get('/invoices', requirePrincipal(), async (req, res) => {
    res.json({ ids: f.list(await scope(req, 'read', 'invoice')) })
  })
  const invoice = (req: express.Request) => f.invoice(String(req.params.id))
  const show: express.RequestHandler = (req, res) => {
    res.json({ id: req.params.id, by: principalOf(req)!.id })
  }
  app.get('/invoices/:id', can('read', invoice), show)
  app.post('/invoices/:id/approve', can('approve', invoice), show)
  return new Promise(resolve => {
    const server = app.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        close: () => new Promise<void>(done => server.close(() => done())),
      })
    })
  })
})
