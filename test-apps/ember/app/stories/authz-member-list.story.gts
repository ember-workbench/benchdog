// Jig story: the Authz member list on an in-memory admin API. `play` uses the same harness as
// the QUnit test.
import { ember } from '@harnessed-ts/ember'
import type { StoryDefinition } from '@jig-ts/core'
import { createAdminApi } from '@benchdog-ts/admin-api'
import { authzAdmin } from '@benchdog-ts/admin-api/authz'
import { MemoryGrantStore } from '@benchdog-ts/authz'
import { ElementsClient } from '@benchdog-ts/authz-elements'
import { MemoryStore } from '@benchdog-ts/core'
import { MemberList } from '@benchdog-ts/ember/authz/member-list'
import { MemberListHarness } from '@benchdog-ts/ember/authz/harnesses'

/** `setup` makes the client before the first render. */
const state: { client?: ElementsClient } = {}

async function makeClient(): Promise<ElementsClient> {
  const store = new MemoryGrantStore()
  await store.grant({ subject: 'u1', role: 'viewer', tenant: 'acme' })
  await store.grant({ subject: 'u2', role: 'accountant', tenant: 'acme' })
  const handle = createAdminApi({
    store: new MemoryStore(),
    environments: [{ name: 'production' }],
    authenticate: () => ({ id: 'alice' }),
    roleFor: () => 'admin',
    basePath: '/api',
    authz: authzAdmin({
      store,
      policy: {
        roles: {
          viewer: { permissions: ['invoice.read'] },
          accountant: { permissions: ['invoice.*'] },
        },
        rules: [],
      },
      listUsers: () => [
        { id: 'u1', name: 'Ana' },
        { id: 'u2', name: 'Bo' },
      ],
    }),
  })
  return new ElementsClient({
    base: 'http://host.test/api',
    fetch: (url, init) => handle(new Request(url, init)),
  })
}

const fail = (message: string) => {
  throw new Error(message)
}

export const story: StoryDefinition = {
  name: 'Authz/MemberList',
  async setup() {
    state.client = await makeClient()
  },
  async play() {
    const list = new MemberListHarness(ember())
    const names = await list.members.texts()
    if (names.length !== 2) fail(`two members, not ${names.length}`)
    await list.setRole('u1', 'accountant')
    if ((await list.roleOf('u1')) !== 'accountant') fail('the role of u1 did not change')
  },
}

export const template = <template>
  {{#if state.client}}<MemberList @client={{state.client}} @tenant="acme" @reason="Story" />{{/if}}
</template>
