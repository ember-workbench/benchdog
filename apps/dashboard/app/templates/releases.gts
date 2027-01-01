import Component from '@glimmer/component'
import type { TOC } from '@ember/component/template-only'
import { cached, tracked } from '@glimmer/tracking'
import { hash } from '@ember/helper'
import { on } from '@ember/modifier'
import { waitForPromise } from '@ember/test-waiters'
import { LinkTo } from '@ember/routing'
import { service } from '@ember/service'
import type RouterService from '@ember/routing/router-service'
import { Form } from '@ember-formwright/ember'
import { Alert } from '@ember-joinery/ember'
import type { CodeHostKind, ReleaseCodeRecord, SourceMapRelease } from '@benchdog-ts/core'

import DataGrid from '../components/data-grid.gts'
import ListInspector from '../components/list-inspector.gts'
import ReleaseCode from '../components/release-code.gts'
import { NEW } from '../controllers/releases.ts'
import type ReleasesController from '../controllers/releases.ts'
import { SourceMapDraft, validateSourceMap } from '../observe.ts'
import type ApiService from '../services/api.ts'
import type SessionService from '../services/session.ts'
import PageToolbar from '../components/page-toolbar.gts'
import RelativeTime from '../components/relative-time.gts'
import type { Issue } from '../services/api.ts'
import ErrorAlert from '../components/error-alert.gts'

const fileCount = (r: SourceMapRelease) => r.files.length
const uploaded = (r: SourceMapRelease) => r.uploadedAt
const releaseId = (r: SourceMapRelease) => r.release
const ids = (releases: SourceMapRelease[] | null) => (releases ?? []).map(releaseId)
const find = (releases: SourceMapRelease[] | null, id: string) => releases?.find(r => r.release === id)
const eq = (a: unknown, b: unknown) => a === b
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
const RELEASE_TABS = [
  { id: 'files', label: 'Files' },
  { id: 'upload', label: 'Upload' },
]

/** The issues first seen in each release: the first release of an issue is its new release. */
const newIssues = (issues: Issue[]) => {
  const counts = new Map<string, number>()
  for (const issue of issues) {
    const first = issue.releases[0]?.release
    if (first) counts.set(first, (counts.get(first) ?? 0) + 1)
  }
  return (r: SourceMapRelease) => counts.get(r.release) ?? 0
}

/** Reads the picked .js.map file into the Source map field (console WI-11). */
const readFile = (draft: SourceMapDraft) => (event: Event) => {
  const file = (event.target as HTMLInputElement).files?.[0]
  if (file) void waitForPromise(file.text().then(text => (draft.map = text)))
}
/** `selected` for the row of the release in the inspector. */
const toneOf = (selected: string) => (r: SourceMapRelease) => (r.release === selected ? 'selected' : undefined)

/** The upload form of the inspector: for a new release, or for the selected one. */
const UploadForm: TOC<{ Args: { draft: SourceMapDraft; onSubmit: (m: SourceMapDraft) => Promise<void> } }> = <template>
  <Form @model={{@draft}} @name="source-map" @validator={{validateSourceMap}} @onSubmit={{@onSubmit}} as |f|>
    <f.Field @for="release" @label="Release" @placeholder="1.4.2" @hint="The release that the RUM sends (service.version)." />
    <f.Field @for="file" @label="File" @placeholder="assets/app-3f9a2c1d.js" @hint="The path of the minified file on the site, with no host." />
    <label class="bd-file-field">
      <span>Source map file</span>
      <input type="file" accept=".map,application/json" {{on "change" (readFile @draft)}} data-test-source-map-file />
    </label>
    <f.Field @for="map" @control="textarea" @label="Source map" @hint="Pick the .js.map file, or paste it." />
    <f.Field @for="reason" @label="Reason" />
    <f.Submit>Upload the source map</f.Submit>
  </Form>
</template>

interface Model {
  releases: SourceMapRelease[] | null
  code: { releases: ReleaseCodeRecord[]; codeHosts: Record<string, CodeHostKind> } | null
  issues: Issue[]
}

const Upload: TOC<{ Args: { page: ReleasesPage } }> = <template>
  <ErrorAlert @error={{@page.error}} data-test-error />
  <section aria-label="Upload a source map" data-test-source-map-form>
    <UploadForm @draft={{@page.draft}} @onSubmit={{@page.upload}} />
  </section>
</template>

const ReleaseGrid: TOC<{ Args: { page: ReleasesPage; releases: SourceMapRelease[]; controller: ReleasesController } }> = <template>
  <section class="bd-card bd-release-list">
    <DataGrid
      @label="Releases"
      @rows={{@releases}}
      @rowId={{releaseId}}
      @onRowActivate={{@controller.select}}
      @rowTone={{@page.rowTone}}
      as |g|
    >
      <g.Column @id="release" @at="title" @label="Release" @value={{releaseId}} @sortable={{true}} @flex={{2}} @minSize={{112}}>
        <:cell as |c|><LinkTo @route="releases" @query={{hash sel=c.data.release}} class="bd-mono">{{c.text}}</LinkTo></:cell>
      </g.Column>
      <g.Column @id="files" @at="fact" @label="Files" @value={{fileCount}} @sortable={{true}} @align="end" @minSize={{80}}>
        <:cell as |c|><span class="bd-mono" data-test-release-files-row={{c.data.release}}>{{c.text}}</span></:cell>
      </g.Column>
      <g.Column @id="uploaded" @at="end" @label="Uploaded" @value={{uploaded}} @sortable={{true}} @minSize={{112}}>
        <:cell as |c|><RelativeTime @iso={{c.data.uploadedAt}} /></:cell>
      </g.Column>
      <g.Column @id="issues" @at="sub" @label="Issues" @value={{@page.newIssues}} @sortable={{true}} @minSize={{112}}>
        <:cell as |c|>
          <span class="bd-signal" data-tone={{if c.value "error"}} data-test-release-issues-row={{c.data.release}}>{{c.text}} new</span>
        </:cell>
      </g.Column>
    </DataGrid>
  </section>
</template>

const ReleaseFiles: TOC<{ Args: { release: SourceMapRelease } }> = <template>
  <p class="bd-muted bd-inspector-sub">{{plural @release.files.length "source map"}} · uploaded <RelativeTime @iso={{@release.uploadedAt}} /></p>
  <ul class="bd-release-files bd-mono" data-test-release-files>
    {{#each @release.files as |file|}}<li>{{file}}</li> {{/each}}
  </ul>
</template>

const NoStore: TOC<{ Args: object }> = <template>
  <Alert data-test-no-sourcemaps as |a|>
    <a.Title>This backend does not keep source maps</a.Title>
    <a.Description>Give createAdminApi a sourceMaps store (see the guide, Observe).</a.Description>
  </Alert>
</template>

const ReleaseList: TOC<{ Args: { page: ReleasesPage; releases: SourceMapRelease[] | null; controller: ReleasesController } }> = <template>
  {{#if @releases.length}}
    <ReleaseGrid @page={{@page}} @releases={{@releases}} @controller={{@controller}} />
  {{else}}
    <p class="bd-muted" data-test-no-releases>No source maps yet.</p>
  {{/if}}
</template>

export default class ReleasesPage extends Component<{ Args: { model: Model; controller: ReleasesController } }> {
  @service declare api: ApiService
  @service declare session: SessionService
  @service declare router: RouterService
  @tracked error = ''
  /** One more after each upload, so the form starts empty again. */
  @tracked uploads = 0
  #draft: { key: string; draft: SourceMapDraft } | undefined

  /** The draft of the upload form: the selected release is in it. A new selection starts a new draft. */
  get draft() {
    const sel = this.args.controller.sel
    const key = `${sel} ${this.uploads}`
    if (this.#draft?.key !== key) {
      const draft = new SourceMapDraft()
      if (sel !== NEW) draft.release = sel
      // eslint-disable-next-line ember/no-side-effects -- only this getter reads the field: it is a cache
      this.#draft = { key, draft }
    }
    return this.#draft.draft
  }

  @cached
  get newIssues() {
    return newIssues(this.args.model.issues)
  }

  @cached
  get rowTone() {
    return toneOf(this.args.controller.sel)
  }

  /** `false` when the backend keeps no source maps. An empty list is still a store. */
  get hasStore() {
    return this.args.model.releases !== null
  }

  upload = async (m: SourceMapDraft) => {
    this.error = ''
    try {
      await this.api.putSourceMap(this.session.environment, m.release.trim(), m.file.trim(), m.map, m.reason)
      this.uploads++
      this.args.controller.select(m.release.trim())
      await this.router.refresh()
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e)
    }
  }

  <template>
    <ListInspector
      @label="Release"
      @selected={{@controller.sel}}
      @ids={{ids @model.releases}}
      @onSelect={{@controller.select}}
      @onClose={{@controller.close}}
    >
      <:list>
        <PageToolbar @title="Releases and source maps">
          <:crumb><LinkTo @route="issues">Issues</LinkTo></:crumb>
          <:default>
            {{#if this.hasStore}}
              <LinkTo @route="releases" @query={{hash sel=NEW}} class="bd-button-link bd-button-primary" data-test-upload-source-map><span class="bd-phone-hidden">Upload a source map</span><span class="bd-phone-only">Upload</span></LinkTo>
            {{/if}}
          </:default>
        </PageToolbar>
        <p class="bd-muted bd-page-note">The issue pages show the original files, lines and names. In CI, use <span class="bd-mono">benchdog sourcemaps upload</span>. The code links of each release are under the source maps.</p>
        {{#if this.hasStore}}
          <ReleaseList @page={{this}} @releases={{@model.releases}} @controller={{@controller}} />
        {{else}}
          <NoStore />
        {{/if}}
        {{#if @model.code}}
          <ReleaseCode @code={{@model.code}} />
        {{/if}}
      </:list>
      <:pane as |pane Header|>
        {{#if (eq @controller.sel NEW)}}
          <Header @title="Upload a source map" />
          <pane.Body class="bd-inspector-body">
            <Upload @page={{this}} />
          </pane.Body>
        {{else}}
          {{#let (find @model.releases @controller.sel) as |release|}}
            {{#if release}}
              <Header @tabs={{RELEASE_TABS}} @tab={{@controller.tab}} @onTabChange={{@controller.setTab}}>
                <:title>Release <span class="bd-mono">{{release.release}}</span></:title>
                <:tab as |tab|>
                  {{#if (eq tab "upload")}}
                    <Upload @page={{this}} />
                  {{else}}
                    <ReleaseFiles @release={{release}} />
                  {{/if}}
                </:tab>
              </Header>
            {{else}}
              <Header @title="Release" />
              <pane.Body><p class="bd-muted" data-test-no-selection>This release has no source maps.</p></pane.Body>
            {{/if}}
          {{/let}}
        {{/if}}
      </:pane>
    </ListInspector>
  </template>
}
