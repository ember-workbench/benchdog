import Component from '@glimmer/component'
import type { TOC } from '@ember/component/template-only'
import { tracked } from '@glimmer/tracking'
import { service } from '@ember/service'
import { on } from '@ember/modifier'
import { fn, hash } from '@ember/helper'
import { LinkTo } from '@ember/routing'
import type RouterService from '@ember/routing/router-service'
import { Badge, Button } from '@ember-joinery/ember'

import AccessToolbar from '../../components/access-toolbar.gts'
import KeyHints from '../../components/key-hints.gts'
import ListInspector from '../../components/list-inspector.gts'
import type AccessRolesController from '../../controllers/access/roles.ts'
import type ApiService from '../../services/api.ts'
import type { AuthzRoles } from '../../services/api.ts'
import type SessionService from '../../services/session.ts'
import { messageOf, valueOf } from '../../components/access-form.ts'
import { SELECT_KEYS } from '../../trust.ts'
import ErrorAlert from '../../components/error-alert.gts'

/** The `sel` of the form for a new role (the console workspace PRD, FR-6). */
const NEW = 'new'

interface Row {
  name: string
  permissions: string
  source: string
  stored: boolean
}

/** The fields of the form in the inspector, for one selected role. */
class RoleDraft {
  @tracked name: string
  @tracked permissions: string
  @tracked reason = ''
  constructor(name: string, permissions: string) {
    this.name = name
    this.permissions = permissions
  }
}

const ids = (rows: Row[]) => rows.map(r => r.name)
const eq = (a: unknown, b: unknown) => a === b

const RoleTable: TOC<{ Args: { rows: Row[]; sel: string } }> = <template>
  <table class="bd-table">
    <caption class="bd-sr-only">Roles</caption>
    <thead><tr><th scope="col">Role</th><th scope="col">Permissions</th><th scope="col">From</th></tr></thead>
    <tbody>
      {{#each @rows as |row|}}
        <tr data-test-role={{row.name}} data-selected={{if (eq row.name @sel) "true"}}>
          <th scope="row" data-at="title"><LinkTo @route="access.roles" @query={{hash sel=row.name}}><span data-test-role-name>{{row.name}}</span></LinkTo></th>
          <td data-at="meta"><code>{{row.permissions}}</code></td>
          <td data-at="end"><Badge @variant="secondary">{{row.source}}</Badge></td>
        </tr>
      {{/each}}
    </tbody>
  </table>
</template>

const RoleForm: TOC<{ Args: { page: AccessRoles } }> = <template>
  <form class="bd-access-form" aria-label="Edit the role" {{on "submit" @page.save}}>
    {{#if @page.isNew}}
      <label>Name <input data-test-role-name-field value={{@page.draft.name}} {{on "input" (@page.set "name")}} /></label>
    {{/if}}
    <label>Permissions (comma-separated, for example invoice.read, invoice.*) <input data-test-role-permissions-field value={{@page.draft.permissions}} {{on "input" (@page.set "permissions")}} /></label>
    <label>Reason <input data-test-access-reason value={{@page.draft.reason}} {{on "input" (@page.set "reason")}} /></label>
    <Button type="submit" data-test-role-save>Save the role</Button>
    {{#if @page.selected.stored}}
      <Button type="button" @variant="outline" data-test-role-delete={{@page.selected.name}} aria-label="Delete {{@page.selected.name}}" {{on "click" (fn @page.remove @page.selected.name)}}>Delete</Button>
    {{/if}}
  </form>
</template>

const RoleFacts: TOC<{ Args: { role: Row | undefined; isNew: boolean } }> = <template>
  {{#if @role}}
    <dl class="bd-kv">
      <dt>Permissions</dt><dd><code>{{@role.permissions}}</code></dd>
      <dt>From</dt><dd><Badge @variant="secondary">{{@role.source}}</Badge></dd>
    </dl>
  {{else if @isNew}}
    <p class="bd-muted">Give the role a name and its permissions.</p>
  {{else}}
    <p class="bd-muted" data-test-no-selection>This role is not in the list.</p>
  {{/if}}
</template>

/** The roles, with the selected role and its edit form in the inspector. */
export default class AccessRoles extends Component<{
  Args: { model: AuthzRoles; controller: AccessRolesController }
}> {
  @service declare api: ApiService
  @service declare session: SessionService
  @service declare router: RouterService
  @tracked error = ''
  #draft: { sel: string; draft: RoleDraft } | null = null

  get rows(): Row[] {
    const { code, store, roles } = this.args.model
    return Object.keys(roles)
      .sort()
      .map(name => ({
        name,
        permissions: roles[name]!.permissions.join(', '),
        source: Object.hasOwn(store, name) ? (Object.hasOwn(code, name) ? 'store (replaces code)' : 'store') : 'code',
        stored: Object.hasOwn(store, name),
      }))
  }

  get selected(): Row | undefined {
    return this.rows.find(r => r.name === this.args.controller.sel)
  }

  /** A new draft for each selection, so the form fills from the selected role. */
  get draft(): RoleDraft {
    const sel = this.args.controller.sel
    if (this.#draft?.sel !== sel) {
      const row = this.selected
      // eslint-disable-next-line ember/no-side-effects -- only this getter reads the field: it is a cache
      this.#draft = { sel, draft: new RoleDraft(row?.name ?? '', row?.permissions ?? '') }
    }
    return this.#draft.draft
  }

  get canWrite() {
    return this.session.allowed('authz.role.write')
  }

  get isNew() {
    return this.args.controller.sel === NEW
  }

  /** The form shows for a new role or a role in the list, to a user who can write roles. */
  get canEdit() {
    return this.canWrite && (this.isNew || Boolean(this.selected))
  }

  set = (field: 'name' | 'permissions' | 'reason') => (e: Event) => (this.draft[field] = valueOf(e))

  save = async (e: Event) => {
    e.preventDefault()
    this.error = ''
    const { draft } = this
    try {
      const name = draft.name.trim()
      const permissions = draft.permissions.split(',').map(p => p.trim()).filter(Boolean)
      await this.api.putAuthzRole(name, { permissions }, draft.reason)
      await this.router.refresh()
      this.args.controller.select(name)
    } catch (err) {
      this.error = messageOf(err)
    }
  }

  remove = async (name: string) => {
    this.error = ''
    try {
      await this.api.deleteAuthzRole(name, this.draft.reason)
      await this.router.refresh()
      this.args.controller.close()
    } catch (err) {
      this.error = messageOf(err)
    }
  }

  <template>
    <ListInspector
      @label="Role"
      @selected={{@controller.sel}}
      @ids={{ids this.rows}}
      @onSelect={{@controller.select}}
      @onClose={{@controller.close}}
      data-test-access-roles
    >
      <:list>
        <AccessToolbar />
        <ErrorAlert @error={{this.error}} data-test-access-error />
        {{#if this.canWrite}}
          <Button @variant="outline" class="bd-list-action" data-test-role-new {{on "click" (fn @controller.select NEW)}}>New role</Button>
        {{/if}}
        <RoleTable @rows={{this.rows}} @sel={{@controller.sel}} />
        <KeyHints @keys={{SELECT_KEYS}} />
      </:list>
      <:pane as |pane|>
        {{#if (eq @controller.sel NEW)}}
          <pane.Header><pane.Title>New role</pane.Title></pane.Header>
        {{else}}
          <pane.Header><pane.Title class="bd-mono">{{@controller.sel}}</pane.Title></pane.Header>
        {{/if}}
        <pane.Body class="bd-inspector-body">
          <RoleFacts @role={{this.selected}} @isNew={{this.isNew}} />
          {{#if this.canEdit}}
            <RoleForm @page={{this}} />
          {{/if}}
        </pane.Body>
      </:pane>
    </ListInspector>
  </template>
}
