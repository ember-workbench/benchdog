import { module, test } from 'qunit'
import { setupRenderingTest } from 'ember-qunit'
import { render, settled } from '@ember/test-helpers'
import { ember } from '@harnessed-ts/ember'
import { ComponentHarness, Harness, testId } from '@harnessed-ts/core'
import type { EnvConfig, Selector } from '@harnessed-ts/core'
import { createAdminApi } from '@benchdog-ts/admin-api'
import { authzAdmin } from '@benchdog-ts/admin-api/authz'
import { MemoryGrantStore } from '@benchdog-ts/authz'
import { ElementsClient } from '@benchdog-ts/authz-elements'
import { MemberList } from '@benchdog-ts/ember/authz/member-list'
import { MemberListHarness } from '@benchdog-ts/ember/authz/harnesses'
import { MemoryStore } from '@benchdog-ts/core'

/** What the admin API keeps, as a harness. No method uses the DOM. */
class ElementsClientHarness extends ComponentHarness {
  static of(client: ElementsClient): ElementsClientHarness {
    const harness = new ElementsClientHarness({ driver: 'none' })
    harness.client = client
    return harness
  }

  client!: ElementsClient

  async rolesOf(tenant: string, id: string): Promise<string[]> {
    return (await this.client.members(tenant)).find(m => m.id === id)?.roles ?? []
  }
}
Harness({ host: testId('elements-client') as Selector })(
  ElementsClientHarness as abstract new (env: EnvConfig, parentScope?: readonly Selector[]) => unknown,
  undefined as never,
)

async function client() {
  const store = new MemoryGrantStore()
  await store.grant({ subject: 'u1', role: 'viewer', tenant: 'acme' })
  const handle = createAdminApi({
    store: new MemoryStore(),
    environments: [{ name: 'production' }],
    authenticate: () => ({ id: 'alice' }),
    roleFor: () => 'admin',
    basePath: '/api',
    authz: authzAdmin({
      store,
      policy: { roles: { viewer: { permissions: ['invoice.read'] }, accountant: { permissions: ['invoice.*'] } }, rules: [] },
      listUsers: () => [{ id: 'u1', name: 'Ana' }],
    }),
  })
  return new ElementsClient({ base: 'http://host.test/api', fetch: (url, init) => handle(new Request(url, init)) })
}

module('Integration | MemberList (Authz)', function (hooks) {
  setupRenderingTest(hooks)

  test('lists the members of a tenant, and changes a role', async function () {
    const c = await client()
    await render(<template><MemberList @client={{c}} @tenant="acme" @reason="Admin area" /></template>)
    const list = new MemberListHarness(ember())
    await list.names().should.eql(['Ana (u1)'])
    await list.roleOf('u1').should.equal('viewer')
    await list.setRole('u1', 'accountant')
    await settled()
    await ElementsClientHarness.of(c).rolesOf('acme', 'u1').should.eql(['accountant'])
    await list.roleOf('u1').should.equal('accountant')
  })
})
