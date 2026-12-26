import type { TOC } from '@ember/component/template-only'
import Component from '@glimmer/component'
import { tracked } from '@glimmer/tracking'
import { concat, hash } from '@ember/helper'
import { LinkTo } from '@ember/routing'
import { service } from '@ember/service'
import type RouterService from '@ember/routing/router-service'
import { Form } from '@ember-formwright/ember'
import type { CodeFile, CodeHostKind, CodeLine } from '@benchdog-ts/core'

import CodeLineDetail from '../components/code-line-detail.gts'
import CodeLink from '../components/code-link.gts'
import KeyHints, { LIST_KEYS } from '../components/key-hints.gts'
import DataGrid from '../components/data-grid.gts'
import ListInspector from '../components/list-inspector.gts'
import Segmented from '../components/segmented.gts'
import type { StoredReleaseCode } from '../code-links.ts'
import { durationText } from '../trace-model.ts'
import type CodeController from '../controllers/code.ts'
import PageToolbar from '../components/page-toolbar.gts'

interface Model {
  files?: CodeFile[]
  file?: string
  service?: string
  lines?: CodeLine[]
  days: number
  code: { releases: StoredReleaseCode[]; codeHosts: Record<string, CodeHostKind> } | null
}

/** With the lines of a file, ↵ opens nothing. */
const LINE_KEYS = LIST_KEYS.filter(k => k.does !== 'opens')

const RANGES = [
  { value: '1', label: '1 day' },
  { value: '7', label: '7 days' },
  { value: '14', label: '14 days' },
]

const fileOf = (f: CodeFile) => f.file
const serviceOf = (f: CodeFile) => f.service
const errors = (f: { errors: number }) => f.errors
const spans = (f: { spans: number }) => f.spans
const logCount = (f: CodeFile) => f.logs
const fileId = (f: CodeFile) => `${f.service}/${f.file}`
const lineOf = (l: CodeLine) => l.line
const fnOf = (l: CodeLine) => l.function
const p95 = (l: CodeLine) => l.p95Ms
const p95Text = (value: unknown) => (Number(value) > 0 ? durationText(Number(value)) : '')
const lineId = (l: CodeLine) => String(l.line)
const fileIds = (files: CodeFile[] | undefined) => (files ?? []).map(fileId)
const lineIds = (lines: CodeLine[] | undefined) => (lines ?? []).map(lineId)
const toneOf =
  <T,>(id: (row: T) => string, selected: string) =>
  (row: T) =>
    selected && id(row) === selected ? 'selected' : undefined
const logsText = (l: CodeLine) =>
  Object.entries(l.logs)
    .map(([level, n]) => `${level} ${n}`)
    .join(' ')

/** A search of the Code page: a file, or `file:line`. A search is not a write: no reason. */
class CodeSearch {
  @tracked target: string
  constructor(target: string) {
    this.target = target
  }
}

const validateCodeSearch = (m: CodeSearch): Record<string, string[]> =>
  m.target.trim() ? {} : { target: ['Type a file, or a file and a line (app/services/payment_service.rb:27).'] }

const LineGrid: TOC<{ Args: { lines: CodeLine[]; line: string; onSelect: (id: string) => void } }> = <template>
  <section class="bd-card bd-flush-grid">
    <DataGrid @label="Lines" @rows={{@lines}} @rowId={{lineId}} @maxRows={{15}} @onRowActivate={{@onSelect}} @rowTone={{toneOf lineId @line}} as |g|>
      {{! The line number: a link that selects the line (FR-1 of the console PRD). }}
      <g.Column @id="line" @at="title" @label="Line" @value={{lineOf}} @sortable={{true}} @align="end" @minSize={{72}}>
        <:cell as |c|><LinkTo @route="code" @query={{hash line=(lineId c.data)}} class="bd-mono" data-test-code-line={{c.data.line}}>{{c.data.line}}</LinkTo></:cell>
      </g.Column>
      <g.Column @id="function" @at="meta" @label="Function" @value={{fnOf}} @sortable={{true}} @flex={{3}} @minSize={{180}} @cellKind="cheap">
        <:cell as |c|><span class="bd-mono">{{c.text}}</span></:cell>
      </g.Column>
      <g.Column @id="spans" @at="fact" @label="Spans" @value={{spans}} @sortable={{true}} @align="end" @minSize={{72}} />
      <g.Column @id="p95" @at="end" @label="p95" @value={{p95}} @format={{p95Text}} @sortable={{true}} @align="end" @minSize={{80}} />
      <g.Column @id="errors" @at="fact" @label="Errors" @value={{errors}} @sortable={{true}} @align="end" @minSize={{72}} />
      <g.Column @id="logs" @label="Logs" @value={{logsText}} @minSize={{120}} />
    </DataGrid>
  </section>
</template>

const Lines: TOC<{ Args: { model: Model; line: string; onSelect: (id: string) => void } }> = <template>
  <h2 class="bd-mono bd-list-heading">{{@model.file}} {{#if @model.service}}<span class="bd-muted">· {{@model.service}}</span>{{/if}}</h2>
  {{#if @model.lines.length}}
    <LineGrid @lines={{@model.lines}} @line={{@line}} @onSelect={{@onSelect}} />
  {{else}}
    <p class="bd-muted bd-list-empty" data-test-code-empty>No spans, errors or logs from this file in the last {{@model.days}} days. Code origin needs SDK 0.7 or later.</p>
  {{/if}}
</template>

const FileGrid: TOC<{ Args: { files: CodeFile[]; controller: CodeController } }> = <template>
  <section class="bd-card bd-flush-grid">
    <DataGrid @label="Files" @rows={{@files}} @rowId={{fileId}} @maxRows={{15}} @onRowActivate={{@controller.select}} @rowTone={{toneOf fileId @controller.sel}} as |g|>
      {{! The file: a link that selects the file (FR-1 of the console PRD). }}
      <g.Column @id="file" @at="title" @label="File" @value={{fileOf}} @sortable={{true}} @flex={{4}} @minSize={{240}}>
        <:cell as |c|><LinkTo @route="code" @query={{hash sel=(fileId c.data)}} class="bd-mono" data-test-code-file={{c.data.file}}>{{c.data.file}}</LinkTo></:cell>
      </g.Column>
      <g.Column @id="service" @at="meta" @label="Service" @value={{serviceOf}} @sortable={{true}} @minSize={{120}} />
      <g.Column @id="errors" @at="fact" @label="Errors" @value={{errors}} @sortable={{true}} @align="end" @minSize={{80}} />
      <g.Column @id="spans" @at="fact" @label="Spans" @value={{spans}} @sortable={{true}} @align="end" @minSize={{80}} />
      <g.Column @id="logs" @at="fact" @label="Logs" @value={{logCount}} @sortable={{true}} @align="end" @minSize={{80}} />
    </DataGrid>
  </section>
</template>

const FileSummary: TOC<{ Args: { file: CodeFile } }> = <template>
  <dl class="bd-kv" data-test-file-summary>
    <dt>Service</dt><dd data-test-file-service>{{@file.service}}</dd>
    <dt>Errors</dt><dd>{{@file.errors}}</dd>
    <dt>Spans</dt><dd>{{@file.spans}}</dd>
    <dt>Logs</dt><dd>{{@file.logs}}</dd>
  </dl>
</template>

/**
 * The Code page (FR-18): from code to telemetry. With no file, the files with telemetry in the
 * range, the most errors first. With a file, each line with telemetry: its spans and p95, its
 * errors and issues, and its logs by level. A selected line shows its newest issue, trace and
 * replay, and the context lines of its newest error. Benchdog never reads the repository (DEC-4).
 */
class CodeView extends Component<{ Args: { model: Model; controller: CodeController } }> {
  @service declare router: RouterService
  form = new CodeSearch(this.args.controller.file ? `${this.args.controller.file}${this.args.controller.line ? `:${this.args.controller.line}` : ''}` : '')

  get selectedFile(): CodeFile | undefined {
    return this.args.model.files?.find(f => fileId(f) === this.args.controller.sel)
  }

  get selected(): CodeLine | undefined {
    const line = Number(this.args.controller.line)
    return this.args.model.lines?.find(l => l.line === line)
  }

  get command() {
    const file = this.args.model.file ?? this.args.controller.file
    if (!file) return 'benchdog code <file>[:<line>]'
    return `benchdog code ${file}${this.selected ? `:${this.selected.line}` : ''}`
  }

  get releaseCode() {
    const stored = this.args.model.code?.releases ?? []
    return stored.find(r => r.service === this.args.model.service) ?? null
  }

  get hosts() {
    return this.args.model.code?.codeHosts ?? {}
  }

  search = (m: CodeSearch) => {
    const match = /^(.*?)(?::(\d+))?$/.exec(m.target.trim())
    this.router.transitionTo('code', { queryParams: { file: match?.[1] ?? '', line: match?.[2] ?? '', sel: '' } })
  }

  setRange = (days: string) => {
    this.args.controller.days = days
  }

  /** Opens the lines of the selected file. */
  openFile = () => {
    const file = this.selectedFile?.file
    if (file) void this.router.transitionTo('code', { queryParams: { file, line: '', sel: '' } })
  }

  selectLine = (id: string) => {
    this.args.controller.line = id
  }

  close = () => {
    if (this.args.model.file) this.args.controller.line = ''
    else this.args.controller.close()
  }

  get fileReleaseCode() {
    const stored = this.args.model.code?.releases ?? []
    return stored.find(r => r.service === this.selectedFile?.service) ?? null
  }

  /** Files: the files of the range. Lines: the lines of the open file, or of the selected file. */
  get mode() {
    return this.args.model.file ? 'lines' : 'files'
  }

  get modes() {
    const off = !this.args.model.file && !this.selectedFile
    return [
      { value: 'files', label: 'Files' },
      { value: 'lines', label: 'Lines', disabled: off },
    ]
  }

  setMode = (mode: string) => {
    const { model } = this.args
    if (mode === 'lines') return this.openFile()
    if (!model.file) return
    // Back to the files, with the open file in the inspector.
    const sel = model.service ? `${model.service}/${model.file}` : ''
    void this.router.transitionTo('code', { queryParams: { file: '', line: '', sel } })
  }

  /** The inspector shows the selected line of the file, or else the selected file. A line has no full page. */
  get pane() {
    const { model, controller } = this.args
    return model.file
      ? { label: 'Line', selected: controller.line, ids: lineIds(model.lines), select: this.selectLine, open: undefined }
      : { label: 'File', selected: controller.sel, ids: fileIds(model.files), select: controller.select, open: this.openFile }
  }

  <template>
    <ListInspector
      @label={{this.pane.label}}
      @selected={{this.pane.selected}}
      @ids={{this.pane.ids}}
      @onSelect={{this.pane.select}}
      @onClose={{this.close}}
      @onOpen={{this.pane.open}}
    >
      <:list>
        <PageToolbar @title="Code" @sub={{concat "spans, errors and logs of a file or a line, last " @model.days " days"}}>
          <Segmented aria-label="Range" @value={{@controller.days}} @options={{RANGES}} @onChange={{this.setRange}} />
        </PageToolbar>
        <div class="bd-filter-bar">
          <Form @model={{this.form}} @name="code-search" @validator={{validateCodeSearch}} @onSubmit={{this.search}} class="bd-filter-form" as |f|>
            <f.Field @for="target" @label="File or line" @placeholder="app/services/payment_service.rb:27" @hint="A path in the repository, or the end of a path." />
            <f.Submit>Show the telemetry</f.Submit>
          </Form>
          <Segmented aria-label="Show" data-test-code-mode @value={{this.mode}} @options={{this.modes}} @onChange={{this.setMode}} />
        </div>
        <p class="bd-muted bd-filter-note">In a terminal: <code class="bd-mono" data-test-code-command>{{this.command}}</code></p>

        {{#if @model.file}}
          <Lines @model={{@model}} @line={{@controller.line}} @onSelect={{this.selectLine}} />
        {{else if @model.files.length}}
          <FileGrid @files={{@model.files}} @controller={{@controller}} />
        {{else}}
          <p class="bd-muted bd-list-empty" data-test-code-empty>No spans, errors or logs with a code origin in the last {{@model.days}} days. Code origin needs SDK 0.7 or later.</p>
        {{/if}}
        <KeyHints @keys={{if @model.file LINE_KEYS LIST_KEYS}} />
      </:list>
      <:pane as |pane Header|>
        {{#if @model.file}}
          {{#if this.selected}}
            <Header>
              <:title><span class="bd-mono">Line {{this.selected.line}}</span> <span class="bd-muted bd-mono">{{this.selected.function}}</span></:title>
            </Header>
            <pane.Body class="bd-inspector-body">
              <CodeLineDetail @file={{@model.file}} @line={{this.selected}} @releaseCode={{this.releaseCode}} @hosts={{this.hosts}} />
            </pane.Body>
          {{else}}
            <Header @title="Line" />
            <pane.Body><p class="bd-muted" data-test-no-selection>This line has no telemetry in the range.</p></pane.Body>
          {{/if}}
        {{else if this.selectedFile}}
          <Header>
            <:title><span class="bd-mono">{{this.selectedFile.file}}</span></:title>
            <:actions>
              <LinkTo @route="code" @query={{hash file=this.selectedFile.file line="" sel=""}} class="bd-button-link">Open the file</LinkTo>
              {{! The repository link and "Open in editor" (FR-15). }}
              <CodeLink @file={{this.selectedFile.file}} @release={{this.fileReleaseCode}} @hosts={{this.hosts}} />
            </:actions>
          </Header>
          <pane.Body class="bd-inspector-body">
            <FileSummary @file={{this.selectedFile}} />
          </pane.Body>
        {{else}}
          <Header @title="File" />
          <pane.Body><p class="bd-muted" data-test-no-selection>This file is not in the list.</p></pane.Body>
        {{/if}}
      </:pane>
    </ListInspector>
  </template>
}

const CodePage: TOC<{ Args: { model: Model; controller: CodeController } }> = <template><CodeView @model={{@model}} @controller={{@controller}} /></template>

export default CodePage
