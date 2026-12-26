import type { TOC } from '@ember/component/template-only'

import type { Issue } from '../services/api.ts'

const LABELS: Record<Issue['state'], string> = {
  open: 'Open',
  regressed: 'Regressed',
  resolved: 'Resolved',
  ignored: 'Ignored',
}

export const issueStateLabel = (state: Issue['state']) => LABELS[state]

/**
 * The tone of an issue state: red (`error`) for an open issue, amber (`warn`) for a regressed one
 * and grey (`off`) for an issue that needs no work. Green means "on", so no issue has it.
 */
export const issueTone = (state: Issue['state']) =>
  state === 'open' ? 'error' : state === 'regressed' ? 'warn' : 'off'

/** The state of an issue: a dot in its tone, and the word. With `@dot`, only the dot shows. */
const IssueState: TOC<{ Element: HTMLSpanElement; Args: { state: Issue['state']; dot?: boolean } }> = <template>
  <span class="bd-issue-state-mark" data-tone={{issueTone @state}} data-test-issue-state={{@state}} ...attributes>
    <i aria-hidden="true" data-test-issue-state-dot></i><span class={{if @dot "bd-visually-hidden"}}>{{issueStateLabel @state}}</span>
  </span>
</template>

export default IssueState
