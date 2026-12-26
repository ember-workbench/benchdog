import Component from '@glimmer/component'
import { tracked } from '@glimmer/tracking'
import { service } from '@ember/service'
import type RouterService from '@ember/routing/router-service'
import { Form } from '@ember-formwright/ember'
import { Alert } from '@ember-joinery/ember'
import type { CodeHostKind, ReleaseCodeRecord } from '@benchdog-ts/core'

import DataGrid from './data-grid.gts'
import { ReleaseCodeDraft, pathMapLines, validateReleaseCode } from '../observe.ts'
import type ApiService from '../services/api.ts'
import type SessionService from '../services/session.ts'

const release = (r: ReleaseCodeRecord) => r.release
const serviceName = (r: ReleaseCodeRecord) => r.service
const repository = (r: ReleaseCodeRecord) => r.repositoryUrl ?? ''
const commit = (r: ReleaseCodeRecord) => (r.commit ?? '').slice(0, 7)
const maps = (r: ReleaseCodeRecord) => r.pathMaps.map(m => `${m.from} → ${m.to}`).join(', ')
const rowId = (r: ReleaseCodeRecord) => `${r.release}/${r.service}`

interface Signature {
  Element: HTMLElement
  Args: {
    /** The code metadata of each release and service, and the allowed code hosts. */
    code: { releases: ReleaseCodeRecord[]; codeHosts: Record<string, CodeHostKind> }
    /** Called after a save. Default: the route refreshes. */
    onSaved?: () => void | Promise<void>
  }
}

/**
 * The code links of the releases (FR-11): the repository, the commit and the path maps of each
 * service in each release, and the form that sets them. The code links of the traces, the stacks
 * and the logs open the file at this commit.
 */
export default class ReleaseCode extends Component<Signature> {
  @service declare api: ApiService
  @service declare session: SessionService
  @service declare router: RouterService
  @tracked error = ''
  @tracked model = new ReleaseCodeDraft()

  save = async (m: ReleaseCodeDraft) => {
    this.error = ''
    try {
      await this.api.putReleaseCode(
        this.session.environment,
        m.release.trim(),
        {
          service: m.service.trim(),
          ...(m.repositoryUrl.trim() ? { repositoryUrl: m.repositoryUrl.trim() } : {}),
          ...(m.commit.trim() ? { commit: m.commit.trim() } : {}),
          pathMaps: pathMapLines(m.pathMaps) ?? [],
        },
        m.reason,
      )
      this.model = new ReleaseCodeDraft()
      if (this.args.onSaved) await this.args.onSaved()
      else await this.router.refresh()
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e)
    }
  }

  <template>
    <section class="bd-release-code" aria-labelledby="bd-code-links-title" ...attributes>
      <h2 id="bd-code-links-title">Code links</h2>
      <p class="bd-muted">The repository and the commit of each service in a release. A stack frame, a span or a log of the release links to its line at this commit. A path map changes a path of the server into a path of the repository.</p>
      {{#if @code.releases.length}}
        <section class="bd-card">
          <DataGrid @label="Code links" @rows={{@code.releases}} @rowId={{rowId}} as |g|>
            <g.Column @id="release" @at="title" @label="Release" @value={{release}} @sortable={{true}} @minSize={{96}} @cellKind="cheap">
              <:cell as |c|><span class="bd-mono">{{c.text}}</span></:cell>
            </g.Column>
            <g.Column @id="service" @at="end" @label="Service" @value={{serviceName}} @sortable={{true}} @minSize={{120}} />
            <g.Column @id="repository" @at="meta" @label="Repository" @value={{repository}} @sortable={{true}} @flex={{3}} @minSize={{240}} @cellKind="cheap">
              <:cell as |c|><span class="bd-mono">{{c.text}}</span></:cell>
            </g.Column>
            <g.Column @id="commit" @at="sub" @label="Commit" @value={{commit}} @minSize={{96}} @cellKind="cheap">
              <:cell as |c|><span class="bd-mono">{{c.text}}</span></:cell>
            </g.Column>
            <g.Column @id="maps" @label="Path maps" @value={{maps}} @flex={{2}} @minSize={{160}} @cellKind="cheap">
              <:cell as |c|><span class="bd-mono">{{c.text}}</span></:cell>
            </g.Column>
          </DataGrid>
        </section>
      {{else}}
        <p class="bd-muted" data-test-no-code-links>No code links yet. In CI, use benchdog releases set.</p>
      {{/if}}
      {{#if this.error}}
        <Alert @variant="destructive" data-test-error as |a|><a.Description>{{this.error}}</a.Description></Alert>
      {{/if}}
      <section class="bd-card bd-card-padded bd-narrow" aria-label="Set the code links">
        <h3>Set the code links of a service</h3>
        <Form @model={{this.model}} @name="release-code" @validator={{validateReleaseCode}} @onSubmit={{this.save}} as |f|>
          <f.Field @for="release" @label="Release" @placeholder="1.2" @hint="The release that the SDK sends (service.version)." />
          <f.Field @for="service" @label="Service" @placeholder="shop-api" @hint="The service.name of the SDK." />
          <f.Field @for="repositoryUrl" @label="Repository URL" @placeholder="https://github.com/alder/shop" @hint="An https URL. GitHub, GitLab and Bitbucket get line links; the server config can allow more hosts." />
          <f.Field @for="commit" @label="Commit" @placeholder="3f9a2c1" @hint="The commit of the release: 7 to 40 hex digits." />
          <f.Field @for="pathMaps" @control="textarea" @label="Path maps" @hint="One map on each line, as from=to. /app/=api/ changes /app/x.rb into api/x.rb." />
          <f.Field @for="reason" @label="Reason" />
          <f.Submit>Save the code links</f.Submit>
        </Form>
      </section>
    </section>
  </template>
}
