import Component from '@glimmer/component'
import { tracked } from '@glimmer/tracking'
import { service } from '@ember/service'
import type RouterService from '@ember/routing/router-service'
import { Form } from '@ember-formwright/ember'
import { on } from '@ember/modifier'
import { Alert, Button } from '@ember-joinery/ember'

import FlagList from '../components/flag-list.gts'
import ListInspector from '../components/list-inspector.gts'
import PageToolbar from '../components/page-toolbar.gts'
import type { FlagsModel } from './index.gts'
import type ApiService from '../services/api.ts'
import type SessionService from '../services/session.ts'

class NewFlag {
  @tracked key = ''
  @tracked description = ''
  @tracked owner = ''
  @tracked client = false
  @tracked reason = ''
}

const KEY = /^[a-z0-9][a-z0-9_.:-]*$/

const validate = (m: NewFlag) => {
  const errors: Record<string, string[]> = {}
  if (!KEY.test(m.key)) errors.key = ['Use lowercase letters, digits and . _ : - (for example new-checkout).']
  if (m.owner.trim().length > 200) errors.owner = ['Use 200 characters or fewer.']
  if (!m.reason.trim()) errors.reason = ['Say why you add this flag.']
  return errors
}

const keys = (m: FlagsModel) => m.flags.map(f => f.key)

/** The New flag form in the inspector, beside the flag list (the console workspace PRD, FR-6). */
export default class NewFlagPage extends Component<{ Args: { model: FlagsModel } }> {
  @service declare api: ApiService
  @service declare session: SessionService
  @service declare router: RouterService
  @tracked error = ''
  model = new NewFlag()

  create = async (m: NewFlag) => {
    this.error = ''
    try {
      const owner = m.owner.trim()
      const flag = { key: m.key, ...(owner ? { owner } : {}), ...(m.client ? { tags: ['client'] } : {}) }
      await this.api.putFlag(this.session.environment, flag, m.reason)
      this.router.transitionTo('flag', m.key)
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e)
    }
  }

  /** J and K, or a click on a row, show that flag on the Flags page. */
  show = (key: string) => void this.router.transitionTo('index', { queryParams: { sel: key } })
  back = () => void this.router.transitionTo('index')

  /** ⌘↵ or Ctrl+↵ in the form sends it, as on the board. */
  submitOnMetaEnter = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return
    event.preventDefault()
    ;(event.currentTarget as HTMLElement).querySelector('form')?.requestSubmit()
  }

  <template>
    <ListInspector @label="New flag" @selected="new" @ids={{keys @model}} @onSelect={{this.show}} @onClose={{this.back}}>
      <:list>
        <PageToolbar @title="Flags" @sub="{{@model.flags.length}} in {{this.session.environment}}" />
        <FlagList @flags={{@model.flags}} @usage={{@model.usage}} @onSelect={{this.show}} />
      </:list>
      <:pane as |pane Header|>
        <Header @title="New flag" />
        <pane.Body class="bd-inspector-body">
          <p class="bd-subtitle">Create a flag in {{this.session.environment}}. It starts off for everyone.</p>
          {{#if this.error}}
            <Alert @variant="destructive" data-test-error as |a|><a.Description>{{this.error}}</a.Description></Alert>
          {{/if}}
          {{! eslint-disable-next-line ember/template-no-invalid-interactive -- the focus is in a field; its keydown comes up to this element }}
          <div class="bd-new-flag-form" {{on "keydown" this.submitOnMetaEnter}}>
            <Form @model={{this.model}} @name="new-flag" @validator={{validate}} @onSubmit={{this.create}} as |f|>
              <f.Field @for="key" @label="Key" @placeholder="new-checkout" @hint="The name in your code. It cannot change later." />
              <f.Field @for="owner" @label="Owner" @placeholder="payments-team" @hint="Optional. A team, a person or an email." />
              <f.Field @for="client" @control="checkbox" @label="Visible to browsers" @hint="Adds the client tag, so the browser client gets its value." />
              <f.Field @for="reason" @control="textarea" @label="Reason" @hint="Kept in the audit log." />
              <div class="bd-actions">
                <f.Submit>Create flag</f.Submit>
                <Button @variant="outline" type="button" {{on "click" this.back}}>Cancel</Button>
                <kbd class="bd-kbd bd-push-end" title="⌘↵ or Ctrl+↵ creates the flag">⌘↵</kbd>
              </div>
            </Form>
          </div>
          <aside class="bd-help-box" aria-label="Next" data-test-new-flag-next>
            <h3 class="bd-eyebrow">Next</h3>
            <p>The new flag opens on its page. Add rules there.</p>
          </aside>
        </pane.Body>
      </:pane>
    </ListInspector>
  </template>
}
