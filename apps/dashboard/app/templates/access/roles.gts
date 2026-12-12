import Component from '@glimmer/component'
import { tracked } from '@glimmer/tracking'
import { service } from '@ember/service'
import { on } from '@ember/modifier'
import { fn, hash } from '@ember/helper'
import { LinkTo } from '@ember/routing'
import type RouterService from '@ember/routing/router-service'
import { Alert, Badge, Button } from '@ember-joinery/ember'

import AccessToolbar from '../../components/access-toolbar.gts'
import KeyHints from '../../components/key-hints.gts'
import ListInspector from '../../components/list-inspector.gts'
import type AccessRolesController from '../../controllers/access/roles.ts'
import type ApiService from '../../services/api.ts'
import type { AuthzRoles } from '../../services/api.ts'
import type SessionService from '../../services/session.ts'
import { messageOf, valueOf } from '../../components/access-form.ts'
import { SELECT_KEYS } from '../../trust.ts'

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
        {{#if this.error}}
          <Alert @variant="destructive" data-test-access-error as |a|><a.Description>{{this.error}}</a.Description></Alert>
        {{/if}}
        {{#if this.canWrite}}
          <Button @variant="outline" data-test-role-new {{on "click" (fn @controller.select NEW)}}>New role</Button>
        {{/if}}
        <table class="bd-table">
          <caption class="bd-sr-only">Roles</caption>
          <thead><tr><th scope="col">Role</th><th scope="col">Permissions</th><th scope="col">From</th></tr></thead>
          <tbody>
            {{#each this.rows as |row|}}
              <tr data-test-role={{row.name}} data-selected={{if (eq row.name @controller.sel) "true"}}>
                <th scope="row"><LinkTo @route="access.roles" @query={{hash sel=row.name}}><span data-test-role-name>{{row.name}}</span></LinkTo></th>
                <td><code>{{row.permissions}}</code></td>
                <td><Badge @variant="secondary">{{row.source}}</Badge></td>
              </tr>
            {{/each}}
          </tbody>
        </table>
        <KeyHints @keys={{SELECT_KEYS}} />
      </:list>
      <:pane as |pane|>
        {{#if (eq @controller.sel NEW)}}
          <pane.Header><pane.Title>New role</pane.Title></pane.Header>
        {{else}}
          <pane.Header><pane.Title class="bd-mono">{{@controller.sel}}</pane.Title></pane.Header>
        {{/if}}
        <pane.Body class="bd-inspector-body">
          {{#if this.selected}}
            <dl class="bd-kv">
              <dt>Permissions</dt><dd><code>{{this.selected.permissions}}</code></dd>
              <dt>From</dt><dd><Badge @variant="secondary">{{this.selected.source}}</Badge></dd>
            </dl>
          {{else if (eq @controller.sel NEW)}}
            <p class="bd-muted">Give the role a name and its permissions.</p>
          {{else}}
            <p class="bd-muted" data-test-no-selection>This role is not in the list.</p>
          {{/if}}
          {{#if this.canEdit}}
            <form class="bd-access-form" aria-label="Edit the role" {{on "submit" this.save}}>
              {{#if this.isNew}}
                <label>Name <input data-test-role-name-field value={{this.draft.name}} {{on "input" (this.set "name")}} /></label>
              {{/if}}
              <label>Permissions (comma-separated, for example invoice.read, invoice.*) <input data-test-role-permissions-field value={{this.draft.permissions}} {{on "input" (this.set "permissions")}} /></label>
              <label>Reason <input data-test-access-reason value={{this.draft.reason}} {{on "input" (this.set "reason")}} /></label>
              <Button type="submit" data-test-role-save>Save the role</Button>
              {{#if this.selected.stored}}
                <Button type="button" @variant="outline" data-test-role-delete={{this.selected.name}} aria-label="Delete {{this.selected.name}}" {{on "click" (fn this.remove this.selected.name)}}>Delete</Button>
              {{/if}}
            </form>
          {{/if}}
        </pane.Body>
      </:pane>
    </ListInspector>
  </template>
}
