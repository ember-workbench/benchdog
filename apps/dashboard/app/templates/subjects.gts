import Component from '@glimmer/component'
import type { TOC } from '@ember/component/template-only'
import { tracked } from '@glimmer/tracking'
import { service } from '@ember/service'
import { on } from '@ember/modifier'
import { LinkTo } from '@ember/routing'
import type RouterService from '@ember/routing/router-service'
import { Form } from '@ember-formwright/ember'
import { Alert, Button, Table } from '@ember-joinery/ember'
import type { ObserveAuditEntry, SubjectExport } from '@benchdog-ts/core'

import ListInspector from '../components/list-inspector.gts'
import PageToolbar from '../components/page-toolbar.gts'
import RelativeTime from '../components/relative-time.gts'
import type SubjectsController from '../controllers/subjects.ts'
import { SubjectRequest, validateSubjectDelete, validateSubjectExport } from '../observe.ts'
import type ApiService from '../services/api.ts'
import type SessionService from '../services/session.ts'
import ErrorAlert from '../components/error-alert.gts'

const eq = (a: unknown, b: unknown) => a === b
const NO_IDS: string[] = []

// A data request of the audit log (FR-8 of the console API data PRD): the person is in `after`.
const subjectOf = (e: ObserveAuditEntry) => {
  const after = e.after as { subject?: unknown } | null
  return typeof after?.subject === 'string' ? after.subject : ''
}
const kindText = (e: ObserveAuditEntry) =>
  e.action === 'observe.subject.export' ? 'Export' : 'Deletion'
const isList = (value: unknown) => Array.isArray(value)

const RequestTable: TOC<{ Args: { requests: ObserveAuditEntry[] } }> = <template>
  <section class="bd-card bd-trust-chain" aria-labelledby="bd-data-requests-title">
    <div class="bd-card-head"><h2 id="bd-data-requests-title">Requests</h2></div>
    {{! No download link and no record count: the API keeps neither (FR-8). }}
    <Table as |t|>
      <t.Header>
        <t.Row>
          <t.Head>Person</t.Head>
          <t.Head>Kind</t.Head>
          <t.Head>Admin</t.Head>
          <t.Head>Reason</t.Head>
          <t.Head>Done</t.Head>
        </t.Row>
      </t.Header>
      <t.Body>
        {{#each @requests as |r|}}
          <t.Row data-test-data-request={{r.seq}}>
            <t.Cell class="bd-mono" data-at="title">{{subjectOf r}}</t.Cell>
            <t.Cell data-at="end">{{kindText r}}</t.Cell>
            <t.Cell data-at="meta">{{r.actor.id}}</t.Cell>
            <t.Cell class="bd-muted bd-wrap" data-at="more" data-label="Reason">{{if r.reason r.reason "—"}}</t.Cell>
            <t.Cell class="bd-muted" data-at="sub"><RelativeTime @iso={{r.at}} /></t.Cell>
          </t.Row>
        {{/each}}
      </t.Body>
    </Table>
  </section>
</template>

const DeleteForm: TOC<{ Args: { page: SubjectsPage; onCancel: () => void } }> = <template>
  <div class="bd-trust-box bd-trust-alert" data-test-delete-warning>
    <b class="bd-trust-small">You cannot undo a deletion.</b>
    <p class="bd-trust-small">The events, logs, spans, aliases and consent choices of this person are deleted in {{@page.session.environment}}.</p>
  </div>
  <Form @model={{@page.deleteModel}} @name="subject-delete" @validator={{validateSubjectDelete}} @onSubmit={{@page.doDelete}} class="bd-trust-form" as |f|>
    <f.Field @for="subject" @label="Person to delete" @placeholder="user:42" />
    <f.Field @for="reason" @control="textarea" @label="Reason" />
    <f.Field @for="confirm" @label="Type the person id to confirm" @placeholder={{@page.deleteModel.subject}} />
    <div class="bd-trust-actions">
      <f.Submit class="bd-trust-danger">Delete the data</f.Submit>
      <Button type="button" @variant="outline" {{on "click" @onCancel}}>Cancel</Button>
    </div>
  </Form>
</template>

const ExportForm: TOC<{ Args: { page: SubjectsPage } }> = <template>
  <Form @model={{@page.exportModel}} @name="subject-export" @validator={{validateSubjectExport}} @onSubmit={{@page.doExport}} class="bd-trust-form" as |f|>
    <f.Field @for="subject" @label="Person to export" @placeholder="user:42" />
    <f.Field @for="reason" @control="textarea" @label="Reason" @hint="Optional, for example the ticket of the request. The audit log keeps it." />
    <f.Submit>Export</f.Submit>
  </Form>
  {{#if @page.found}}
    <p data-test-export-summary>{{@page.summary}}</p>
    <pre class="bd-trust-rule" data-test-export>{{@page.exportText}}</pre>
  {{/if}}
</template>

/**
 * GDPR and CCPA requests for one person, as the A-T3 board shows them: New export and New
 * deletion open their form in the inspector. A deletion needs the person id typed again. The
 * subject is an actor id or an anonymous id. An alias links the two.
 */
export default class SubjectsPage extends Component<{
  Args: {
    /** The data requests, newest first, or `null` when the page cannot read them (NFR-1). */
    model: { requests: ObserveAuditEntry[] | null }
    controller: SubjectsController
  }
}> {
  @service declare api: ApiService
  @service declare router: RouterService
  @service declare session: SessionService
  @tracked error = ''
  @tracked found: SubjectExport | null = null
  @tracked deleted = ''
  exportModel = new SubjectRequest()
  deleteModel = new SubjectRequest()

  get exportText(): string {
    return this.found ? JSON.stringify(this.found, null, 2) : ''
  }

  get summary(): string {
    const f = this.found
    if (!f) return ''
    return `${f.ids.join(', ')}: ${f.events.length} events, ${f.consent.length} consent choices, ${f.aliases.length} aliases`
  }

  doExport = async (m: SubjectRequest) => {
    this.error = ''
    try {
      this.found = await this.api.exportSubject(
        this.session.environment,
        m.subject.trim(),
        m.reason.trim(),
      )
      // The export is a new data request: the list reads the audit log again.
      await this.router.refresh('subjects')
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e)
    }
  }

  doDelete = async (m: SubjectRequest) => {
    this.error = ''
    this.deleted = ''
    try {
      await this.api.deleteSubject(this.session.environment, m.subject.trim(), m.reason)
      this.deleted = m.subject.trim()
      this.found = null
      this.deleteModel = new SubjectRequest()
      await this.router.refresh('subjects')
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e)
    }
  }

  <template>
    <ListInspector
      @label={{if (eq @controller.sel "delete") "New deletion" "New export"}}
      @selected={{@controller.sel}}
      @ids={{NO_IDS}}
      @onSelect={{@controller.select}}
      @onClose={{@controller.close}}
    >
      <:list>
        <PageToolbar @title="Data requests" @sub="export or delete the data of one person (GDPR, CCPA) · admin role">
          <Button @variant="outline" @size="sm" aria-pressed={{if (eq @controller.sel "export") "true" "false"}} {{on "click" @controller.newExport}}><span class="bd-phone-hidden">New export</span><span class="bd-phone-only">Export</span></Button>
          <Button @size="sm" aria-pressed={{if (eq @controller.sel "delete") "true" "false"}} {{on "click" @controller.newDeletion}}><span class="bd-phone-hidden">New deletion</span><span class="bd-phone-only">Delete</span></Button>
        </PageToolbar>
        {{#if this.deleted}}
          <Alert class="bd-trust-chain" data-test-deleted as |a|><a.Description>The data of {{this.deleted}} is deleted.</a.Description></Alert>
        {{/if}}
        <p class="bd-muted bd-trust-small bd-trust-chain" data-test-requests-note>
          Each export and each deletion writes an entry in the audit log. Use New export or New deletion for one person.
          <LinkTo @route="audit">Open the audit log</LinkTo>
        </p>
        {{#if @model.requests}}
          <RequestTable @requests={{@model.requests}} />
        {{else if (isList @model.requests)}}
          <p class="bd-muted bd-trust-small bd-trust-chain" data-test-no-data-requests>No data requests in {{this.session.environment}}.</p>
        {{/if}}
      </:list>
      <:pane as |pane Header|>
        {{#if (eq @controller.sel "delete")}}
          <Header @title="Delete the data of one person" />
          <pane.Body class="bd-inspector-body bd-trust-inspector">
            <ErrorAlert @error={{this.error}} data-test-error />
            <DeleteForm @page={{this}} @onCancel={{@controller.close}} />
          </pane.Body>
        {{else}}
          <Header @title="Export the data of one person" />
          <pane.Body class="bd-inspector-body bd-trust-inspector">
            <ErrorAlert @error={{this.error}} data-test-error />
            <ExportForm @page={{this}} />
          </pane.Body>
        {{/if}}
      </:pane>
    </ListInspector>
  </template>
}
