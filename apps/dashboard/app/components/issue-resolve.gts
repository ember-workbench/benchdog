import Component from '@glimmer/component'
import { tracked } from '@glimmer/tracking'
import { on } from '@ember/modifier'
import { service } from '@ember/service'
import type RouterService from '@ember/routing/router-service'
import { Form } from '@ember-formwright/ember'
import { Alert, Button } from '@ember-joinery/ember'

import { IssueStatusDraft, validateIssueStatus } from '../observe.ts'
import type ApiService from '../services/api.ts'
import type { Issue } from '../services/api.ts'
import type SessionService from '../services/session.ts'

/**
 * "Resolve" in the inspector of the Issues page (console WI-11). The audit log needs a reason, so
 * a click shows the reason field first. The issue page sets the other states and the release.
 */
export default class IssueResolve extends Component<{ Args: { issue: Issue } }> {
  @service declare api: ApiService
  @service declare session: SessionService
  @service declare router: RouterService
  @tracked open = false
  /** Not `null` after a close: the form reads its model when it goes away. */
  @tracked draft = new IssueStatusDraft('resolved')
  @tracked error = ''

  start = () => {
    this.error = ''
    this.draft = new IssueStatusDraft('resolved')
    this.open = true
  }

  cancel = () => {
    this.open = false
  }

  save = async (m: IssueStatusDraft) => {
    this.error = ''
    try {
      await this.api.putIssueState(this.session.environment, this.args.issue.fingerprint, 'resolved', '', m.reason)
      this.open = false
      await this.router.refresh()
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e)
    }
  }

  <template>
    {{#if this.open}}
      <section class="bd-issue-resolve" aria-label="Resolve the issue" data-test-resolve-form>
        {{#if this.error}}
          <Alert @variant="destructive" data-test-error as |a|><a.Description>{{this.error}}</a.Description></Alert>
        {{/if}}
        <Form @model={{this.draft}} @name="issue-resolve" @validator={{validateIssueStatus}} @onSubmit={{this.save}} as |f|>
          <f.Field @for="reason" @label="Reason" @placeholder="Why is it resolved?" />
          <div class="bd-form-actions">
            <f.Submit>Resolve the issue</f.Submit>
            <Button @variant="outline" type="button" {{on "click" this.cancel}}>Cancel</Button>
          </div>
        </Form>
      </section>
    {{else if (notResolved @issue)}}
      <Button @variant="outline" type="button" data-test-resolve {{on "click" this.start}}>Resolve</Button>
    {{/if}}
  </template>
}

const notResolved = (issue: Issue) => issue.state !== 'resolved'
