import { authzHostContract, authzHostFixture } from '@benchdog-ts/authz-tests/host'
import { listenNode } from '@benchdog-ts/api-tests/fixture'
import { toNodeHandler } from '@benchdog-ts/express'
import { describe, expect, it } from 'vitest'

import { AuthzError, nextAuthz } from '../src/authz.js'

type Ctx = { params: Promise<{ id: string }> }

const routes = () => {
  const f = authzHostFixture()
  const { can, authenticated, scope, requireCan } = nextAuthz({
    authz: f.authz,
    principal: request => f.principal(request.headers.get('authorization')),
    context: request => f.context(request.headers.get('x-freeze')),
  })
  const invoice = async (_: Request, { params }: Ctx) => f.invoice((await params).id)
  const show = can<Ctx>('read', invoice, async (_, { params, principal }) =>
    Response.json({ id: (await params).id, by: principal.id }),
  )
  const approve = can<Ctx>('approve', invoice, async (_, { params, principal }) =>
    Response.json({ id: (await params).id, by: principal.id }),
  )
  const me = authenticated<object>((_, { principal }) => Response.json({ id: principal.id }))
  const list = authenticated<object>(async (request, { principal }) =>
    Response.json({ ids: f.list(await scope(principal, 'read', 'invoice', request)) }),
  )
  return { f, show, approve, me, list, requireCan }
}

// app/me/route.ts, app/invoices/route.ts, app/invoices/[id]/route.ts and
// app/invoices/[id]/approve/route.ts export these handlers. A small router stands in for Next.
authzHostContract('Next.js route handlers', async () => {
  const { show, approve, me, list } = routes()
  return listenNode(
    toNodeHandler(request => {
      const path = new URL(request.url).pathname
      const id = /^\/invoices\/([^/]+)/.exec(path)?.[1]
      const params = Promise.resolve({ id: id ?? '' })
      if (path === '/me') return Promise.resolve(me(request, {}))
      if (path === '/invoices') return Promise.resolve(list(request, {}))
      if (path.endsWith('/approve') && request.method === 'POST')
        return Promise.resolve(approve(request, { params }))
      return Promise.resolve(show(request, { params }))
    }),
    '',
  )
})

describe('requireCan (server actions)', () => {
  it('throws AuthzError with the status and the body', async () => {
    const { f, requireCan } = routes()
    await expect(requireCan(null, 'read', f.invoice('i1'))).rejects.toMatchObject({ status: 401 })
    const error = await requireCan(f.principal('Bearer olga'), 'read', f.invoice('i3')).catch(
      e => e as AuthzError,
    )
    expect(error).toBeInstanceOf(AuthzError)
    expect(error).toMatchObject({ status: 403, body: { error: 'forbidden', reason: 'NO_MATCH' } })
    expect(await requireCan(f.principal('Bearer val'), 'read', f.invoice('i1'))).toMatchObject({
      id: 'val',
    })
  })
})
