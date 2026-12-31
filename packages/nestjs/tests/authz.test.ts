import 'reflect-metadata'
import type { AddressInfo } from 'node:net'

import { authzHostContract, authzHostFixture } from '@benchdog-ts/authz-tests/host'
import { Controller, Get, HttpCode, Module, Param, Post, Req } from '@nestjs/common'
import { NestFactory, Reflector } from '@nestjs/core'
import type { NestExpressApplication } from '@nestjs/platform-express'

import { Authenticated, AuthzGuard, Can, principalOf } from '../src/authz.js'
import type { NestRequest } from '../src/authz.js'

// The decorators are called as functions, so this test needs no legacy decorators.
const decorate = (target: object, key: string, ...decorators: MethodDecorator[]) => {
  const descriptor = Object.getOwnPropertyDescriptor(target, key)!
  for (const d of decorators) d(target, key, descriptor)
}

authzHostContract('NestJS', async () => {
  const f = authzHostFixture()
  // The controller reads the guard, which is made after the app.
  const ref: { guard?: AuthzGuard } = {}
  const invoice = (req: NestRequest) => f.invoice(req.params!.id!)

  class InvoicesController {
    me(req: object) {
      return { id: principalOf(req)!.id }
    }
    async list(req: NestRequest) {
      return { ids: f.list(await ref.guard!.scope(req, 'read', 'invoice')) }
    }
    show(id: string, req: object) {
      return { id, by: principalOf(req)!.id }
    }
    approve(id: string, req: object) {
      return { id, by: principalOf(req)!.id }
    }
  }
  const proto = InvoicesController.prototype
  Controller()(InvoicesController)
  decorate(proto, 'me', Get('me'), Authenticated())
  Req()(proto, 'me', 0)
  decorate(proto, 'list', Get('invoices'), Authenticated())
  Req()(proto, 'list', 0)
  decorate(proto, 'show', Get('invoices/:id'), Can('read', invoice))
  Param('id')(proto, 'show', 0)
  Req()(proto, 'show', 1)
  decorate(proto, 'approve', Post('invoices/:id/approve'), HttpCode(200), Can('approve', invoice))
  Param('id')(proto, 'approve', 0)
  Req()(proto, 'approve', 1)

  class AppModule {}
  Module({ controllers: [InvoicesController] })(AppModule)

  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: false })
  const guard = new AuthzGuard(app.get(Reflector), {
    authz: f.authz,
    principal: req => f.principal(req.headers.authorization as string | undefined),
    context: req => f.context(req.headers['x-freeze'] as string | undefined),
  })
  ref.guard = guard
  app.useGlobalGuards(guard)
  await app.listen(0, '127.0.0.1')
  const { port } = app.getHttpServer().address() as AddressInfo
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: async () => {
      app.getHttpServer().closeAllConnections()
      await app.close()
    },
  }
})
