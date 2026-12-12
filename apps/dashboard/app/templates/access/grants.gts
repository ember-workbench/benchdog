import Component from '@glimmer/component'
import { tracked } from '@glimmer/tracking'
import { service } from '@ember/service'
import { on } from '@ember/modifier'
import { fn } from '@ember/helper'
import type RouterService from '@ember/routing/router-service'
import { Alert, Button } from '@ember-joinery/ember'

import type ApiService from '../../services/api.ts'
import type { AuthzGrant } from '../../services/api.ts'
import type SessionService from '../../services/session.ts'
import AccessToolbar from '../../components/access-toolbar.gts'
import { messageOf, valueOf } from '../../components/access-form.ts'

const scopeOf = (g: AuthzGrant) =>
  g.resource ? `${g.resource.kind}:${g.resource.id}` : (g.tenant ?? 'global')

export default class AccessGrants extends Component<{ Args: { model: AuthzGrant[] } }> {
  @service declare api: ApiService
  @service declare session: SessionService
  @service declare router: RouterService
  @tracked subject = ''
  @tracked role = ''
  @tracked tenant = ''
  @tracked deny = false
  @tracked reason = ''
  @tracked error = ''

  get rows() {
    return this.args.model.map(grant => ({ grant, effect: grant.effect ?? 'allow', scope: scopeOf(grant) }))
  }

  get canWrite() {
    return this.session.allowed('authz.grant.write')
  }

  setSubject = (e: Event) => (this.subject = valueOf(e))
  setRole = (e: Event) => (this.role = valueOf(e))
  setTenant = (e: Event) => (this.tenant = valueOf(e))
  setDeny = (e: Event) => (this.deny = (e.target as HTMLInputElement).checked)
  setReason = (e: Event) => (this.reason = valueOf(e))

  add = async (e: Event) => {
    e.preventDefault()
    this.error = ''
    try {
      await this.api.addGrant(
        {
          subject: this.subject.trim(),
          role: this.role.trim(),
          effect: this.deny ? 'deny' : 'allow',
          ...(this.tenant.trim() ? { tenant: this.tenant.trim() } : {}),
        },
        this.reason,
      )
      this.subject = ''
      this.role = ''
      this.tenant = ''
      this.deny = false
      await this.router.refresh()
    } catch (err) {
      this.error = messageOf(err)
    }
  }

  revoke = async (grant: AuthzGrant) => {
    this.error = ''
    try {
      await this.api.revokeGrant(grant, this.reason)
      await this.router.refresh()
    } catch (err) {
      this.error = messageOf(err)
    }
  }

  <template>
    <AccessToolbar />
    <section data-test-access-grants>
      {{#if this.error}}
        <Alert @variant="destructive" data-test-access-error as |a|><a.Description>{{this.error}}</a.Description></Alert>
      {{/if}}
      {{#if this.rows.length}}
        <ul class="bd-grants">
          {{#each this.rows as |row|}}
            <li class="bd-card bd-card-padded"><span data-test-grant-row>{{row.grant.subject}} {{row.grant.role}} {{row.effect}} {{row.scope}}</span>
              {{#if this.canWrite}}
                <Button @variant="outline" data-test-grant-revoke {{on "click" (fn this.revoke row.grant)}}>Revoke</Button>
              {{/if}}
            </li>
          {{/each}}
        </ul>
      {{else}}
        <p class="bd-empty">No grants. The roles come from the claims of your identity provider.</p>
      {{/if}}
      {{#if this.canWrite}}
        <form class="bd-card bd-card-padded bd-access-form" {{on "submit" this.add}}>
          <h2>Grant a role</h2>
          <label>Subject (the IdP user id) <input data-test-grant-subject value={{this.subject}} {{on "input" this.setSubject}} /></label>
          <label>Role <input data-test-grant-role value={{this.role}} {{on "input" this.setRole}} /></label>
          <label>Tenant (empty for global) <input data-test-grant-tenant value={{this.tenant}} {{on "input" this.setTenant}} /></label>
          <label><input type="checkbox" data-test-grant-deny checked={{this.deny}} {{on "change" this.setDeny}} /> Deny (takes the role away)</label>
          <label>Reason <input data-test-access-reason value={{this.reason}} {{on "input" this.setReason}} /></label>
          <Button type="submit" data-test-grant-save>Add the grant</Button>
        </form>
      {{/if}}
    </section>
  </template>
}
