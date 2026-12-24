import Component from '@glimmer/component'
import { tracked } from '@glimmer/tracking'
import { service } from '@ember/service'
import type RouterService from '@ember/routing/router-service'
import { Form } from '@ember-formwright/ember'
import { Alert } from '@ember-joinery/ember'
import type { ObserveConfig } from '@benchdog-ts/core'

import { EventsUpload, validateEventsUpload } from '../observe.ts'
import type ApiService from '../services/api.ts'
import type SessionService from '../services/session.ts'
import { concat } from '@ember/helper'
import PageToolbar from '../components/page-toolbar.gts'

export default class EventsSchemaPage extends Component<{ Args: { model: { config: ObserveConfig | null } } }> {
  @service declare api: ApiService
  @service declare session: SessionService
  @service declare router: RouterService
  @tracked error = ''
  model = new EventsUpload(this.args.model.config?.events ?? null)

  save = async (m: EventsUpload) => {
    this.error = ''
    try {
      await this.api.putEventsSchema(this.session.environment, m.parsed()!, m.reason)
      this.router.transitionTo('events')
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e)
    }
  }

  <template>
    <PageToolbar @title="Events file" @sub={{concat "the events of " this.session.environment " · the ingest rejects an event that does not match"}} />
    {{#if this.error}}
      <Alert @variant="destructive" data-test-error as |a|><a.Description>{{this.error}}</a.Description></Alert>
    {{/if}}
    {{#if @model.config}}
      <section class="bd-card bd-card-padded bd-narrow">
        <Form @model={{this.model}} @name="events-schema" @validator={{validateEventsUpload}} @onSubmit={{this.save}} as |f|>
          <f.Field @for="file" @control="textarea" @label="benchdog.events.json" @hint="Paste the file from your app repo. benchdog events codegen makes types from the same file." />
          <f.Field @for="reason" @label="Reason" />
          <f.Submit>Save the events file</f.Submit>
        </Form>
      </section>
    {{else}}
      <Alert data-test-no-config as |a|>
        <a.Title>This backend does not keep the Observe config</a.Title>
        <a.Description>Give createAdminApi an observeConfig store (see the guide, Observe).</a.Description>
      </Alert>
    {{/if}}
  </template>
}
