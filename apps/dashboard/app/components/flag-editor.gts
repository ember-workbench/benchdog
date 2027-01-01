import Component from '@glimmer/component'
import type { TOC } from '@ember/component/template-only'
import { tracked } from '@glimmer/tracking'
import { service } from '@ember/service'
import { on } from '@ember/modifier'
import { array, fn } from '@ember/helper'
import { guidFor } from '@ember/object/internals'
import { LinkTo } from '@ember/routing'
import { Form } from '@ember-formwright/ember'
import type { FormSignature } from '@ember-formwright/ember'
import { Alert, Button, Input } from '@ember-joinery/ember'
import type { Flag, Gates } from '@benchdog-ts/core'

import ActorField from './actor-field.gts'
import { GroupsControl, PercentControl } from './flag-controls.gts'
import { Peg } from './peg.gts'
import ScheduleCard from './schedule-card.gts'
import ServingControl, { ServingLayout } from './serving-control.gts'
import TargetingEditor from './targeting-editor.gts'
import VariationsCard from './variations-card.gts'
import { ApiError } from '../services/api.ts'
import { servingMode, servingOf, servingWords, whoGetsIt } from '../summary.ts'
import type { ServingMode } from '../summary.ts'
import type ApiService from '../services/api.ts'
import type { Audience, AudienceGroup } from '../services/api.ts'
import type SessionService from '../services/session.ts'

/** The editable gates of a flag, as form values. */
class GateModel {
  @tracked owner: string
  /** Off, Targeted or Everyone: the `enabled` field and the boolean gate of the flag. */
  @tracked serving: ServingMode
  @tracked actors: string[]
  @tracked groups: string[]
  @tracked percentageOfActors: number | null
  @tracked percentageOfTime: number | null
  @tracked reason = ''

  constructor(flag: Flag) {
    const g = flag.gates ?? {}
    this.owner = flag.owner ?? ''
    this.serving = servingMode(flag)
    this.actors = g.actors ?? []
    this.groups = g.groups ?? []
    this.percentageOfActors = g.percentageOfActors ?? 0
    this.percentageOfTime = g.percentageOfTime ?? 0
  }

  /** The flag with this owner and these gates. Empty values are left out, and other fields stay. */
  apply(flag: Flag): Flag {
    const gates: Gates = { ...flag.gates }
    const set = <K extends keyof Gates>(key: K, value: Gates[K], empty: boolean) => {
      if (empty) delete gates[key]
      else gates[key] = value
    }
    // Off keeps the gates of the flag: they apply again when the flag is on.
    if (this.serving !== 'off') set('boolean', true, this.serving !== 'everyone')
    set('actors', this.actors, this.actors.length === 0)
    set('groups', this.groups, this.groups.length === 0)
    set('percentageOfActors', this.percentageOfActors ?? 0, !this.percentageOfActors)
    set('percentageOfTime', this.percentageOfTime ?? 0, !this.percentageOfTime)
    const { enabled: _enabled, gates: _gates, owner: _owner, ...rest } = flag
    const owner = this.owner.trim()
    return {
      ...rest,
      ...(owner ? { owner } : {}),
      ...(this.serving === 'off' ? { enabled: false } : {}),
      ...(Object.keys(gates).length ? { gates } : {}),
    }
  }
}

/** The fields that the save writes. The reason is not one of them. */
const FIELDS = [
  'owner',
  'serving',
  'actors',
  'groups',
  'percentageOfActors',
  'percentageOfTime',
] as const

const validate = (m: GateModel) => {
  const errors: Record<string, string[]> = {}
  for (const key of ['percentageOfActors', 'percentageOfTime'] as const) {
    const n = m[key] ?? 0
    if (Number.isNaN(n) || n < 0 || n > 100) errors[key] = ['Use a number from 0 to 100']
  }
  if (m.owner.trim().length > 200) errors.owner = ['Use 200 characters or fewer.']
  if (!m.reason.trim()) errors.reason = ['Say why you make this change. It goes in the audit log.']
  return errors
}

interface Signature {
  Args: {
    flag: Flag
    etag: string | null
    segments: string[]
    /** The groups and the actor types. `null` when the backend does not have the audience API. */
    audience: Audience | null
    onSaved: () => void
    /** The count of the changes of this flag that wait in Approvals. */
    pending?: number
    /** The label of the code references tab, such as `Code references · 2`. */
    codeLabel?: string
    /** `true` to show the Usage tab (the `usage` block). The host has an Observe store. */
    usage?: boolean
    /** The tab that shows: `targeting`, `variations`, `schedule`, `usage`, `code` or `history`. */
    tab: string
    onTabChange: (tab: string) => void
  }
  Blocks: { code: []; history: []; usage: [] }
}

const eq = (a: unknown, b: unknown) => a === b

/** The panel of one tab. A hidden panel stays in the page, so a form keeps its values. */
const Panel: TOC<{ Args: { formId: string; id: string; tab: string }; Blocks: { default: [] } }> = <template>
  <div role="tabpanel" id="{{@formId}}-panel-{{@id}}" aria-labelledby="{{@formId}}-tab-{{@id}}" hidden={{unless (eq @tab @id) true}}>
    {{yield}}
  </div>
</template>

/** The parts that the gate form yields. */
type GateForm = FormSignature<GateModel>['Blocks']['default'][0]

const FlagHeader: TOC<{ Args: { editor: FlagEditor; flag: Flag; pending: number | undefined } }> = <template>
  <header class="bd-page-toolbar bd-flag-header" data-test-flag-header>
    <nav class="bd-breadcrumb" aria-label="Breadcrumb" data-test-breadcrumb>
      <LinkTo @route="index">Flags</LinkTo>
      <span aria-hidden="true">/</span>
      <h1 class="bd-mono" data-test-flag-key>{{@flag.key}}</h1>
    </nav>
    <span class="bd-serving-cell" data-test-state><Peg @serving={{@editor.serving}} />{{@editor.serving.text}}</span>
    {{#if @pending}}
      <LinkTo @route="approvals" class="bd-pill bd-dot-pill" data-tone="warn" data-test-pending-pill>{{@editor.pendingText}}</LinkTo>
    {{/if}}
    {{#unless @editor.readonly}}
      <span class="bd-flag-header-end">
        <Button type="submit" form={{@editor.formId}} data-test-header-save>{{@editor.saveLabel}}</Button>
      </span>
    {{/unless}}
  </header>
</template>

const FlagTabs: TOC<{ Args: { editor: FlagEditor; onTabChange: (tab: string) => void } }> = <template>
  <div class="bd-subtabs bd-flag-tabs" role="tablist" aria-label="Flag" data-test-page-tabs>
    {{#each @editor.tabs as |t|}}
      <button
        type="button"
        role="tab"
        id="{{@editor.formId}}-tab-{{t.id}}"
        aria-selected={{if (eq t.id @editor.tab) "true" "false"}}
        aria-controls="{{@editor.formId}}-panel-{{t.id}}"
        {{on "click" (fn @onTabChange t.id)}}
      >{{t.label}}</button>
    {{/each}}
  </div>
</template>

const Messages: TOC<{ Args: { error: string; notice: string } }> = <template>
  {{#if @error}}
    <Alert @variant="destructive" data-test-error as |a|><a.Description>{{@error}}</a.Description></Alert>
  {{/if}}
  {{#if @notice}}
    <Alert data-test-notice as |a|><a.Description>{{@notice}}</a.Description></Alert>
  {{/if}}
</template>

const About: TOC<{ Args: { about: string; owner: string | undefined; environment: string } }> = <template>
  <p class="bd-flag-about">
    {{@about}}
    {{#if @owner}}<span aria-hidden="true">·</span> <span data-test-flag-owner>owner: {{@owner}}</span>{{/if}}
    <span aria-hidden="true">·</span> in {{@environment}}
  </p>
</template>

/** The promotion to the next environment. It needs a reason, as each change does. */
const Promotion: TOC<{ Args: { editor: FlagEditor } }> = <template>
  <section class="bd-flag-actions" aria-label="Promotion">
    <Input
      aria-label="Reason for the promotion"
      placeholder="Reason for the promotion"
      data-test-action-reason
      @value={{@editor.actionReason}}
      @onValueChange={{@editor.setActionReason}}
    />
    <Button @variant="outline" data-test-promote {{on "click" @editor.promote}}>Promote to {{@editor.promotesTo}}</Button>
  </section>
</template>

const ServingCard: TOC<{ Args: { form: GateForm; editor: FlagEditor } }> = <template>
  <section class="bd-card" aria-labelledby="bd-serving-card-title">
    <div class="bd-card-head"><h2 id="bd-serving-card-title">Who gets this flag</h2></div>
    <@form.Field class="bd-card-part" @for="serving" @control={{ServingControl}} @layout={{ServingLayout}} @label="Who gets this flag" as |field|>
      <field.Control
        @saved={{@editor.saved}}
        @words={{@editor.servingWords}}
        @isProtected={{@editor.isProtected}}
        @onTurnOff={{@editor.kill}}
        @onAskOff={{@editor.askOff}}
      />
    </@form.Field>
  </section>
</template>

const GroupsPart: TOC<{ Args: { form: GateForm; editor: FlagEditor; audience: Audience | null } }> = <template>
  {{#if @audience}}
    <p class="bd-part-aside"><LinkTo @route="audience" data-test-manage-groups>Manage groups</LinkTo></p>
    <@form.Field @for="groups" @control={{GroupsControl}} @label="Groups" @options={{@editor.groupRows}} />
  {{else}}
    <@form.Field
      @for="groups"
      @control={{ActorField}}
      @label="Groups"
      @hint="The names of groups that your app registers in code. Press Enter to add a name."
    />
  {{/if}}
</template>

const AudienceCard: TOC<{ Args: { form: GateForm; editor: FlagEditor; audience: Audience | null } }> = <template>
  <section class="bd-card" aria-labelledby="bd-audience-title">
    <div class="bd-card-head">
      <h2 id="bd-audience-title">Audience</h2>
      <p class="bd-subtitle">The flag is on for each actor and each group in this list.</p>
    </div>
    <div class="bd-card-part">
      <p class="bd-part-aside">
        <span data-test-actor-count>{{@editor.actorCount}}</span>
        {{#if @audience}}<LinkTo @route="audience">Actor types</LinkTo>{{/if}}
      </p>
      <@form.Field @for="actors" @control={{ActorField}} @label="Actors" @hint={{@editor.actorsHint}} as |field|>
        <field.Control @lookup={{@editor.lookup}} />
      </@form.Field>
    </div>
    <div class="bd-card-part">
      <GroupsPart @form={{@form}} @editor={{@editor}} @audience={{@audience}} />
    </div>
  </section>
</template>

const RolloutCard: TOC<{ Args: { form: GateForm } }> = <template>
  <section class="bd-card" aria-labelledby="bd-rollout-title">
    <div class="bd-card-head">
      <h2 id="bd-rollout-title">Rollout</h2>
      <p class="bd-subtitle">A share of all the other actors, or a share of all checks.</p>
    </div>
    <div class="bd-card-part bd-rollout-fields">
      <@form.Field
        @for="percentageOfActors"
        @control={{PercentControl}}
        @label="Percentage of actors"
        @hint="The same actor always gets the same answer. An actor that is in at 25% stays in at 50%."
        @min={{0}}
        @max={{100}}
        @step={{0.001}}
      />
      <@form.Field
        @for="percentageOfTime"
        @control={{PercentControl}}
        @label="Percentage of time"
        @hint="A random share of checks. Use it for load tests, not for a release to users."
        @min={{0}}
        @max={{100}}
        @step={{0.001}}
      />
    </div>
  </section>
</template>

const SaveBar: TOC<{ Args: { form: GateForm; changes: string } }> = <template>
  <section class="bd-card bd-savebar" aria-label="Save the changes">
    <div class="bd-savebar-reason">
      <@form.Field @for="reason" @label="Reason" @placeholder="Why do you make this change?" />
      <p class="bd-savebar-count" role="status" data-test-changes>{{@changes}}</p>
    </div>
    <@form.Reset data-test-discard>Discard</@form.Reset>
    <@form.Submit>Save changes</@form.Submit>
  </section>
</template>

const CheckActor: TOC<{ Args: { editor: FlagEditor } }> = <template>
  <div class="bd-check">
    <label class="fw-label" for={{@editor.checkId}}>Check an actor</label>
    <div class="bd-check-row">
      <Input
        id={{@editor.checkId}}
        class="bd-mono"
        placeholder="user:42"
        spellcheck="false"
        aria-describedby="{{@editor.checkId}}-hint"
        data-test-check-actor
        @value={{@editor.checkActor}}
        @onValueChange={{@editor.setCheckActor}}
        {{on "keydown" @editor.checkOnEnter}}
      />
      <Button type="button" @variant="outline" data-test-check {{on "click" @editor.check}}>Check</Button>
    </div>
    <p class="bd-check-result" role="status" data-on={{if @editor.checked.enabled "true"}} data-test-check-result>{{@editor.checked.text}}</p>
    <p class="fw-hint" id="{{@editor.checkId}}-hint" data-test-check-hint>
      The check uses the saved flag and the actor id only. A gate that reads other properties can give a different answer in your app.
    </p>
  </div>
</template>

const WhoCard: TOC<{ Args: { editor: FlagEditor } }> = <template>
  <section class="bd-card bd-card-part" aria-labelledby="bd-who-title">
    <h2 class="bd-eyebrow" id="bd-who-title">Who gets it now</h2>
    <ul class="bd-who" data-test-who>
      {{#each @editor.who as |line|}}
        <li class={{if line.muted "bd-muted"}}><strong>{{line.lead}}</strong> <span>{{line.text}}</span></li>
      {{/each}}
    </ul>
    {{#if @editor.session.audience}}
      <CheckActor @editor={{@editor}} />
    {{/if}}
  </section>
</template>

const GateFields: TOC<{ Args: { form: GateForm; editor: FlagEditor; audience: Audience | null } }> = <template>
  <div class="bd-flag-grid">
    <div class="bd-flag-main">
      <ServingCard @form={{@form}} @editor={{@editor}} />

      <AudienceCard @form={{@form}} @editor={{@editor}} @audience={{@audience}} />

      <RolloutCard @form={{@form}} />

      {{#unless @editor.readonly}}
        <SaveBar @form={{@form}} @changes={{@editor.changes}} />
      {{/unless}}
    </div>

    <aside class="bd-flag-side" aria-label="Summary">
      <WhoCard @editor={{@editor}} />
      <section class="bd-card bd-card-part">
        <@form.Field @for="owner" @label="Owner" @hint="A team, a person or an email. It does not change who gets the flag." />
      </section>
    </aside>
  </div>
</template>

const Prerequisites: TOC<{ Args: { flag: Flag } }> = <template>
  <section class="bd-card bd-card-part" aria-labelledby="bd-prereq-title" data-test-prerequisites>
    <h2 class="bd-eyebrow" id="bd-prereq-title">Prerequisites</h2>
    {{! Read-only: the API or the CLI edits them. }}
    <ul class="bd-who-lines">
      {{#each @flag.prerequisites as |p|}}
        <li data-test-prerequisite={{p.flag}}><LinkTo class="bd-flag-key" @route="flag" @model={{p.flag}}>{{p.flag}}</LinkTo> must serve <span class="bd-mono">{{p.variation}}</span></li>
      {{else}}
        <li class="bd-muted">None</li>
      {{/each}}
    </ul>
  </section>
</template>

/** The gate form with the serving control, the targeting editor and the promotion, for one flag. */
export default class FlagEditor extends Component<Signature> {
  @service declare api: ApiService
  @service declare session: SessionService

  @tracked error = ''
  @tracked notice = ''
  @tracked actionReason = ''
  @tracked checkActor = ''
  @tracked checked: { enabled: boolean; text: string } | null = null
  checkId = `${guidFor(this)}-check`
  formId = `${guidFor(this)}-gates`
  #model: GateModel | undefined
  #modelFor: Flag | undefined

  /** The form model. It is made again when the route loads a new version of the flag. */
  get model(): GateModel {
    if (this.#modelFor !== this.args.flag) {
      /* eslint-disable ember/no-side-effects -- only this getter reads the field: it is a cache */
      this.#model = new GateModel(this.args.flag)
      this.#modelFor = this.args.flag
      /* eslint-enable ember/no-side-effects */
    }
    return this.#model!
  }

  get readonly() {
    return !this.session.canWrite
  }

  get serving() {
    return servingOf(this.args.flag)
  }

  get pendingText() {
    const n = this.args.pending ?? 0
    return `${n} pending change${n === 1 ? '' : 's'}`
  }

  /** A save in a protected environment makes a change request (an approval). */
  get saveLabel() {
    return this.isProtected ? 'Save as change request' : 'Save changes'
  }

  get isProtected() {
    return this.session.current?.protected === true
  }

  /** What the saved flag serves. The form can have another choice that is not saved. */
  get saved() {
    return servingMode(this.args.flag)
  }

  /** Who gets the flag with the values of the form, in plain words. */
  get servingWords() {
    return servingWords(this.model.apply(this.args.flag))
  }

  /** The type, the owner and the tags of the flag in one line, as the board shows it. */
  get about() {
    const f = this.args.flag
    return [f.type ?? 'boolean', ...(f.tags?.length ? [`tags: ${f.tags.join(', ')}`] : [])].join(' · ')
  }

  get tabs() {
    return [
      { id: 'targeting', label: 'Targeting' },
      { id: 'variations', label: 'Variations' },
      { id: 'schedule', label: 'Schedule' },
      ...(this.args.usage ? [{ id: 'usage', label: 'Usage' }] : []),
      { id: 'code', label: this.args.codeLabel ?? 'Code references' },
      { id: 'history', label: 'History' },
    ]
  }

  get tab() {
    return this.tabs.some(t => t.id === this.args.tab) ? this.args.tab : 'targeting'
  }

  get promotesTo() {
    const to = this.session.current?.promotesTo
    return to && this.session.can('editor', to) ? to : null
  }

  get canPromote() {
    return !this.readonly && this.promotesTo !== null
  }

  get lookup() {
    return this.args.audience?.actorLookup === true
  }

  get actorsHint() {
    const id = 'An actor id is a type and an id, for example user:42.'
    return this.lookup
      ? `${id} Type a name to find an actor, or paste a list of ids.`
      : `${id} Press Enter to add an id, or paste a list.`
  }

  get actorCount() {
    const n = this.model.actors.length
    return `${n} actor${n === 1 ? '' : 's'}`
  }

  /**
   * The groups that the form offers: each group that the app knows, and each group of this flag.
   * A group that only another flag names is not in code, so the form does not offer it.
   */
  get groupRows(): AudienceGroup[] {
    const own = this.args.flag.gates?.groups ?? []
    return (this.args.audience?.groups ?? []).filter(
      g => g.registered || g.description !== undefined || own.includes(g.key),
    )
  }

  get who() {
    return whoGetsIt(this.args.flag)
  }

  get changes() {
    const saved = new GateModel(this.args.flag)
    const n = FIELDS.filter(
      key => JSON.stringify(this.model[key]) !== JSON.stringify(saved[key]),
    ).length
    return n === 0 ? 'No changes' : `${n} change${n === 1 ? '' : 's'} not saved`
  }

  #run = async (work: () => Promise<string>) => {
    this.error = ''
    this.notice = ''
    try {
      this.notice = await work()
      this.args.onSaved()
      return true
    } catch (e) {
      this.error =
        e instanceof ApiError && e.status === 412
          ? 'Someone changed this flag after you opened it. Load the page again to see the change.'
          : e instanceof Error
            ? e.message
            : String(e)
      return false
    }
  }

  #put = async (flag: Flag, reason: string) => {
    const { approval } = await this.api.putFlag(this.session.environment, flag, reason, this.args.etag)
    return approval
      ? 'Sent for approval. A second person with the approver role must approve it.'
      : 'Saved.'
  }

  save = (m: GateModel) => this.#run(() => this.#put(m.apply(this.args.flag), m.reason))

  saveTargeting = async (flag: Flag, reason: string) => {
    await this.#run(() => this.#put(flag, reason))
  }

  setActionReason = (value: string) => (this.actionReason = value)

  needReason = () => {
    if (this.actionReason.trim()) return true
    this.error = 'Say why, in the reason field next to the button.'
    return false
  }

  /** Off, at once: the kill switch. It does not wait for the save or for an approval. */
  kill = (reason: string) =>
    this.#run(async () => {
      await this.api.kill(this.session.environment, this.args.flag.key, reason)
      return 'The flag is off for everyone in this environment.'
    })

  /** Off, with an approval: a change request in a protected environment. */
  askOff = (reason: string) =>
    this.#run(() => this.#put({ ...this.args.flag, enabled: false }, reason))

  promote = () =>
    this.needReason() &&
    this.#run(async () => {
      await this.api.promote(this.session.environment, this.args.flag.key, this.promotesTo!, this.actionReason)
      return `Copied to ${this.promotesTo}.`
    })

  setCheckActor = (value: string) => (this.checkActor = value)

  check = async () => {
    const actor = this.checkActor.trim()
    if (!actor) return
    try {
      const { enabled, reason } = await this.api.check(this.session.environment, this.args.flag.key, actor)
      this.checked = { enabled, text: `${enabled ? 'On' : 'Off'}. ${reason}.` }
    } catch (e) {
      this.checked = { enabled: false, text: e instanceof Error ? e.message : String(e) }
    }
  }

  /** The field is in the gate form. Enter must check the actor, and must not send the form. */
  checkOnEnter = (event: KeyboardEvent) => {
    if (event.key !== 'Enter') return
    event.preventDefault()
    void this.check()
  }

  <template>
    <FlagHeader @editor={{this}} @flag={{@flag}} @pending={{@pending}} />
    <FlagTabs @editor={{this}} @onTabChange={{@onTabChange}} />

    <Messages @error={{this.error}} @notice={{this.notice}} />

    <Panel @formId={{this.formId}} @id="targeting" @tab={{this.tab}}>
      <About @about={{this.about}} @owner={{@flag.owner}} @environment={{this.session.environment}} />
        {{#if this.canPromote}}
          <Promotion @editor={{this}} />
        {{/if}}

        <Form
          id={{this.formId}}
          @model={{this.model}}
          @name="gates"
          @validator={{validate}}
          @onSubmit={{this.save}}
          @disabled={{this.readonly}}
          as |f|
        >
          <GateFields @form={{f}} @editor={{this}} @audience={{@audience}} />
        </Form>

        <TargetingEditor @flag={{@flag}} @segments={{@segments}} @readonly={{this.readonly}} @onSave={{this.saveTargeting}} />
      <Prerequisites @flag={{@flag}} />
    </Panel>
    <Panel @formId={{this.formId}} @id="variations" @tab={{this.tab}}>
      {{#each (array @flag) key="@identity" as |flag|}}
        <VariationsCard @flag={{flag}} @readonly={{this.readonly}} @onSave={{this.saveTargeting}} />
      {{/each}}
    </Panel>
    <Panel @formId={{this.formId}} @id="schedule" @tab={{this.tab}}>
      {{#each (array @flag) key="@identity" as |flag|}}
        <ScheduleCard @flag={{flag}} @readonly={{this.readonly}} @onSave={{this.saveTargeting}} />
      {{/each}}
    </Panel>
    {{#if @usage}}
      <Panel @formId={{this.formId}} @id="usage" @tab={{this.tab}}>
        {{yield to="usage"}}
      </Panel>
    {{/if}}
    <Panel @formId={{this.formId}} @id="code" @tab={{this.tab}}>
      {{yield to="code"}}
    </Panel>
    <Panel @formId={{this.formId}} @id="history" @tab={{this.tab}}>
      {{yield to="history"}}
    </Panel>
  </template>
}
