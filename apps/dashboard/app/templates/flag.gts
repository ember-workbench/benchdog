import Component from '@glimmer/component'
import { array } from '@ember/helper'
import { service } from '@ember/service'
import type RouterService from '@ember/routing/router-service'
import type { AuditEntry, Flag } from '@benchdog-ts/core'
import type { References } from '@benchdog-ts/admin-api'

import FlagEditor from '../components/flag-editor.gts'
import AuditTable from '../components/audit-table.gts'
import CodeReferences from '../components/code-references.gts'
import FlagExposures from '../components/flag-exposures.gts'
import type SessionService from '../services/session.ts'
import type FlagController from '../controllers/flag.ts'
import type { Audience, Exposures } from '../services/api.ts'

interface Signature {
  Args: {
    model: {
      flag: Flag
      etag: string | null
      segments: string[]
      entries: AuditEntry[]
      references: References | null | 'failed'
      audience: Audience | null
      pending: number
      /** The exposures of the flag, or `null` with no Observe store (FR-2, NFR-1). */
      exposures: Exposures | null
      /** The start of the first hour of `exposures`, in Unix seconds. */
      exposureStart: number
    }
    controller: FlagController
  }
}

/**
 * The flag page, with the header and the tabs of the A-R1-Flag board (WI-10 of the console
 * workspace PRD): Targeting, Variations, Schedule, Usage, Code references and History. The Usage
 * tab needs an Observe store (FR-2 of the console API data PRD).
 */
export default class FlagPage extends Component<Signature> {
  @service declare router: RouterService
  @service declare session: SessionService

  /** `Code references · 2`, or no count when the host has no references. */
  get codeLabel() {
    const { references, flag } = this.args.model
    if (!references || references === 'failed') return 'Code references'
    return `Code references · ${references.references[flag.key]?.length ?? 0}`
  }

  /** The flag and its environment. A save loads the flag again, and keeps the editor. */
  get editorKey() {
    return `${this.session.environment}/${this.args.model.flag.key}`
  }

  refresh = () => void this.router.refresh()

  <template>
    {{! A new editor for each flag, so a reason or a result does not go to another flag. }}
    {{#each (array this.editorKey) key="@identity"}}
      <FlagEditor
        @flag={{@model.flag}}
        @etag={{@model.etag}}
        @segments={{@model.segments}}
        @audience={{@model.audience}}
        @onSaved={{this.refresh}}
        @pending={{@model.pending}}
        @codeLabel={{this.codeLabel}}
        @usage={{if @model.exposures true false}}
        @tab={{@controller.tab}}
        @onTabChange={{@controller.setTab}}
      >
        <:usage>
          {{#if @model.exposures}}
            <section class="bd-section">
              <div class="bd-section-header"><h2>Usage</h2></div>
              <FlagExposures
                @flagKey={{@model.flag.key}}
                @exposures={{@model.exposures}}
                @start={{@model.exposureStart}}
                @history={{@model.entries}}
              />
            </section>
          {{/if}}
        </:usage>
        <:code><CodeReferences @flagKey={{@model.flag.key}} @references={{@model.references}} /></:code>
        <:history>
          <section class="bd-section">
            <div class="bd-section-header"><h2>History</h2></div>
            <AuditTable @entries={{@model.entries}} />
          </section>
        </:history>
      </FlagEditor>
    {{/each}}
  </template>
}
