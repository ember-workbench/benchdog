import type { TOC } from '@ember/component/template-only'
import type { AuditEntry } from '@benchdog-ts/core'

import RelativeTime from './relative-time.gts'

const Change: TOC<{ Args: { entry: AuditEntry } }> = <template>
  <li>
    <strong>{{@entry.action}}</strong>
    <span class="bd-muted">{{if @entry.actor.name @entry.actor.name @entry.actor.id}} · <RelativeTime @iso={{@entry.at}} />{{#if @entry.reason}} · “{{@entry.reason}}”{{/if}}</span>
  </li>
</template>

/** The changes of a flag or a segment in the audit log: the History tab of an inspector. */
const ChangeHistory: TOC<{ Element: HTMLOListElement; Args: { entries: AuditEntry[] } }> = <template>
  <ol class="bd-change-history" ...attributes>
    {{#each @entries as |e|}}
      <Change @entry={{e}} />
    {{else}}
      <li class="bd-muted">No changes in the audit log.</li>
    {{/each}}
  </ol>
</template>

export default ChangeHistory
