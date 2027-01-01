import Component from '@glimmer/component'
import type { TOC } from '@ember/component/template-only'
import { tracked } from '@glimmer/tracking'
import { service } from '@ember/service'
import { on } from '@ember/modifier'
import { fn, hash } from '@ember/helper'
import { LinkTo } from '@ember/routing'
import type RouterService from '@ember/routing/router-service'
import { waitForPromise } from '@ember/test-waiters'
import { Button } from '@ember-joinery/ember'
import { modifier } from 'ember-modifier'

import AccessToolbar from '../../components/access-toolbar.gts'
import KeyHints from '../../components/key-hints.gts'
import ListInspector from '../../components/list-inspector.gts'
import QueryBar from '../../components/query-bar.gts'
import type AccessUsersController from '../../controllers/access/users.ts'
import type ApiService from '../../services/api.ts'
import type { AuthzDecision, AuthzGrant } from '../../services/api.ts'
import type SessionService from '../../services/session.ts'
import { messageOf, valueOf } from '../../components/access-form.ts'
import { SELECT_KEYS } from '../../trust.ts'
import ErrorAlert from '../../components/error-alert.gts'

interface Effective {
  subject: string
  tenant: string
  roles: string[]
  permissions: string[]
}

type User = { id: string; name?: string }

interface Row {
  user: User
  grants: AuthzGrant[]
  roles: string[]
  tenants: string
}

const TABS = [
  { id: 'effective', label: 'Effective permissions' },
  { id: 'explain', label: 'Explain' },
]

const ids = (rows: Row[]) => rows.map(r => r.user.id)
const eq = (a: unknown, b: unknown) => a === b
const scope = (g: AuthzGrant) => (g.resource ? `${g.resource.kind}:${g.resource.id}` : g.tenant ? `tenant ${g.tenant}` : 'global')
const where = (g: AuthzGrant) => (g.resource ? `${g.resource.kind}:${g.resource.id}` : (g.tenant ?? 'global'))
const unique = (items: string[]) => [...new Set(items)]

const UserRow: TOC<{ Args: { row: Row; selected: boolean } }> = <template>
  <tr data-test-access-user={{@row.user.id}} data-selected={{if @selected "true"}}>
    <th scope="row" data-at="title">
      <LinkTo @route="access.users" @query={{hash sel=@row.user.id}} data-test-user-row>{{if @row.user.name @row.user.name @row.user.id}}</LinkTo>
      {{#if @row.user.name}}<div class="bd-mono bd-muted bd-trust-small">{{@row.user.id}}</div>{{/if}}
    </th>
    <td data-at="meta">{{#each @row.roles as |r|}}<span class="bd-trust-tag" data-tone="off">{{r}}</span> {{/each}}</td>
    <td class="bd-mono bd-trust-small" data-at="end">{{if @row.tenants @row.tenants "global"}}</td>
  </tr>
</template>

const UserTable: TOC<{ Args: { rows: Row[]; sel: string } }> = <template>
  <table class="bd-trust-table">
    <caption class="bd-sr-only">Users</caption>
    <thead><tr><th scope="col">User</th><th scope="col">Granted roles</th><th scope="col">Tenant</th></tr></thead>
    <tbody>
      {{#each @rows as |row|}}
        <UserRow @row={{row}} @selected={{eq row.user.id @sel}} />
      {{else}}
        <tr><td colspan="3" class="bd-empty">No users. The list comes from the directory, the host, or the grants.</td></tr>
      {{/each}}
    </tbody>
  </table>
</template>

const Filters: TOC<{ Args: { page: AccessUsers; controller: AccessUsersController } }> = <template>
  <div class="bd-access-filters">
    <QueryBar
      @label="Search users"
      @placeholder="IdP user id or name…"
      @query={{@controller.q}}
      @onQuery={{@controller.setQuery}}
      @chips={{@page.noChips}}
      @active=""
      @onChip={{@page.noChip}}
    />
    <label class="bd-access-tenant" for="bd-user-tenant">Tenant</label>
    <input
      id="bd-user-tenant"
      class="bd-query-input bd-access-tenant-input"
      placeholder="All tenants"
      list="bd-user-tenants"
      autocomplete="off"
      data-test-user-tenant
      value={{@page.tenant}}
      {{on "input" @page.setTenant}}
    />
    <datalist id="bd-user-tenants">{{#each @page.tenants as |t|}}<option value={{t}}></option>{{/each}}</datalist>
  </div>
</template>

const ExplainResult: TOC<{ Args: { decision: AuthzDecision | null } }> = <template>
  {{#if @decision}}
    <div class="bd-trust-box bd-trust-soft" data-test-user-explain-result>
      <span class="bd-trust-sechead">{{if @decision.allow "Allowed" "Denied"}}</span>
      <p class="bd-trust-small">{{@decision.reason}}{{#if @decision.policy}} · <span class="bd-mono">{{@decision.policy}}</span>{{/if}}</p>
    </div>
  {{/if}}
</template>

const ExplainForm: TOC<{ Args: { page: AccessUsers; subject: string } }> = <template>
  <form class="bd-access-form" aria-label="Explain a decision" data-test-user-explain {{on "submit" @page.explain}}>
    <p class="bd-muted bd-trust-small">Why does {{@subject}} get this action, or not? The tenant field of the list applies.</p>
    <label>Action <input data-test-user-explain-action placeholder="invoice.approve" value={{@page.action}} {{on "input" @page.setAction}} /></label>
    <label>Resource kind <input data-test-user-explain-kind placeholder="invoice" value={{@page.kind}} {{on "input" @page.setKind}} /></label>
    <Button type="submit">Explain</Button>
    <ExplainResult @decision={{@page.decision}} />
    <LinkTo @route="access.explain" class="bd-trust-small">Open in Explain</LinkTo>
  </form>
</template>

const Grant: TOC<{ Args: { grant: AuthzGrant; page: AccessUsers } }> = <template>
  <div class="bd-access-grant" data-test-user-grant>
    <span class="bd-trust-tag" data-tone={{if (eq @grant.effect "deny") "error" "off"}}>{{@grant.role}}</span>
    <span class="bd-muted bd-trust-small">{{scope @grant}}{{#if (eq @grant.effect "deny")}} · deny{{/if}}</span>
    {{#if @page.canWrite}}
      <Button @variant="outline" @size="sm" aria-label="Revoke {{@grant.role}} in {{where @grant}}" {{on "click" (fn @page.revoke @grant)}}>Revoke</Button>
    {{/if}}
  </div>
</template>

const Grants: TOC<{ Args: { page: AccessUsers } }> = <template>
  <section class="bd-trust-sec" aria-label="Grants">
    <span class="bd-trust-sechead">Grants</span>
    {{#each @page.selectedGrants as |g|}}
      <Grant @grant={{g}} @page={{@page}} />
    {{else}}
      <p class="bd-muted bd-trust-small">No grants. The roles come from the claims of your identity provider.</p>
    {{/each}}
  </section>
</template>

const EffectiveAccess: TOC<{ Args: { effective: Effective; tenant: string } }> = <template>
  <div data-test-effective>
    <section class="bd-trust-sec" aria-label="Effective roles">
      <span class="bd-trust-sechead">Roles{{#if @tenant}} in {{@tenant}}{{/if}}</span>
      <p>{{#each @effective.roles as |r|}}<span class="bd-trust-tag" data-tone="off" data-test-effective-role>{{r}}</span> {{else}}<span class="bd-muted bd-trust-small">No roles in this tenant.</span>{{/each}}</p>
    </section>
    <section class="bd-trust-sec" aria-label="Permissions">
      <span class="bd-trust-sechead">Permissions · {{@effective.permissions.length}}</span>
      <p class="bd-mono bd-trust-small">{{#each @effective.permissions as |p i|}}{{#if i}}, {{/if}}<span data-test-effective-permission>{{p}}</span>{{/each}}</p>
    </section>
  </div>
</template>

const GrantForm: TOC<{ Args: { page: AccessUsers; roles: string[] } }> = <template>
  <form class="bd-trust-box bd-access-form" aria-label="Grant a role" {{on "submit" @page.grant}}>
    <span class="bd-trust-sechead">Grant a role</span>
    <div class="bd-access-row">
      <label>Role
        <select data-test-user-grant-role {{on "change" @page.setRole}}>
          {{#each @roles as |r|}}<option value={{r}} selected={{eq r @page.grantRole}}>{{r}}</option>{{/each}}
        </select>
      </label>
      <label><span>Tenant<span class="bd-sr-only"> of the grant</span></span> <input placeholder="global" data-test-user-grant-tenant value={{@page.grantTenant}} {{on "input" @page.setGrantTenant}} /></label>
    </div>
    <label>Reason <input data-test-access-reason value={{@page.reason}} {{on "input" @page.setReason}} /></label>
    <Button type="submit">Add the grant</Button>
  </form>
</template>

/** The grants, the effective roles and permissions, and the form for a new grant. */
const Access: TOC<{ Args: { page: AccessUsers; subject: string; roles: string[] } }> = <template>
  <div class="bd-access-effective" {{@page.load @subject @page.effectiveTenant @page.selectedGrants.length}}>
    <Grants @page={{@page}} />
    {{#if @page.effective}}
      <EffectiveAccess @effective={{@page.effective}} @tenant={{@page.effectiveTenant}} />
    {{/if}}
    {{#if @page.canWrite}}
      <GrantForm @page={{@page}} @roles={{@roles}} />
    {{/if}}
  </div>
</template>

/**
 * The users of Access as the A-T5 board shows them: a table with the granted roles and tenants of
 * each user, and the inspector with the effective permissions, the grants, the grant form and
 * Explain. The roles from the claims of the identity provider show in the inspector only.
 */
export default class AccessUsers extends Component<{
  Args: {
    model: { users: User[]; grants: AuthzGrant[]; roles: string[] }
    controller: AccessUsersController
  }
}> {
  @service declare api: ApiService
  @service declare session: SessionService
  @service declare router: RouterService
  @tracked tenant = ''
  @tracked effective: Effective | null = null
  @tracked error = ''
  @tracked role = ''
  @tracked grantTenant = ''
  @tracked reason = ''
  @tracked action = ''
  @tracked kind = ''
  /** The last answer of Explain, for its user only. */
  @tracked explained: { subject: string; decision: AuthzDecision } | null = null
  /** The error of the last Explain, for its user only. */
  @tracked explainError: { subject: string; message: string } | null = null
  /** The number of the last Explain. The answer of an older one does not show. */
  #explains = 0

  get rows(): Row[] {
    const { users, grants } = this.args.model
    const q = this.args.controller.q.trim().toLowerCase()
    return users
      .map(user => {
        const own = grants.filter(g => g.subject === user.id)
        const allowed = own.filter(g => (g.effect ?? 'allow') === 'allow')
        return {
          user,
          grants: own,
          roles: unique(allowed.map(g => g.role)),
          tenants: unique(own.map(where)).join(', '),
        }
      })
      .filter(r => !q || `${r.user.id} ${r.user.name ?? ''}`.toLowerCase().includes(q))
  }

  /** The tenants of the grants: the suggestions of the tenant field. */
  get tenants(): string[] {
    return unique(this.args.model.grants.flatMap(g => (g.tenant ? [g.tenant] : []))).sort()
  }

  get selected(): Row | undefined {
    return this.rows.find(r => r.user.id === this.args.controller.sel)
  }

  get selectedGrants(): AuthzGrant[] {
    return this.args.model.grants.filter(g => g.subject === this.args.controller.sel)
  }

  get canWrite() {
    return this.session.allowed('authz.grant.write')
  }

  get grantRole() {
    return this.role || this.args.model.roles[0] || ''
  }

  /** The tenant of the effective access: the tenant field, else the one tenant of the user's grants. */
  get effectiveTenant(): string {
    if (this.tenant.trim()) return this.tenant
    const tenants = unique(this.selectedGrants.flatMap(g => (g.tenant ? [g.tenant] : [])))
    return tenants.length === 1 ? tenants[0]! : ''
  }

  get decision(): AuthzDecision | null {
    const { explained } = this
    return explained?.subject === this.args.controller.sel ? explained.decision : null
  }

  /** The error to show: of a load or a write, else of Explain for the selected user. */
  get shownError(): string {
    const { explainError } = this
    if (this.error || explainError?.subject !== this.args.controller.sel) return this.error
    return explainError.message
  }

  #clearErrors() {
    this.error = ''
    this.explainError = null
  }

  setTenant = (e: Event) => (this.tenant = valueOf(e))
  setRole = (e: Event) => (this.role = valueOf(e))
  setGrantTenant = (e: Event) => (this.grantTenant = valueOf(e))
  setReason = (e: Event) => (this.reason = valueOf(e))
  setAction = (e: Event) => (this.action = valueOf(e))
  setKind = (e: Event) => (this.kind = valueOf(e))

  /**
   * Loads the effective access of the selected user again when the user, the tenant or the grants
   * change.
   */
  load = modifier((_element: HTMLElement, [subject, tenant]: [string, string, number]) => {
    this.#clearErrors()
    this.effective = null
    // An older answer must not replace the answer for the user and tenant of now.
    const isCurrent = () =>
      this.args.controller.sel === subject && this.effectiveTenant === tenant
    void waitForPromise(
      this.api
        .effective(subject, tenant.trim() || undefined)
        .then(result => {
          if (isCurrent()) this.effective = { subject, tenant, ...result }
        })
        .catch((err: unknown) => {
          if (isCurrent()) this.error = messageOf(err)
        }),
    )
  })

  grant = async (e: Event) => {
    e.preventDefault()
    this.#clearErrors()
    try {
      const tenant = this.grantTenant.trim()
      await this.api.addGrant(
        { subject: this.args.controller.sel, role: this.grantRole, effect: 'allow', ...(tenant ? { tenant } : {}) },
        this.reason,
      )
      await this.router.refresh()
    } catch (err) {
      this.error = messageOf(err)
    }
  }

  revoke = async (grant: AuthzGrant) => {
    this.#clearErrors()
    try {
      await this.api.revokeGrant(grant, this.reason)
      await this.router.refresh()
    } catch (err) {
      this.error = messageOf(err)
    }
  }

  explain = async (e: Event) => {
    e.preventDefault()
    this.#clearErrors()
    this.explained = null
    const run = ++this.#explains
    const subject = this.args.controller.sel
    try {
      const tenant = this.tenant.trim()
      const decision = await this.api.explain({
        subject,
        action: this.action.trim(),
        resource: { kind: this.kind.trim(), ...(tenant ? { tenant } : {}), attributes: {} },
        context: {},
      })
      if (run === this.#explains) this.explained = { subject, decision }
    } catch (err) {
      if (run === this.#explains) this.explainError = { subject, message: messageOf(err) }
    }
  }

  <template>
    <ListInspector
      @label="User"
      @selected={{@controller.sel}}
      @ids={{ids this.rows}}
      @onSelect={{@controller.select}}
      @onClose={{@controller.close}}
      data-test-access-users
    >
      <:list>
        <AccessToolbar />
        <Filters @page={{this}} @controller={{@controller}} />
        <ErrorAlert @error={{this.shownError}} data-test-access-error />
        <UserTable @rows={{this.rows}} @sel={{@controller.sel}} />
        <KeyHints @keys={{SELECT_KEYS}} />
      </:list>
      <:pane as |pane Header|>
        <Header @tabs={{TABS}} @tab={{@controller.tab}} @onTabChange={{@controller.setTab}}>
          <:title>{{if this.selected.user.name this.selected.user.name @controller.sel}}</:title>
          <:tab as |tab|>
            {{#if (eq tab "explain")}}
              <ExplainForm @page={{this}} @subject={{@controller.sel}} />
            {{else}}
              <Access @page={{this}} @subject={{@controller.sel}} @roles={{@model.roles}} />
            {{/if}}
          </:tab>
        </Header>
      </:pane>
    </ListInspector>
  </template>

  noChips = []
  noChip = () => {}
}
