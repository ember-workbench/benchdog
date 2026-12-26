import Component from '@glimmer/component'
import { tracked } from '@glimmer/tracking'
import { service } from '@ember/service'
import { concat } from '@ember/helper'
import { Form } from '@ember-formwright/ember'
import { Alert } from '@ember-joinery/ember'
import type { ObserveConfig } from '@benchdog-ts/core'

import PageToolbar from '../components/page-toolbar.gts'
import { ConsentSettings, validateConsentSettings } from '../observe.ts'
import type ApiService from '../services/api.ts'
import type SessionService from '../services/session.ts'
import { consentRows } from '../trust.ts'

/** The modes of the core (`ConsentMode`). The board's "Off" mode waits for FW-5. */
const MODES = [
  { id: 'opt-in', label: 'Opt in · nothing records until the person agrees (EU, UK)' },
  { id: 'opt-out', label: 'Opt out · records until the person says no (US)' },
]

const ROWS = consentRows()

/** The consent part of the flag payload, as the SDKs get it. */
const payload = (m: ConsentSettings) => {
  const url = m.policyUrl.trim()
  return `consent: { mode: "${m.mode ?? 'opt-in'}", version: "${m.version.trim()}"${url ? `, policyUrl: "${url}"` : ''} }`
}

/**
 * The consent settings as the A-T2 board shows them: the mode as radios, what each choice of the
 * banner turns on (from the core), the form, and a preview of the banner and the payload.
 */
export default class ConsentPage extends Component<{ Args: { model: { config: ObserveConfig | null } } }> {
  @service declare api: ApiService
  @service declare session: SessionService
  @tracked error = ''
  @tracked saved = false
  model = new ConsentSettings(this.args.model.config?.rules ?? {})

  save = async (m: ConsentSettings) => {
    this.error = ''
    this.saved = false
    try {
      const current = (await this.api.observeConfig(this.session.environment))?.rules ?? {}
      await this.api.putObserveRules(this.session.environment, m.apply(current), m.reason)
      this.saved = true
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e)
    }
  }

  <template>
    <PageToolbar @title="Consent" @sub={{concat "the consent banner of " this.session.environment " · the SDKs get it with the flag payload"}} />
    {{#if this.error}}
      <Alert @variant="destructive" data-test-error as |a|><a.Description>{{this.error}}</a.Description></Alert>
    {{/if}}
    {{#if this.saved}}
      <Alert data-test-saved as |a|><a.Description>The consent settings are saved.</a.Description></Alert>
    {{/if}}
    {{#if @model.config}}
      <div class="bd-consent">
        <Form @model={{this.model}} @name="consent" @validator={{validateConsentSettings}} @onSubmit={{this.save}} class="bd-consent-form" as |f|>
          <f.Field @for="mode" @control="radio" @label="Mode" @options={{MODES}} @optionKey="id" @optionLabel="label" @storeKey={{true}} @hint="Global Privacy Control always refuses marketing." />
          <section class="bd-trust-sec" aria-label="What each choice turns on">
            <span class="bd-trust-sechead">What each choice turns on</span>
            <table class="bd-trust-table">
              <thead><tr><th scope="col">Choice</th><th scope="col">Analytics events</th><th scope="col">Replay</th><th scope="col">Errors</th><th scope="col">Traces and logs</th></tr></thead>
              <tbody>
                {{#each ROWS as |row|}}
                  <tr data-test-consent-choice><td data-at="title">{{row.choice}}</td><td data-at="more" data-label="Analytics events">{{row.events}}</td><td data-at="more" data-label="Replay">{{row.replay}}</td><td data-at="more" data-label="Errors">{{row.errors}}</td><td data-at="more" data-label="Traces and logs">{{row.traces}}</td></tr>
                {{/each}}
              </tbody>
            </table>
          </section>
          <f.Field @for="policyUrl" @label="Privacy policy URL" @hint="Optional. The banner links to it." />
          <f.Field @for="version" @label="Version" @hint="A new version shows the banner again to everyone." />
          <f.Field @for="reason" @control="textarea" @label="Reason" />
          <f.Submit>Save the consent settings</f.Submit>
        </Form>
        <aside class="bd-consent-preview" aria-label="Banner preview">
          <h2>Preview</h2>
          <p class="bd-muted bd-trust-small">The banner as your visitors see it.</p>
          <div class="bd-consent-stage" data-test-consent-preview>
            <div class="bd-consent-card">
              <p>This site collects data to improve the product, with your consent. Necessary data is always on.{{#if this.model.policyUrl}} <u>Privacy policy</u>{{/if}}</p>
              <div class="bd-consent-buttons"><span>Refuse all</span><span>Choose</span><span class="bd-consent-accept">Accept all</span></div>
            </div>
          </div>
          <div class="bd-trust-box bd-trust-soft">
            <span class="bd-trust-sechead">Payload</span>
            <div class="bd-trust-rule" data-test-consent-payload>{{payload this.model}}</div>
          </div>
        </aside>
      </div>
    {{else}}
      <Alert data-test-no-config as |a|>
        <a.Title>This backend does not keep the Observe config</a.Title>
        <a.Description>Give createAdminApi an observeConfig store (see the guide, Observe).</a.Description>
      </Alert>
    {{/if}}
  </template>
}
