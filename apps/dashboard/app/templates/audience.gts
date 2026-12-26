import Component from '@glimmer/component'
import type { TOC } from '@ember/component/template-only'
import { service } from '@ember/service'
import { fn, hash } from '@ember/helper'
import { on } from '@ember/modifier'
import { LinkTo } from '@ember/routing'
import { Alert, Badge, Table, buttonClasses } from '@ember-joinery/ember'
import type { FlagSet } from '@benchdog-ts/core'

import ListInspector from '../components/list-inspector.gts'
import type AudienceController from '../controllers/audience.ts'
import { actorListOf, segmentUsers } from '../expression-model.ts'
import { selectRow } from '../row-select.ts'
import type { Audience } from '../services/api.ts'
import type SessionService from '../services/session.ts'
import PageToolbar from '../components/page-toolbar.gts'
import FlagLinks from '../components/flag-links.gts'

const flagCount = (n: number) => `${n} flag${n === 1 ? '' : 's'}:`

const actorCount = (n: number) => `${n} actor${n === 1 ? '' : 's'}`

interface Signature {
  Args: { model: { audience: Audience | null; set: FlagSet }; controller: AudienceController }
}

const eq = (a: unknown, b: unknown) => a === b
const groupId = (key: string) => `group:${key}`
const listId = (name: string) => `list:${name}`

/** The flags that use a group or a list, with their count. */
const UsedBy: TOC<{ Args: { flags: string[] } }> = <template>
  {{#if @flags.length}}<span class="bd-muted">{{flagCount @flags.length}}</span>{{/if}}
  <FlagLinks @keys={{@flags}}><span class="bd-muted">Not used</span></FlagLinks>
</template>

const AudienceTabs: TOC<{ Args: { page: AudiencePage; controller: AudienceController } }> = <template>
  <span class="bd-segmented bd-page-tabs" role="tablist" aria-label="Audience" data-test-page-tabs>
    {{#each @page.views as |v|}}
      <button
        type="button"
        role="tab"
        id="bd-audience-tab-{{v.id}}"
        aria-selected={{if (eq v.id @page.view) "true" "false"}}
        aria-controls="bd-audience-panel"
        {{on "click" (fn @controller.setView v.id)}}
      >{{v.label}}</button>
    {{/each}}
  </span>
</template>

const GroupSource: TOC<{ Args: { registered: boolean } }> = <template>
  {{#if @registered}}
    <Badge @variant="secondary">In code</Badge>
  {{else}}
    <Badge @variant="outline" class="bd-badge-warn" title="A flag names this group, but the app does not register it. No actor is in it.">Not registered</Badge>
  {{/if}}
</template>

const GroupsCard: TOC<{ Args: { groups: Audience['groups'] | undefined; controller: AudienceController } }> = <template>
  <section class="bd-card" aria-labelledby="bd-groups-title">
    <div class="bd-card-head">
      <h2 id="bd-groups-title">Groups</h2>
      <p class="bd-subtitle">A group is a function in the code of your app. You cannot change it here.</p>
    </div>
    {{#if @groups.length}}
      <Table as |t|>
        <t.Header>
          <t.Row>
            <t.Head>Key</t.Head>
            <t.Head>What it means</t.Head>
            <t.Head>Source</t.Head>
            <t.Head>Used by</t.Head>
          </t.Row>
        </t.Header>
        <t.Body>
          {{#each @groups key="key" as |g|}}
            <t.Row
              class="bd-selectable-row"
              data-selected={{if (eq (groupId g.key) @controller.sel) "true"}}
              data-test-group-row={{g.key}}
              {{selectRow (groupId g.key) @controller.select}}
            >
              <t.Cell class="bd-mono bd-segment-cell" data-at="title"><LinkTo @route="audience" @query={{hash sel=(groupId g.key)}}>{{g.key}}</LinkTo></t.Cell>
              <t.Cell class="bd-wrap" data-at="meta" data-test-group-about>{{g.description}}</t.Cell>
              <t.Cell data-at="end" data-test-group-source>
                <GroupSource @registered={{g.registered}} />
              </t.Cell>
              <t.Cell class="bd-wrap bd-used-by" data-test-group-used>
                <UsedBy @flags={{g.flags}} />
              </t.Cell>
            </t.Row>
          {{/each}}
        </t.Body>
      </Table>
    {{else}}
      <p class="bd-card-part bd-empty" data-test-groups-empty>No groups yet. Register a group in the code of your app, and it shows here.</p>
    {{/if}}
  </section>
</template>

const ListsCard: TOC<{ Args: { page: AudiencePage; controller: AudienceController } }> = <template>
  <section class="bd-card" aria-labelledby="bd-lists-title">
    <div class="bd-card-head bd-card-head-row">
      <div>
        <h2 id="bd-lists-title">Actor lists</h2>
        <p class="bd-subtitle">A list of actors that you keep in the dashboard. A rule or an expression gate names it.</p>
      </div>
    </div>
    {{#if @page.lists.length}}
      <Table as |t|>
        <t.Header>
          <t.Row>
            <t.Head>Key</t.Head>
            <t.Head>Actors</t.Head>
            <t.Head>Used by</t.Head>
          </t.Row>
        </t.Header>
        <t.Body>
          {{#each @page.lists key="name" as |list|}}
            <t.Row
              class="bd-selectable-row"
              data-selected={{if (eq (listId list.name) @controller.sel) "true"}}
              data-test-list-row={{list.name}}
              {{selectRow (listId list.name) @controller.select}}
            >
              <t.Cell class="bd-mono bd-segment-cell" data-at="title"><LinkTo @route="audience" @query={{hash sel=(listId list.name)}}>{{list.name}}</LinkTo></t.Cell>
              <t.Cell data-at="end" data-label="actors" data-test-list-count>{{list.actors}}</t.Cell>
              <t.Cell class="bd-wrap bd-used-by" data-at="meta" data-test-list-used>
                <UsedBy @flags={{list.flags}} />
              </t.Cell>
            </t.Row>
          {{/each}}
        </t.Body>
      </Table>
    {{else}}
      <p class="bd-card-part bd-empty" data-test-lists-empty>No actor lists in {{@page.session.environment}} yet.</p>
    {{/if}}
    <p class="bd-card-foot" data-test-lists-note>
      An actor list is a segment. A segment can also have conditions, for example each actor on the pro plan.
      <LinkTo @route="segments" data-test-segments-link>Go to Segments</LinkTo>
    </p>
  </section>
</template>

const TypesCard: TOC<{ Args: { types: Audience['actorTypes'] | undefined } }> = <template>
  <section class="bd-card" aria-labelledby="bd-types-title">
    <div class="bd-card-head">
      <h2 id="bd-types-title">Actor types</h2>
      <p class="bd-subtitle">The first part of an actor id. A lookup lets the flag form find an actor by name.</p>
    </div>
    <ul class="bd-actor-types">
      {{#each @types key="type" as |t|}}
        <li data-test-actor-type={{t.type}}>
          <span class="bd-token-type bd-mono">{{t.type}}</span>
          <span class="bd-actor-type-label">{{t.label}}</span>
          {{#if t.lookup}}
            <span class="bd-lookup bd-lookup-on">Lookup works</span>
          {{else}}
            <span class="bd-lookup">Ids only</span>
          {{/if}}
        </li>
      {{else}}
        <li class="bd-muted" data-test-actor-types-empty>No actor types. The flag form takes each id as it is.</li>
      {{/each}}
    </ul>
    <p class="bd-card-foot" data-test-actor-types-note>
      The host sets the actor types and the lookup in the <code>audience</code> option of <code>createAdminApi</code>. With no lookup, the flag form takes each id as it is and shows no name.
    </p>
  </section>
</template>

/** The link to the form of a new actor list. A viewer does not get it. */
const NewListLink: TOC<{ Args: { page: AudiencePage } }> = <template>
  {{#if (eq @page.view "lists")}}
    {{#if @page.session.canWrite}}
      <LinkTo class={{@page.buttonClass}} @route="segments" @query={{hash new="list"}} data-test-new-list>
        <svg class="bd-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 4v12M4 10h12" /></svg>
        New actor list
      </LinkTo>
    {{/if}}
  {{/if}}
</template>

export default class AudiencePage extends Component<Signature> {
  @service declare session: SessionService

  buttonClass = buttonClasses({ variant: 'outline' })

  /** The segments that are actor lists, with the flags that use each one. */
  get lists() {
    const set = this.args.model.set
    return Object.entries(set.segments ?? {})
      .flatMap(([name, expression]) => {
        const actors = actorListOf(expression)
        return actors
          ? [{ name, ids: actors, actors: actorCount(actors.length), flags: segmentUsers(set, name).flags }]
          : []
      })
      .sort((a, b) => a.name.localeCompare(b.name))
  }

  /** The table that shows. With no audience API, the actor lists are the one table. */
  get view() {
    const view = this.args.controller.view
    if (!this.args.model.audience) return 'lists'
    return ['groups', 'lists', 'types'].includes(view) ? view : 'groups'
  }

  /** The tabs of the toolbar, each with its count of rows. */
  get views() {
    const audience = this.args.model.audience
    const lists = { id: 'lists', label: `Actor lists · ${this.lists.length}` }
    if (!audience) return [lists]
    return [
      { id: 'groups', label: `Groups · ${audience.groups.length}` },
      lists,
      { id: 'types', label: `Actor types · ${audience.actorTypes.length}` },
    ]
  }

  /** The rows of the table that shows, for J and K. */
  get ids() {
    if (this.view === 'groups') return (this.args.model.audience?.groups ?? []).map(g => groupId(g.key))
    return this.view === 'lists' ? this.lists.map(l => listId(l.name)) : []
  }

  /** The row in the inspector, from the data of the page (NFR-3). */
  get selection() {
    const sel = this.args.controller.sel
    const group = this.args.model.audience?.groups.find(g => groupId(g.key) === sel)
    if (group) return { group }
    const list = this.lists.find(l => listId(l.name) === sel)
    return list ? { list } : null
  }

  <template>
  <ListInspector
    @label="Audience"
    @selected={{@controller.sel}}
    @ids={{this.ids}}
    @onSelect={{@controller.select}}
    @onClose={{@controller.close}}
  >
  <:list>
  <PageToolbar @title="Audience">
    <:sub>
      <AudienceTabs @page={{this}} @controller={{@controller}} />
    </:sub>
    <:default>
      <NewListLink @page={{this}} />
    </:default>
  </PageToolbar>
  <div id="bd-audience-panel" role="tabpanel" aria-labelledby="bd-audience-tab-{{this.view}}" class="bd-audience-panel">

  {{#if (eq this.view "groups")}}
    <GroupsCard @groups={{@model.audience.groups}} @controller={{@controller}} />

  {{/if}}
  {{#unless @model.audience}}
    <Alert data-test-no-audience as |a|>
      <a.Title>No audience data</a.Title>
      <a.Description>This backend does not have the audience API. The flag form takes actor ids and group names as text.</a.Description>
    </Alert>
  {{/unless}}

  {{#if (eq this.view "lists")}}
  <ListsCard @page={{this}} @controller={{@controller}} />
  {{/if}}

  {{#if (eq this.view "types")}}
    <TypesCard @types={{@model.audience.actorTypes}} />
  {{/if}}
  </div>
  </:list>
  <:pane as |pane Header|>
    {{#if this.selection.group}}
      {{#let this.selection.group as |g|}}
        <Header><:title><span class="bd-mono">{{g.key}}</span></:title></Header>
        <pane.Body class="bd-inspector-body">
          <dl class="bd-kv">
            <dt>Kind</dt><dd>Group</dd>
            <dt>What it means</dt><dd data-test-audience-about>{{g.description}}</dd>
            <dt>Source</dt><dd>{{if g.registered "In code" "Not registered"}}</dd>
            <dt>Used by</dt>
            <dd class="bd-used-by" data-test-audience-used>
              <FlagLinks @keys={{g.flags}}><span class="bd-muted">Not used</span></FlagLinks>
            </dd>
          </dl>
          <p class="bd-muted">A group is a function in the code of your app. You cannot change it here.</p>
        </pane.Body>
      {{/let}}
    {{else if this.selection.list}}
      {{#let this.selection.list as |list|}}
        <Header><:title><span class="bd-mono">{{list.name}}</span></:title></Header>
        <pane.Body class="bd-inspector-body">
          <dl class="bd-kv">
            <dt>Kind</dt><dd>Actor list</dd>
            <dt>Actors</dt><dd>{{list.actors}}</dd>
            <dt>Used by</dt>
            <dd class="bd-used-by" data-test-audience-used>
              <FlagLinks @keys={{list.flags}}><span class="bd-muted">Not used</span></FlagLinks>
            </dd>
          </dl>
          <ul class="bd-actor-ids" data-test-audience-actors>
            {{#each list.ids as |actor|}}
              <li class="bd-mono">{{actor}}</li>
            {{/each}}
          </ul>
          <LinkTo @route="segments" @query={{hash sel=list.name new=null}} class="bd-button-link">Open in Segments</LinkTo>
        </pane.Body>
      {{/let}}
    {{else}}
      <Header @title="Audience" />
      <pane.Body><p class="bd-muted" data-test-no-selection>This row is not on the page.</p></pane.Body>
    {{/if}}
  </:pane>
  </ListInspector>
  </template>
}
