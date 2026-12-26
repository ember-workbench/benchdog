import type { TOC } from '@ember/component/template-only'

import { fullTime, relativeTime, relativeWords } from '../relative-time.ts'

/**
 * A time as its age (FR-13 of the console workspace PRD): `<time>` with the short age (`2 min`),
 * the full time in `title`, and the ISO time in `datetime`.
 *
 *   <RelativeTime @iso={{issue.lastSeen}} />
 *
 * `@words` gives the age in words (`2 min ago`), for a list with room for them.
 */
const RelativeTime: TOC<{ Element: HTMLTimeElement; Args: { iso: string | null | undefined; words?: boolean } }> =
  <template><time class="bd-time" datetime={{@iso}} title={{fullTime @iso}} ...attributes>{{if @words (relativeWords @iso) (relativeTime @iso)}}</time></template>

export default RelativeTime
