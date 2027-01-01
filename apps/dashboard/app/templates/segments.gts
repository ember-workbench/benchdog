import Component from '@glimmer/component'
import type { TOC } from '@ember/component/template-only'
import { tracked } from '@glimmer/tracking'
import { service } from '@ember/service'
import { on } from '@ember/modifier'
import { array, fn } from '@ember/helper'
import type RouterService from '@ember/routing/router-service'
import { Alert, Button, Input, Table } from '@ember-joinery/ember'
import type { AuditEntry, FlagSet } from '@benchdog-ts/core'

import ActorField from '../components/actor-field.gts'
import ExpressionEditor from '../components/expression-editor.gts'
import ListInspector from '../components/list-inspector.gts'
import Segmented from '../components/segmented.gts'
import {
  Condition,
  Group,
  actorListExpression,
  actorListOf,
  describe,
  fromExpression,
  isBlank,
  problems,
  segmentUsers,
  toExpression,
} from '../expression-model.ts'
import type { Node } from '../expression-model.ts'
import type SegmentsController from '../controllers/segments.ts'
import { ApiError } from '../services/api.ts'
import type ApiService from '../services/api.ts'
import type { Audience } from '../services/api.ts'
import type SessionService from '../services/session.ts'
import PageToolbar from '../components/page-toolbar.gts'
import QueryBar from '../components/query-bar.gts'
import { selectRow } from '../row-select.ts'
import FlagLinks from '../components/flag-links.gts'
import ChangeHistory from '../components/change-history.gts'

const NAME = /^[a-z0-9][a-z0-9_.:-]*$/

const KIND_REASON = 'bd-segment-kind-reason'
const eq = (a: unknown, b: unknown) => a === b
const actorCount = (n: number) => `${n} actor${n === 1 ? '' : 's'}`
const blank = () => new Group('All', [new Condition('', 'Equal', 'string', '')])
const NO_CHIPS: never[] = []

type Kind = 'conditions' | 'list'

/**
 * A segment in the editor. A new segment has no name yet. An actor list is a segment also: the
 * editor holds its ids in `actors`, and `root` waits for a change to conditions.
 */
class SegmentDraft {
  @tracked name: string
  @tracked root: Node | null
  @tracked reason = ''
  @tracked kind: Kind
  @tracked actors: string[]
  /** `actors` is the ids of an actor list, or `null` for a segment with conditions. */
  constructor(
    readonly isNew: boolean,
    name: string,
    root: Node | null,
    actors: string[] | null,
  ) {
    this.name = name
    this.root = root
    this.kind = actors ? 'list' : 'conditions'
    this.actors = actors ?? []
  }
}

interface Signature {
  Args: {
    model: { set: FlagSet; audience: Audience | null; entries: AuditEntry[] }
    controller: SegmentsController
  }
}

/** The result of the last write: an error with the flags that stop it, or a notice. */
const SegmentNotices: TOC<{ Args: { error: string; blockers: string[]; notice: string } }> = <template>
  {{#if @error}}
    <Alert @variant="destructive" data-test-error as |a|>
      <a.Description>
        {{@error}}
        {{#if @blockers.length}}
          <span class="bd-blockers">Remove the segment from these flags first:
            <FlagLinks @keys={{@blockers}} />
          </span>
        {{/if}}
      </a.Description>
    </Alert>
  {{/if}}
  {{#if @notice}}
    <Alert data-test-notice as |a|><a.Description>{{@notice}}</a.Description></Alert>
  {{/if}}
</template>

/** The flags and the segments that use a segment. */
const UsedBy: TOC<{ Args: { users: { flags: string[]; segments: string[] } } }> = <template>
  <FlagLinks @keys={{@users.flags}} />
  {{#each @users.segments as |name|}}
    <span class="bd-muted">segment {{name}}</span>
  {{/each}}
  {{#unless @users.flags.length}}{{#unless @users.segments.length}}<span class="bd-muted">Not used</span>{{/unless}}{{/unless}}
</template>

const SegmentTable: TOC<{ Args: { page: SegmentsPage; selected: string } }> = <template>
  <div class="bd-card bd-section-tight">
    <Table as |t|>
      <t.Header>
        <t.Row>
          <t.Head>Segment</t.Head>
          <t.Head>Kind</t.Head>
          <t.Head>Matches</t.Head>
          <t.Head>Used by</t.Head>
        </t.Row>
      </t.Header>
      <t.Body>
        {{#each @page.rows as |row|}}
          <t.Row
            class="bd-selectable-row"
            data-selected={{if (eq row.name @selected) "true"}}
            data-test-segment-row={{row.name}}
            {{selectRow row.name @page.edit}}
          >
            <t.Cell class="bd-segment-cell" data-at="title">
              <button
                type="button"
                class="bd-row-link bd-mono"
                aria-label="{{if @page.readonly 'View' 'Edit'}} segment {{row.name}}"
                data-test-edit-segment={{row.name}}
                {{on "click" (fn @page.edit row.name)}}
              >{{row.name}}</button>
            </t.Cell>
            <t.Cell class="bd-muted" data-at="end" data-test-segment-kind-cell>{{row.kind}}</t.Cell>
            <t.Cell class="bd-wrap" data-at="meta" data-test-segment-summary>{{row.summary}}</t.Cell>
            <t.Cell class="bd-wrap bd-used-by" data-test-used-by>
              <UsedBy @users={{row.users}} />
            </t.Cell>
          </t.Row>
        {{/each}}
      </t.Body>
    </Table>
  </div>
</template>

const NoSegments: TOC<{ Args: { query: string; environment: string } }> = <template>
  <div class="bd-card bd-empty-state">
    <svg class="bd-empty-icon" viewBox="0 0 20 20" aria-hidden="true"><circle cx="7.5" cy="8" r="2.5" /><circle cx="13" cy="8" r="2.5" /><path d="M3 16c.6-2.3 2.4-3.5 4.5-3.5s3.9 1.2 4.5 3.5M11 12.6c.6-.1 1.3-.1 2 0 2.1.3 3.5 1.5 4 3.4" /></svg>
    {{#if @query}}
      <p class="bd-empty" data-test-empty>No segment matches "{{@query}}".</p>
    {{else}}
      <p class="bd-empty" data-test-empty>No segments in {{@environment}} yet.</p>
      <p class="bd-empty-hint">A segment names a group of actors, for example everyone on the pro plan.</p>
    {{/if}}
  </div>
</template>

/** The name of a new segment, and the kind. */
const SegmentSetup: TOC<{ Args: { page: SegmentsPage; draft: SegmentDraft } }> = <template>
  <div class="bd-segment-setup">
    {{#if @draft.isNew}}
      <label class="bd-ref-setting bd-segment-name">
        <span>Name</span>
        <Input
          class="bd-mono"
          placeholder="beta-testers"
          spellcheck="false"
          data-test-segment-name-input
          @value={{@draft.name}}
          @onValueChange={{@page.setName}}
        />
      </label>
    {{/if}}
    <div class="bd-ref-setting">
      <span id="bd-segment-kind-label">Kind</span>
      <Segmented
        aria-labelledby="bd-segment-kind-label"
        data-test-segment-kind
        @value={{@draft.kind}}
        @options={{@page.kinds}}
        @onChange={{@page.setKind}}
      />
    </div>
    {{#if @page.showReason}}
      <p class="bd-segment-kind-reason" id={{KIND_REASON}} data-test-kind-reason>To make an actor list, remove the conditions first.</p>
    {{/if}}
  </div>
</template>

const SegmentActors: TOC<{ Args: { page: SegmentsPage; draft: SegmentDraft } }> = <template>
  <div class="bd-card-part bd-segment-actors" data-test-segment-actors>
    <label class="bd-segment-actors-label" for="bd-segment-actors">
      Actors <span class="bd-muted" data-test-segment-actor-count>{{actorCount @draft.actors.length}}</span>
    </label>
    <ActorField
      @id="bd-segment-actors"
      @value={{@draft.actors}}
      @onChange={{@page.setActors}}
      @lookup={{@page.lookup}}
      @disabled={{@page.readonly}}
      @describedBy="bd-segment-actors-hint"
    />
    <p class="bd-segment-hint" id="bd-segment-actors-hint">{{@page.actorsHint}}</p>
  </div>
</template>

const SegmentFields: TOC<{ Args: { page: SegmentsPage; draft: SegmentDraft } }> = <template>
  <fieldset class="bd-fieldset" disabled={{@page.readonly}}>
    <div class="bd-card-head">
      <p class="bd-subtitle">
        {{#if (eq @draft.kind "list")}}
          An actor is in the segment when its id is in this list.
        {{else}}
          An actor is in the segment when it matches these conditions.
        {{/if}}
      </p>
      <SegmentSetup @page={{@page}} @draft={{@draft}} />
    </div>
    {{#if (eq @draft.kind "list")}}
      <SegmentActors @page={{@page}} @draft={{@draft}} />
    {{else}}
      <ExpressionEditor
        @root={{@draft.root}}
        @onChange={{@page.setRoot}}
        @segments={{@page.names}}
        @readonly={{@page.readonly}}
        @empty="This segment has no conditions."
      >
        <:title><h3 class="bd-eyebrow">Conditions</h3></:title>
      </ExpressionEditor>
    {{/if}}
  </fieldset>
</template>

/** "Test an actor": the result of each flag that uses the segment. */
const SegmentTest: TOC<{ Args: { page: SegmentsPage; draft: SegmentDraft } }> = <template>
  <section class="bd-segment-test" aria-labelledby="bd-segment-test-head" data-test-segment-test>
    <h3 class="bd-eyebrow" id="bd-segment-test-head">Test an actor</h3>
    {{#let (@page.testFlags @draft.name) as |flags|}}{{#if flags.length}}
      <div class="bd-check-row">
        <Input
          class="bd-mono"
          aria-label="Actor id to test"
          aria-describedby="bd-segment-test-hint"
          placeholder="user:42"
          spellcheck="false"
          @value={{@page.testActor}}
          @onValueChange={{@page.setTestActor}}
          {{on "keydown" @page.testOnEnter}}
        />
        <Button type="button" @variant="outline" {{on "click" @page.testSegment}}>Test</Button>
      </div>
      <div role="status"><ul class="bd-segment-test-results">
        {{#each @page.tested as |r|}}
          <li data-test-segment-test-result><span class="bd-flag-key">{{r.key}}</span> <span class="bd-check-result">{{r.text}}</span></li>
        {{/each}}
      </ul></div>
      <p class="fw-hint" id="bd-segment-test-hint">It checks the saved flags that use this segment, with the actor id only. A gate that reads other properties can give a different answer in your app.</p>
    {{else}}
      <p class="bd-muted">No flag uses this segment, so there is nothing to test.</p>
    {{/if}}{{/let}}
  </section>
</template>

const SegmentActions: TOC<{ Args: { page: SegmentsPage; draft: SegmentDraft } }> = <template>
  <div class="bd-actions bd-card-foot">
    {{#unless @page.readonly}}
      <Input
        aria-label="Reason for the segment change"
        placeholder="Why do you make this change?"
        data-test-segment-reason
        @value={{@draft.reason}}
        @onValueChange={{@page.setReason}}
      />
      <Button data-test-save-segment {{on "click" @page.save}}>Save segment</Button>
      {{#unless @draft.isNew}}
        <Button @variant="destructive" data-test-delete-segment {{on "click" @page.delete}}>Delete</Button>
      {{/unless}}
    {{/unless}}
    <Button @variant="outline" data-test-close-segment {{on "click" @page.close}}>Close</Button>
  </div>
</template>

const SegmentEditor: TOC<{ Args: { page: SegmentsPage; draft: SegmentDraft } }> = <template>
  <section class="bd-segment-editor" data-test-segment-editor>
    <SegmentFields @page={{@page}} @draft={{@draft}} />
    {{#unless @draft.isNew}}
      <SegmentTest @page={{@page}} @draft={{@draft}} />
    {{/unless}}
    {{#if @page.shown.length}}
      <ul class="bd-problems" role="alert" data-test-problems>
        {{#each @page.shown as |p|}}<li>{{p}}</li>{{/each}}
      </ul>
    {{/if}}
    <SegmentActions @page={{@page}} @draft={{@draft}} />
  </section>
</template>

const DraftTitle: TOC<{ Args: { draft: SegmentDraft } }> = <template>{{#if @draft.isNew}}New segment{{else}}<span class="bd-mono">{{@draft.name}}</span>{{/if}}</template>

export default class SegmentsPage extends Component<Signature> {
  @service declare api: ApiService
  @service declare session: SessionService
  @service declare router: RouterService

  @tracked shown: string[] = []
  @tracked error = ''
  /** The flags that use the segment, when the API refuses to delete it. */
  @tracked blockers: string[] = []
  @tracked notice = ''
  /** "Test an actor" (A-R3-Segments): the actor id, and the result of each flag. */
  @tracked testActor = ''
  @tracked tested: { key: string; text: string }[] = []

  #draftKey: string | undefined
  #draft: SegmentDraft | null = null

  /**
   * The segment in the inspector: `?new=` makes a new draft, and `?sel=` opens a segment. A new
   * selection makes a new draft; a refresh of the route keeps the draft and its changes.
   */
  get draft(): SegmentDraft | null {
    const { new: kind, sel } = this.args.controller
    const key = `${kind ?? ''}|${sel}`
    if (key !== this.#draftKey) {
      /* eslint-disable ember/no-side-effects -- only this getter reads the field: it is a cache */
      this.#draftKey = key
      this.#draft = this.#make(kind, sel)
      /* eslint-enable ember/no-side-effects */
    }
    return this.#draft
  }

  #make(kind: string | null, name: string): SegmentDraft | null {
    // A viewer cannot make a segment, so the link does not open a form for a viewer.
    if (kind) return this.readonly ? null : new SegmentDraft(true, '', blank(), kind === 'list' ? [] : null)
    const expression = name ? this.flagSet.segments?.[name] : undefined
    if (!expression) return null
    return new SegmentDraft(false, name, fromExpression(expression), actorListOf(expression))
  }

  /** The id of the pane for `<ListInspector>`: the segment, `new`, or `''`. */
  get selected() {
    const { new: kind, sel } = this.args.controller
    if (kind) return this.readonly ? '' : 'new'
    return sel
  }

  get readonly() {
    return !this.session.canWrite
  }

  get flagSet() {
    return this.args.model.set
  }

  get names(): string[] {
    return Object.keys(this.flagSet.segments ?? {}).sort()
  }

  get rows() {
    const segments = this.flagSet.segments ?? {}
    const q = this.args.controller.q.trim().toLowerCase()
    return this.names
      .map(name => {
        const actors = actorListOf(segments[name])
        return {
          name,
          kind: actors ? 'Actor list' : 'Conditions',
          summary: actors ? actorCount(actors.length) : describe(fromExpression(segments[name]!)),
          users: segmentUsers(this.flagSet, name),
        }
      })
      .filter(r => !q || r.name.includes(q) || r.summary.toLowerCase().includes(q))
  }

  /** The rows in list order, for J and K. */
  get ids() {
    return this.rows.map(r => r.name)
  }

  /** The changes of a segment in the audit log, newest first. */
  historyOf = (name: string) => this.args.model.entries.filter(e => e.segment === name)

  /** A new segment has no history, so its form is the one tab. */
  tabs = (draft: SegmentDraft) => [
    { id: 'edit', label: 'Edit' },
    ...(draft.isNew ? [] : [{ id: 'history', label: `History · ${this.historyOf(draft.name).length}` }]),
  ]

  tabOf = (draft: SegmentDraft) => (draft.isNew ? 'edit' : this.args.controller.tab)

  /** Can the actor field find an actor by name? */
  get lookup() {
    return this.args.model.audience?.actorLookup === true
  }

  get actorsHint() {
    const id = 'An actor id is a type and an id, for example user:42.'
    return this.lookup
      ? `${id} Type a name to find an actor, or paste a list of ids.`
      : `${id} Press Enter to add an id, or paste a list.`
  }

  /** Conditions can become a list only when they are empty or they are a list. */
  get canList() {
    const d = this.draft!
    return d.kind === 'list' || isBlank(d.root) || actorListOf(toExpression(d.root!)) !== null
  }

  /** A viewer cannot change the kind, so the reason is not for a viewer. */
  get showReason() {
    return !this.canList && !this.readonly
  }

  get kinds() {
    return [
      { value: 'conditions', label: 'Conditions' },
      {
        value: 'list',
        label: 'Actor list',
        disabled: !this.canList,
        describedBy: this.showReason ? KIND_REASON : undefined,
      },
    ]
  }

  #reset() {
    this.tested = []
    this.shown = []
    this.error = ''
    this.blockers = []
    this.notice = ''
  }

  create = () => {
    this.#reset()
    this.args.controller.sel = ''
    this.args.controller.new = 'segment'
  }

  edit = (name: string) => {
    this.#reset()
    this.args.controller.new = null
    this.args.controller.sel = name
  }

  close = () => {
    this.args.controller.close()
    this.shown = []
  }

  setTestActor = (value: string) => (this.testActor = value)

  /** The flags that use the segment. */
  testFlags = (name: string) => segmentUsers(this.flagSet, name).flags

  /**
   * Checks the actor against each flag that uses the segment, with `GET /flags/:key/check`. The
   * check uses the saved flags and segment, and the actor id only.
   */
  testSegment = async () => {
    const actor = this.testActor.trim()
    const name = this.draft?.name
    if (!actor || !name) return
    const env = this.session.environment
    this.tested = await Promise.all(
      this.testFlags(name).map(key =>
        this.api.check(env, key, actor).then(
          // No green tone: the flag can be on for this actor with no help from the segment.
          ({ enabled, reason }) => ({ key, text: `${enabled ? 'On' : 'Off'}. ${reason}.` }),
          (e: unknown) => ({ key, text: e instanceof Error ? e.message : String(e) }),
        ),
      ),
    )
  }

  /** Enter in the field tests the actor. */
  testOnEnter = (event: KeyboardEvent) => {
    if (event.key !== 'Enter') return
    event.preventDefault()
    void this.testSegment()
  }

  setName = (name: string) => (this.draft!.name = name)
  setRoot = (root: Node | null) => (this.draft!.root = root)
  setReason = (reason: string) => (this.draft!.reason = reason)
  setActors = (actors: string[]) => (this.draft!.actors = actors)

  /** A change to conditions keeps the list as rows. A list that the rows cannot make is refused. */
  setKind = (kind: string) => {
    const d = this.draft!
    if (kind === d.kind) return
    if (kind === 'list') {
      if (!this.canList) return
      d.actors = (isBlank(d.root) ? null : actorListOf(toExpression(d.root!))) ?? []
      d.kind = 'list'
    } else {
      d.root = d.actors.length ? fromExpression(actorListExpression(d.actors)) : blank()
      d.kind = 'conditions'
    }
    this.shown = []
  }

  #problems(d: SegmentDraft): string[] {
    const found = new Set<string>()
    if (d.isNew && !NAME.test(d.name))
      found.add('Use lowercase letters, digits and . _ : - for the name (for example beta-testers).')
    if (d.isNew && this.names.includes(d.name)) found.add(`A segment named ${d.name} exists.`)
    if (d.kind === 'list') {
      if (!d.actors.length) found.add('An actor list needs at least one actor.')
    } else {
      if (!d.root) found.add('A segment needs a condition.')
      for (const p of problems(d.root)) found.add(p)
    }
    if (!d.reason.trim()) found.add('Say why you make this change. It goes in the audit log.')
    return [...found]
  }

  #run = async (work: () => Promise<string>) => {
    this.error = ''
    this.blockers = []
    this.notice = ''
    try {
      this.notice = await work()
      this.args.controller.close()
      await this.router.refresh()
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e)
      if (e instanceof ApiError && e.status === 409 && this.draft)
        this.blockers = segmentUsers(this.flagSet, this.draft.name).flags
    }
  }

  #approvalOr = (approval: unknown, done: string) =>
    approval ? 'Sent for approval. A second person with the approver role must approve it.' : done

  save = () => {
    const d = this.draft!
    this.shown = this.#problems(d)
    if (this.shown.length) return
    const expression = d.kind === 'list' ? actorListExpression(d.actors) : toExpression(d.root!)
    void this.#run(async () => {
      const { approval } = await this.api.putSegment(this.session.environment, d.name, expression, d.reason)
      return this.#approvalOr(approval, `Saved the segment ${d.name}.`)
    })
  }

  delete = () => {
    const d = this.draft!
    this.shown = d.reason.trim() ? [] : ['Say why you delete this segment. It goes in the audit log.']
    if (this.shown.length) return
    void this.#run(async () => {
      const { approval } = await this.api.deleteSegment(this.session.environment, d.name, d.reason)
      return this.#approvalOr(approval, `Deleted the segment ${d.name}.`)
    })
  }

  <template>
    <ListInspector
      @label="Segment"
      @selected={{this.selected}}
      @ids={{this.ids}}
      @onSelect={{this.edit}}
      @onClose={{this.close}}
    >
      <:list>
        <PageToolbar @title="Segments" @sub="named groups of actors · rules and expression gates use them">
          {{#unless this.readonly}}
            <Button data-test-new-segment {{on "click" this.create}}>
              <svg class="bd-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 4v12M4 10h12" /></svg>
              New segment
            </Button>
          {{/unless}}
        </PageToolbar>

        <QueryBar
          @label="Search segments"
          @placeholder="Search segments"
          @query={{@controller.q}}
          @onQuery={{@controller.setQuery}}
          @chips={{NO_CHIPS}}
          @active=""
          @onChip={{@controller.setQuery}}
        />
        <SegmentNotices @error={{this.error}} @blockers={{this.blockers}} @notice={{this.notice}} />

        {{#if this.rows.length}}
          <SegmentTable @page={{this}} @selected={{@controller.sel}} />
        {{else}}
          <NoSegments @query={{@controller.q}} @environment={{this.session.environment}} />
        {{/if}}
      </:list>
      <:pane as |pane Header|>
        {{! A new draft makes this block again, so the actor field reads the names of the new ids. }}
        {{#each (array this.draft) key="@identity" as |draft|}}{{#if draft}}
          <Header @tabs={{this.tabs draft}} @tab={{this.tabOf draft}} @onTabChange={{@controller.setTab}}>
            <:title><DraftTitle @draft={{draft}} /></:title>
            <:tab as |tab|>
              {{#if (eq tab "history")}}
                <ChangeHistory @entries={{this.historyOf draft.name}} data-test-segment-history />
              {{else}}
                <SegmentEditor @page={{this}} @draft={{draft}} />
              {{/if}}
            </:tab>
          </Header>
        {{else}}
          <Header @title="Segment" />
          <pane.Body><p class="bd-muted" data-test-no-selection>This segment is not in the list.</p></pane.Body>
        {{/if}}{{/each}}
      </:pane>
    </ListInspector>
  </template>
}
