import Component from '@glimmer/component'
import { tracked } from '@glimmer/tracking'
import { on } from '@ember/modifier'
import { hash } from '@ember/helper'
import { service } from '@ember/service'
import { LinkTo } from '@ember/routing'
import { Form } from '@ember-formwright/ember'
import { Alert, Button } from '@ember-joinery/ember'

import type ApiService from '../services/api.ts'
import type SessionService from '../services/session.ts'

class ReasonDraft {
  @tracked reason = ''
}

const validate = (m: ReasonDraft): Record<string, string[]> =>
  m.reason.trim() ? {} : { reason: ['Say why. It goes in the audit log.'] }

/**
 * "Turn off <flag>" on an issue with a suspect change (the console workspace PRD, FR-7). In a
 * protected environment it is a change request in Approvals: the kill switch of the API does not
 * wait for a second person. In other environments it is the kill switch. Both need a reason.
 */
export default class TurnOffFlag extends Component<{ Args: { flag: string } }> {
  @service declare api: ApiService
  @service declare session: SessionService
  @tracked open = false
  @tracked draft = new ReasonDraft()
  @tracked error = ''
  @tracked done = ''
  /** The id of the change request, in a protected environment. */
  @tracked approval = ''

  get protected() {
    return this.session.current?.protected === true
  }

  start = () => {
    this.error = ''
    this.draft = new ReasonDraft()
    this.open = true
  }

  cancel = () => {
    this.open = false
  }

  save = async (m: ReasonDraft) => {
    this.error = ''
    const env = this.session.environment
    try {
      if (this.protected) {
        const { flag, etag } = await this.api.flag(env, this.args.flag)
        const { approval } = await this.api.putFlag(env, { ...flag, enabled: false }, m.reason, etag)
        this.approval = approval?.id ?? ''
        this.done = `${env} is protected. The change waits in Approvals.`
      } else {
        await this.api.kill(env, this.args.flag, m.reason)
        this.done = `${this.args.flag} is off in ${env}.`
      }
      this.open = false
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e)
    }
  }

  <template>
    {{#if this.session.canWrite}}
    {{#if this.done}}
      <p class="bd-muted" role="status" data-test-turn-off-done>{{this.done}}</p>
      {{#if this.approval}}
        <LinkTo @route="approvals" @query={{hash sel=this.approval}} class="bd-button-link">Open in Approvals</LinkTo>
      {{/if}}
    {{else if this.open}}
      <section class="bd-issue-resolve" aria-label="Turn off {{@flag}}" data-test-turn-off-form>
        {{#if this.error}}
          <Alert @variant="destructive" data-test-error as |a|><a.Description>{{this.error}}</a.Description></Alert>
        {{/if}}
        <Form @model={{this.draft}} @name="turn-off-flag" @validator={{validate}} @onSubmit={{this.save}} as |f|>
          <f.Field @for="reason" @label="Reason" @placeholder="Why must the flag be off?" />
          <div class="bd-form-actions">
            <f.Submit>{{if this.protected "Ask to turn off the flag" "Turn off the flag"}}</f.Submit>
            <Button @variant="outline" type="button" {{on "click" this.cancel}}>Cancel</Button>
          </div>
        </Form>
      </section>
    {{else}}
      <Button @variant="destructive" type="button" data-test-turn-off {{on "click" this.start}}>Turn off {{@flag}}</Button>
    {{/if}}
    {{/if}}
  </template>
}
