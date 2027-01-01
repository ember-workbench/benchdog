import Component from '@glimmer/component'
import type { TOC } from '@ember/component/template-only'
import { tracked } from '@glimmer/tracking'
import { service } from '@ember/service'
import { Form } from '@ember-formwright/ember'
import { Alert } from '@ember-joinery/ember'
import { concat } from '@ember/helper'
import { waitForPromise } from '@ember/test-waiters'
import { on } from '@ember/modifier'
import type { ObserveConfig } from '@benchdog-ts/core'

import { ConsoleLevelsControl, TextRowsControl } from '../components/capture-controls.gts'
import { SwitchControl, SwitchLayout } from '../components/flag-controls.gts'
import KeyHints from '../components/key-hints.gts'
import ListInspector from '../components/list-inspector.gts'
import PageToolbar from '../components/page-toolbar.gts'
import RedactRuleFields from '../components/redact-rule-fields.gts'
import RedactRulesControl from '../components/redact-rules-control.gts'
import type PrivacyController from '../controllers/privacy.ts'
import { PrivacySettings, redactSample, validatePrivacy } from '../observe.ts'
import type { RuleRow } from '../observe.ts'
import type ApiService from '../services/api.ts'
import type SessionService from '../services/session.ts'
import { SELECT_KEYS } from '../trust.ts'
import ErrorAlert from '../components/error-alert.gts'

const positions = (rows: RuleRow[]) => rows.map((_, i) => String(i + 1))
const at = (rows: RuleRow[], sel: string) => rows[Number(sel) - 1]
const toNumber = (sel: string) => Number(sel)
const isKeys = (row: RuleRow) => row.kind === 'keys'
const join = (items: string[]) => items.join(', ')
const orNone = (text: string) => text || 'none'
const selectors = (text: string) =>
  text
    .split('\n')
    .map(s => s.trim())
    .filter(Boolean)
    .join(', ')

const CaptureSummary: TOC<{ Args: { model: PrivacySettings } }> = <template>
  <dl class="bd-kv" data-test-capture-summary>
    <dt>Console levels</dt><dd>{{orNone (join @model.consoleLevels)}}</dd>
    <dt>Network allow list</dt><dd class="bd-mono bd-trust-small">{{orNone (join @model.networkAllow)}}</dd>
    <dt>Headers to record</dt><dd class="bd-mono bd-trust-small">{{orNone (join @model.headers)}}</dd>
    <dt>Record bodies</dt><dd>{{if @model.bodies "On" "Off"}}</dd>
    <dt>Salt</dt><dd class="bd-mono bd-trust-small">{{if @model.salt "••••••" "the server makes one"}}</dd>
  </dl>
</template>

const UnmaskSummary: TOC<{ Args: { unmask: string } }> = <template>
  <p class="bd-muted bd-trust-small" data-test-unmask-summary>All text and inputs are masked{{#if (selectors @unmask)}}, except: <span class="bd-mono">{{selectors @unmask}}</span>{{/if}}.</p>
</template>

/** The button that opens the fields of a box, and closes them. */
const EditButton: TOC<{ Element: HTMLButtonElement; Args: { open: boolean; what: string } }> = <template>
  <button type="button" class="bd-link-button" aria-expanded={{if @open "true" "false"}} ...attributes>{{if @open "Done" "Edit"}}<span class="bd-sr-only"> {{@what}}</span></button>
</template>

const SampleResult: TOC<{ Args: { result: PrivacyPage['preview'] } }> = <template>
  {{#if @result.error}}
    <p class="bd-problems" role="status" data-test-redact-sample-error>{{@result.error}}</p>
  {{else if @result}}
    <p class="bd-redact-sample-result bd-mono" role="status" data-test-redact-sample-result>{{if @result.text @result.text "The rule drops this value."}}</p>
  {{/if}}
</template>

/** "Test on a sample": the result of the selected rule on a text. */
const Sample: TOC<{ Args: { page: PrivacyPage; row: RuleRow } }> = <template>
  <section class="bd-redact-sample" aria-labelledby="bd-redact-sample-head" data-test-redact-sample>
    <h3 class="bd-eyebrow" id="bd-redact-sample-head">Test on a sample</h3>
    <label class="bd-sr-only" for="bd-redact-sample-input">Sample</label>
    <textarea
      id="bd-redact-sample-input"
      class="bd-input bd-mono"
      rows="2"
      spellcheck="false"
      placeholder={{if (isKeys @row) '{"password": "hunter2"}' "payment failed for card 4242 4242 4242 4242"}}
      aria-describedby="bd-redact-sample-hint"
      value={{@page.sample}}
      {{on "input" @page.setSample}}
    ></textarea>
    <p class="fw-hint" id="bd-redact-sample-hint">{{if (isKeys @row) "A key rule matches a key. Type a JSON object." "The browser applies the rule with the code of the SDKs. Nothing is sent."}}</p>
    <SampleResult @result={{@page.preview}} />
  </section>
</template>

const NoConfig: TOC<{ Args: object }> = <template>
  <Alert data-test-no-config as |a|>
    <a.Title>This backend does not keep the Observe config</a.Title>
    <a.Description>Give createAdminApi an observeConfig store (see the guide, Observe).</a.Description>
  </Alert>
</template>

/**
 * The privacy settings. The redaction rules are a list, and the inspector shows the fields of
 * the selected rule (the console workspace PRD, WI-6). The other settings stay on the page.
 */
export default class PrivacyPage extends Component<{
  Args: { model: { config: ObserveConfig | null }; controller: PrivacyController }
}> {
  @service declare api: ApiService
  @service declare session: SessionService
  @tracked error = ''
  @tracked saved = false
  @tracked editUnmask = false
  @tracked editCapture = false
  @tracked model = new PrivacySettings(this.args.model.config?.rules ?? {})

  save = async (m: PrivacySettings) => {
    this.error = ''
    this.saved = false
    try {
      const config = await this.api.putObserveRules(this.session.environment, m.toRules(), m.reason)
      this.model = new PrivacySettings(config.rules)
      this.saved = true
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e)
    }
  }

  toggleUnmask = () => (this.editUnmask = !this.editUnmask)
  toggleCapture = () => (this.editCapture = !this.editCapture)

  /** The text of "Test on a sample" (A-T1-Privacy). It stays when another rule is selected. */
  @tracked sample = ''
  @tracked tested: { key: string; text: string | null; error: string } | null = null
  #key = ''

  setSample = (event: Event) => (this.sample = (event.target as HTMLTextAreaElement).value)

  /**
   * The selected rule on the sample. A change to the rule, the sample or the salt starts a new
   * test; until it ends, nothing shows, and the result of an older test does not show.
   */
  get preview() {
    const row = at(this.model.rules, this.args.controller.sel)
    if (!row || !this.sample) return null
    const salt = this.model.salt.trim()
    const key = JSON.stringify([row.kind, row.value, row.action, this.sample, salt])
    if (key !== this.#key) {
      /* eslint-disable ember/no-side-effects -- the getter starts one load for each key; the answer sets the fields later */
      this.#key = key
      void waitForPromise(
        redactSample(row, this.sample, salt).then(
          text => (this.tested = { key, text, error: '' }),
          (e: unknown) => (this.tested = { key, text: null, error: e instanceof Error ? e.message : String(e) }),
        ),
      )
      /* eslint-enable ember/no-side-effects */
    }
    return this.tested?.key === key ? this.tested : null
  }

  removeRule = (row: RuleRow) => {
    this.model.rules = this.model.rules.filter(r => r !== row)
    this.args.controller.close()
  }

  <template>
    <ListInspector
      @label="Redaction rule"
      @selected={{@controller.sel}}
      @ids={{positions this.model.rules}}
      @onSelect={{@controller.select}}
      @onClose={{@controller.close}}
      data-test-privacy
    >
    <:list>
    <PageToolbar @title="Privacy" @sub="the SDKs and the Collector apply these rules" />
    <ErrorAlert @error={{this.error}} data-test-error />
    {{#if this.saved}}
      <Alert data-test-saved as |a|><a.Description>The rules are saved. Write the Collector config again: benchdog collector-config.</a.Description></Alert>
    {{/if}}
    {{#if @model.config}}
      <Form @model={{this.model}} @name="privacy" @validator={{validatePrivacy}} @onSubmit={{this.save}} class="bd-privacy-form" as |f|>
        <f.Field @for="rules" @control={{component RedactRulesControl route="privacy" selected=@controller.sel onSelect=@controller.select}} @label={{concat "Redaction rules · " this.model.rules.length}} @hint="They apply in this order. A key rule matches a key, or a key that ends with . and the key." />
        <section class="bd-trust-box">
          <div class="bd-trust-box-head">
            <h2>Replay unmask list</h2>
            <EditButton @open={{this.editUnmask}} @what="the replay unmask list" {{on "click" this.toggleUnmask}} />
          </div>
          {{#if this.editUnmask}}
            <f.Field @for="unmask" @control="textarea" @label="Replay unmask list" @hint="One selector on each line, for example [data-test-price]. Replay shows the text of these elements." />
          {{else}}
            <UnmaskSummary @unmask={{this.model.unmask}} />
          {{/if}}
        </section>
        <section class="bd-trust-box" aria-label="Capture rules">
          <div class="bd-trust-box-head">
            <h2>Capture rules</h2>
            <EditButton @open={{this.editCapture}} @what="the capture rules" {{on "click" this.toggleCapture}} />
          </div>
          {{#if this.editCapture}}
            <fieldset class="bd-fieldset" aria-label="Capture rules" data-test-capture>
              <legend class="bd-sr-only">Capture rules of the replay</legend>
              <p class="bd-muted">The replay records these only with replay consent and a sample hit. The redaction rules apply to each console message, URL, header and body before it leaves the page.</p>
              <f.Field @for="consoleLevels" @control={{ConsoleLevelsControl}} @label="Console levels" @hint="The console calls that the replay records. Clear all of them to record no console." />
              <f.Field @for="networkAllow" @control={{component TextRowsControl noun="URL" placeholder="https://shop.example/orders"}} @label="Network allow list" @hint="Headers and bodies are recorded only for these URLs. Use a URL prefix, and * for one whole path segment." />
              <f.Field @for="headers" @control={{component TextRowsControl noun="header" placeholder="content-type"}} @label="Headers to record" @hint="Only for the URLs on the allow list. Authorization, cookies and other credentials are never recorded." />
              <f.Field @for="bodies" @control={{SwitchControl}} @layout={{SwitchLayout}} @label="Record bodies" @hint="The request and response bodies of the URLs on the allow list, at most 150,000 characters each." />
              <f.Field @for="salt" @label="Salt" @hint="For hash rules. Use 32 characters or more, or leave it empty and the server makes one. The browser gets it, so it is not a secret." />
            </fieldset>
          {{else}}
            <CaptureSummary @model={{this.model}} />
          {{/if}}
        </section>
        <f.Field @for="reason" @control="textarea" @label="Reason" />
        <f.Submit>Save the rules</f.Submit>
      </Form>
      <KeyHints @keys={{SELECT_KEYS}} />
    {{else}}
      <NoConfig />
    {{/if}}
    </:list>
    <:pane as |pane Header|>
      {{#let (at this.model.rules @controller.sel) as |row|}}
        {{#if row}}
          <Header><:title>Rule {{@controller.sel}}: <span class="bd-mono">{{row.id}}</span></:title></Header>
          <pane.Body class="bd-inspector-body">
            <div class="bd-redact-fields" role="group" aria-label="Rule {{@controller.sel}}">
              <RedactRuleFields @row={{row}} @n={{toNumber @controller.sel}} @onRemove={{this.removeRule}} />
            </div>
            <Sample @page={{this}} @row={{row}} />
            <p class="bd-muted">Save the rules with a reason on the page.</p>
          </pane.Body>
        {{else}}
          <Header @title="Redaction rule" />
          <pane.Body><p class="bd-muted" data-test-no-selection>This rule is not in the list.</p></pane.Body>
        {{/if}}
      {{/let}}
    </:pane>
    </ListInspector>
  </template>
}
