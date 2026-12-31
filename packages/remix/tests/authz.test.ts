import { authzHostContract, authzHostFixture } from '@benchdog-ts/authz-tests/host'
import { listenNode } from '@benchdog-ts/api-tests/fixture'
import { toNodeHandler } from '@benchdog-ts/express'

import { remixAuthz } from '../src/authz.js'

type Args = { request: Request; params: { id?: string } }

authzHostContract('Remix loaders and actions', async () => {
  const f = authzHostFixture()
  const { requirePrincipal, requireCan, scope } = remixAuthz({
    authz: f.authz,
    principal: request => f.principal(request.headers.get('authorization')),
    context: request => f.context(request.headers.get('x-freeze')),
  })
  // The loaders and actions of app/routes/me.ts, invoices._index.ts, invoices.$id.ts and
  // invoices.$id.approve.ts.
  const me = async ({ request }: Args) =>
    Response.json({ id: (await requirePrincipal(request)).id })
  const list = async ({ request }: Args) => {
    const principal = await requirePrincipal(request)
    return Response.json({ ids: f.list(await scope(request, principal, 'read', 'invoice')) })
  }
  const show = async ({ request, params }: Args) => {
    const principal = await requireCan(request, 'read', f.invoice(params.id!))
    return Response.json({ id: params.id, by: principal.id })
  }
  const approve = async ({ request, params }: Args) => {
    const principal = await requireCan(request, 'approve', f.invoice(params.id!))
    return Response.json({ id: params.id, by: principal.id })
  }
  // The framework sends a thrown Response.
  const run = (route: (args: Args) => Promise<Response>, args: Args) =>
    route(args).catch((thrown: unknown) => {
      if (thrown instanceof Response) return thrown
      throw thrown
    })
  return listenNode(
    toNodeHandler(request => {
      const path = new URL(request.url).pathname
      const id = /^\/invoices\/([^/]+)/.exec(path)?.[1]
      const args = { request, params: id ? { id } : {} }
      if (path === '/me') return run(me, args)
      if (path === '/invoices') return run(list, args)
      if (path.endsWith('/approve') && request.method === 'POST') return run(approve, args)
      return run(show, args)
    }),
    '',
  )
})
