import type { TOC } from '@ember/component/template-only'
import type { Status } from '@benchdog-ts/migrate'

const LABEL: Record<Status, string> = { active: 'Active', paused: 'Paused', failed: 'Failed' }
const label = (status: Status) => LABEL[status]

/** The status of a migration. `paused` and `failed` have a colour of their own. */
const MigrationStatus: TOC<{ Element: HTMLSpanElement; Args: { status: Status } }> = <template>
  <span class="bd-state bd-migration-status" data-status={{@status}} data-test-status ...attributes>{{label @status}}</span>
</template>

export default MigrationStatus
