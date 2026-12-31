// Harnesses for the Access pages (A8). They read the same in QUnit, Playwright and Jig. The
// classes use getters, not standard decorators, because the app compiles legacy decorators.
import { ComponentHarness, Harness, role, testId } from '@harnessed-ts/core'
import type { Query } from '@harnessed-ts/core'

/** Applies `@Harness({ host })` with no decorator syntax. */
function host<T extends abstract new (...args: never[]) => ComponentHarness>(
  Class: T,
  id: string,
): T {
  return Harness({ host: testId(id) })(Class, {
    kind: 'class',
    name: Class.name,
    addInitializer: () => {},
    metadata: {},
  })
}

abstract class AccessPage extends ComponentHarness {
  get error(): Query {
    return this.elementBy(testId('access-error'))
  }
  get reason(): Query {
    return this.elementBy(testId('access-reason'))
  }
}

export const RolesPage = host(
  class RolesPage extends AccessPage {
    get names(): Query {
      return this.elementBy(testId('role-name'))
    }
    /** The text of the row of a role. The rows are in the order of `names`. */
    async rowText(name: string): Promise<string> {
      const index = (await this.names.texts()).indexOf(name)
      return this.elementBy(testId('role')).nth(index).text()
    }
    /** Opens the form for a new role in the inspector, and saves it. */
    async add(name: string, permissions: string, reason: string) {
      await this.elementBy(testId('role-new')).click()
      await this.elementBy(testId('role-name-field')).fill(name)
      await this.elementBy(testId('role-permissions-field')).fill(permissions)
      await this.reason.fill(reason)
      await this.elementBy(testId('role-save')).click()
    }
    /** Selects the role, so the inspector shows it. */
    async select(name: string) {
      await this.elementBy(role('link', { name })).click()
    }
    /** Selects the role, and deletes it in the inspector. */
    async remove(name: string, reason: string) {
      await this.select(name)
      await this.reason.fill(reason)
      await this.elementBy(role('button', { name: `Delete ${name}` })).click()
    }
  },
  'access-roles',
)

export const GrantsPage = host(
  class GrantsPage extends AccessPage {
    get rows(): Query {
      return this.elementBy(testId('grant-row'))
    }
    async add(
      grant: { subject: string; role: string; tenant?: string; deny?: boolean },
      reason: string,
    ) {
      await this.elementBy(testId('grant-subject')).fill(grant.subject)
      await this.elementBy(testId('grant-role')).fill(grant.role)
      if (grant.tenant) await this.elementBy(testId('grant-tenant')).fill(grant.tenant)
      if (grant.deny) await this.elementBy(testId('grant-deny')).check()
      await this.reason.fill(reason)
      await this.elementBy(testId('grant-save')).click()
    }
    async revoke(index: number, reason: string) {
      await this.reason.fill(reason)
      await this.elementBy(testId('grant-revoke')).nth(index).click()
    }
  },
  'access-grants',
)

export const UsersPage = host(
  class UsersPage extends AccessPage {
    get users(): Query {
      return this.elementBy(testId('user-row'))
    }
    async show(id: string, tenant = '') {
      await this.elementBy(testId('user-tenant')).fill(tenant)
      await this.elementBy(role('link', { name: id })).click()
    }
    /** Fills the form of the Explain tab, and sends it. */
    async explain(action: string, kind: string) {
      await this.elementBy(testId('user-explain-action')).fill(action)
      await this.elementBy(testId('user-explain-kind')).fill(kind)
      await this.elementBy(role('button', { name: 'Explain' })).click()
    }
    get explainResult(): Query {
      return this.elementBy(testId('user-explain-result'))
    }
    get effectiveRoles(): Query {
      return this.elementBy(testId('effective-role'))
    }
    get effectivePermissions(): Query {
      return this.elementBy(testId('effective-permission'))
    }
  },
  'access-users',
)

export const ExplainPage = host(
  class ExplainPage extends AccessPage {
    async explain(input: {
      subject: string
      action: string
      kind: string
      id?: string
      tenant?: string
      context?: string
    }) {
      await this.elementBy(testId('explain-subject')).fill(input.subject)
      await this.elementBy(testId('explain-action')).fill(input.action)
      await this.elementBy(testId('explain-kind')).fill(input.kind)
      if (input.id) await this.elementBy(testId('explain-id')).fill(input.id)
      if (input.tenant) await this.elementBy(testId('explain-tenant')).fill(input.tenant)
      if (input.context) await this.elementBy(testId('explain-context')).fill(input.context)
      await this.elementBy(testId('explain-run')).click()
    }
    get result(): Query {
      return this.elementBy(testId('explain-result'))
    }
    get steps(): Query {
      return this.elementBy(testId('explain-step'))
    }
  },
  'access-explain',
)
