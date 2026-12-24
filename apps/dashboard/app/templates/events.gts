import type { TOC } from '@ember/component/template-only'
import { hash } from '@ember/helper'
import { LinkTo } from '@ember/routing'
import { Alert } from '@ember-joinery/ember'
import type { EventCount, EventSchema, ObserveConfig, RejectCount } from '@benchdog-ts/core'

import EventsSummary, { eventRows } from '../components/events-summary.gts'
import JsonTree from '../components/json-tree.gts'
import KeyHints, { LIST_KEYS } from '../components/key-hints.gts'
import ListInspector from '../components/list-inspector.gts'
import PageToolbar from '../components/page-toolbar.gts'
import QueryBar from '../components/query-bar.gts'
import Sparkline from '../components/sparkline.gts'
import type EventsController from '../controllers/events.ts'

interface Model {
  observe: boolean
  counts: EventCount[]
  rejects: RejectCount[]
  config: ObserveConfig | null
  from: string
  /** The users of each event name, or `null` when the host does not give them (NFR-1). */
  users: Record<string, number | null> | null
}

const fileOf = (m: Model) => m.config?.events ?? null
const find = (m: Model, name: string) => eventRows(m.counts, fileOf(m), m.from).find(r => r.name === name)
const schemaOf = (m: Model, name: string): EventSchema | undefined => {
  const events = fileOf(m)?.events
  return events && Object.hasOwn(events, name) ? events[name] : undefined
}
const rejectsOf = (m: Model, name: string) => m.rejects.filter(r => r.name === name)
const list = (items: string[] | undefined) => (items ?? []).join(', ')
const eq = (a: unknown, b: unknown) => a === b
const TABS = [
  { id: 'properties', label: 'Properties' },
  { id: 'file', label: 'Events file' },
]

/** Each property of the schema: its name, and its type or values, and `required`. */
const properties = (schema: EventSchema | undefined) =>
  Object.entries(schema?.properties ?? {}).map(([name, p]) => ({
    name,
    kind: [
      p.enum ? `enum: ${p.enum.join(', ')}` : [p.type ?? 'any'].flat().join(' or '),
      ...(schema?.required?.includes(name) ? ['required'] : []),
    ].join(' · '),
  }))

/** "1 rejected event" or "N rejected events": all the rejects of the 7 days. */
const rejectedText = (rejects: RejectCount[]) => {
  const n = rejects.reduce((sum, r) => sum + r.count, 0)
  return `${n} rejected ${n === 1 ? 'event' : 'events'}`
}

/** What the events file says about the event, and its rejects. */
const EventFile: TOC<{ Args: { schema: EventSchema | undefined; rejects: RejectCount[] } }> = <template>
  {{#if @schema}}
    <section data-test-event-schema aria-label="Schema in the events file">
      <JsonTree @value={{@schema}} @name="schema" />
    </section>
  {{else}}
    <p class="bd-muted">The events file does not have this event.</p>
  {{/if}}
  <h3 id="bd-event-rejects-title" class="bd-inspector-heading">Rejects of this event</h3>
  <section aria-labelledby="bd-event-rejects-title" data-test-event-rejects>
    {{#each @rejects as |r|}}
      <p><span class="bd-mono">{{r.reason}}</span> {{r.count}}</p>
    {{else}}
      <p class="bd-muted">No rejected events.</p>
    {{/each}}
  </section>
</template>

const EventFacts: TOC<{ Args: { event: NonNullable<ReturnType<typeof find>>; schema: EventSchema | undefined } }> = <template>
  <dl class="bd-kv" data-test-event-facts>
    <dt>Count</dt><dd>{{@event.count}}</dd>
    <dt>Schema</dt><dd>{{@event.schema}}</dd>
    {{#if @schema.description}}
      <dt>Description</dt><dd>{{@schema.description}}</dd>
    {{/if}}
    {{#if @schema.required.length}}
      <dt>Required</dt><dd class="bd-mono">{{list @schema.required}}</dd>
    {{/if}}
  </dl>
</template>

const Properties: TOC<{ Args: { schema: EventSchema | undefined } }> = <template>
  {{#if @schema.properties}}
    <h3 class="bd-inspector-heading">Properties in the file</h3>
    <dl class="bd-kv bd-event-properties" data-test-event-properties>
      {{#each (properties @schema) as |p|}}
        <dt class="bd-mono">{{p.name}}</dt><dd>{{p.kind}}</dd>
      {{/each}}
    </dl>
  {{/if}}
</template>

const FileCard: TOC<{ Args: { model: Model } }> = <template>
  {{#if @model.config}}
    <h3 class="bd-inspector-heading">Events file</h3>
    <section class="bd-file-card" aria-label="Events file" data-test-events-file>
      <p class="bd-mono">benchdog.events.json</p>
      <p class="bd-muted">The ingest rejects an event that does not match. {{rejectedText @model.rejects}} in 7 days.</p>
      <p class="bd-file-card-actions">
        <LinkTo @route="events-schema" class="bd-button-link">Upload a new version</LinkTo>
        <LinkTo @route="events" @query={{hash chip="rejected" sel="" tab="properties"}}>See the rejects</LinkTo>
      </p>
    </section>
  {{/if}}
</template>

const EventOverview: TOC<{ Args: { event: NonNullable<ReturnType<typeof find>>; schema: EventSchema | undefined; model: Model } }> = <template>
  <h3 class="bd-inspector-heading">Count per day</h3>
  <Sparkline @label="Count per day" @values={{@event.days}} @bars={{true}} data-test-event-days />
  <EventFacts @event={{@event}} @schema={{@schema}} />
  <Properties @schema={{@schema}} />
  <FileCard @model={{@model}} />
</template>

const EventList: TOC<{ Args: { model: Model; controller: EventsController } }> = <template>
  <QueryBar
    @label="Filter events"
    @placeholder="Search events…"
    @query={{@controller.q}}
    @onQuery={{@controller.setQuery}}
    @chips={{@controller.chips}}
    @active={{@controller.chip}}
    @onChip={{@controller.setChip}}
  />
  <EventsSummary
    @counts={{@model.counts}}
    @rejects={{@model.rejects}}
    @events={{fileOf @model}}
    @from={{@model.from}}
    @users={{@model.users}}
    @keep={{@controller.keep}}
    @selected={{@controller.sel}}
    @onSelect={{@controller.select}}
  />
</template>

const NoObserve: TOC<{ Args: object }> = <template>
  <Alert data-test-no-observe as |a|>
    <a.Title>This backend does not have Benchdog Observe</a.Title>
    <a.Description>Give createAdminApi an observe store (see the guide, Observe).</a.Description>
  </Alert>
</template>

/**
 * The events of the last 7 days, with the selected event in the inspector (the console workspace
 * PRD, FR-1 to FR-3, WI-13): its count on each day, what the events file says about it and its
 * rejects. The chips and the query filter the rows in the browser. There is no event page.
 */
const EventsPage: TOC<{ Args: { model: Model; controller: EventsController } }> = <template>
  <ListInspector
    @label="Event"
    @selected={{@controller.sel}}
    @ids={{@controller.ids}}
    @onSelect={{@controller.select}}
    @onClose={{@controller.close}}
  >
    <:list>
      <PageToolbar @title="Events" @sub="analytics events of the last 7 days">
        {{#if @model.config}}
          <LinkTo @route="events-schema" class="bd-button-link" data-test-upload-events>Upload the events file</LinkTo>
        {{/if}}
      </PageToolbar>
      {{#if @model.observe}}
        <EventList @model={{@model}} @controller={{@controller}} />
      {{else}}
        <NoObserve />
      {{/if}}
      <KeyHints @keys={{LIST_KEYS}} />
    </:list>
    <:pane as |pane Header|>
      {{#let (find @model @controller.sel) (schemaOf @model @controller.sel) as |event schema|}}
        {{#if event}}
          <Header @tabs={{TABS}} @tab={{@controller.tab}} @onTabChange={{@controller.setTab}}>
            <:title><span class="bd-mono">{{event.name}}</span></:title>
            <:tab as |tab|>
              {{#if (eq tab "file")}}
                <EventFile @schema={{schema}} @rejects={{(rejectsOf @model event.name)}} />
              {{else}}
                <EventOverview @event={{event}} @schema={{schema}} @model={{@model}} />
              {{/if}}
            </:tab>
          </Header>
        {{else}}
          <Header @title="Event" />
          <pane.Body><p class="bd-muted" data-test-no-selection>This event is not in the list.</p></pane.Body>
        {{/if}}
      {{/let}}
    </:pane>
  </ListInspector>
</template>

export default EventsPage
