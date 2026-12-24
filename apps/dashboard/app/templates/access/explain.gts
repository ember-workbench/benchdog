import Component from '@glimmer/component'
import { tracked } from '@glimmer/tracking'
import { service } from '@ember/service'
import { on } from '@ember/modifier'
import { Alert, Button } from '@ember-joinery/ember'

import type ApiService from '../../services/api.ts'
import type { AuthzDecision } from '../../services/api.ts'
import AccessToolbar from '../../components/access-toolbar.gts'
import { messageOf, valueOf } from '../../components/access-form.ts'

const parse = (text: string, what: string): Record<string, unknown> => {
  if (!text.trim()) return {}
  const value: unknown = JSON.parse(text)
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`The ${what} must be a JSON object.`)
  return value as Record<string, unknown>
}

export default class AccessExplain extends Component {
  @service declare api: ApiService
  @tracked subject = ''
  @tracked action = ''
  @tracked kind = ''
  @tracked id = ''
  @tracked tenant = ''
  @tracked attributes = ''
  @tracked context = ''
  @tracked decision: AuthzDecision | null = null
  @tracked error = ''

  set = (field: 'subject' | 'action' | 'kind' | 'id' | 'tenant' | 'attributes' | 'context') => (e: Event) =>
    (this[field] = valueOf(e))

  run = async (e: Event) => {
    e.preventDefault()
    this.error = ''
    try {
      this.decision = await this.api.explain({
        subject: this.subject.trim(),
        action: this.action.trim(),
        resource: {
          kind: this.kind.trim(),
          ...(this.id.trim() ? { id: this.id.trim() } : {}),
          ...(this.tenant.trim() ? { tenant: this.tenant.trim() } : {}),
          attributes: parse(this.attributes, 'attributes'),
        },
        context: parse(this.context, 'context'),
      })
    } catch (err) {
      this.error = messageOf(err)
    }
  }

  <template>
    <AccessToolbar />
    <section data-test-access-explain>
      {{#if this.error}}
        <Alert @variant="destructive" data-test-access-error as |a|><a.Description>{{this.error}}</a.Description></Alert>
      {{/if}}
      <form class="bd-card bd-card-padded bd-access-form" {{on "submit" this.run}}>
        <h2>Why allowed, why denied</h2>
        <label>Subject <input data-test-explain-subject value={{this.subject}} {{on "input" (this.set "subject")}} /></label>
        <label>Action <input data-test-explain-action value={{this.action}} {{on "input" (this.set "action")}} /></label>
        <label>Resource kind <input data-test-explain-kind value={{this.kind}} {{on "input" (this.set "kind")}} /></label>
        <label>Resource id <input data-test-explain-id value={{this.id}} {{on "input" (this.set "id")}} /></label>
        <label>Tenant <input data-test-explain-tenant value={{this.tenant}} {{on "input" (this.set "tenant")}} /></label>
        <label>Attributes (JSON) <input data-test-explain-attributes value={{this.attributes}} {{on "input" (this.set "attributes")}} /></label>
        <label>Context (JSON) <input data-test-explain-context value={{this.context}} {{on "input" (this.set "context")}} /></label>
        <Button type="submit" data-test-explain-run>Explain</Button>
      </form>
      {{#if this.decision}}
        <div class="bd-card bd-card-padded" data-test-explain-result>
          <p><strong>{{if this.decision.allow "Allowed" "Denied"}}</strong> ({{this.decision.reason}}{{#if this.decision.policy}}, {{this.decision.policy}}{{/if}})</p>
          <ol>
            {{#each this.decision.trace as |step|}}
              <li data-test-explain-step>{{step.step}} {{step.name}}: {{if step.matched "matched" "no match"}}</li>
            {{/each}}
          </ol>
        </div>
      {{/if}}
    </section>
  </template>
}
