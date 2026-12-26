import type { TOC } from '@ember/component/template-only'
import type { LogRecord } from '@benchdog-ts/core'

import type { DashboardColumn } from './two-line-list.gts'

/** The OTel severity number of a log: the level column sorts on it (ERROR after WARN). */
const severity = (l: LogRecord) => l.severityNumber

/** The tone of a level: `error`, `warn`, or `off` for a level that needs no attention. */
export const toneOfLevel = (level: string) =>
  /^(ERROR|FATAL)/i.test(level) ? 'error' : /^WARN/i.test(level) ? 'warn' : 'off'

/** The name of a level. Only an error (red) and a warning (amber) have a colour. */
export const LogLevel: TOC<{ Args: { level: string } }> = <template>
  <span class="bd-level" data-tone={{toneOfLevel @level}} data-test-log-level>{{@level}}</span>
</template>

/**
 * The level column of a log grid: it shows the name (`severityText`), and sorts on the OTel
 * severity number. Give it the `g` of the grid: `<LevelColumn @g={{g}} />`.
 */
const LevelColumn: TOC<{ Args: { g: { Column: DashboardColumn<LogRecord> } } }> = <template>
  <@g.Column @id="level" @at="meta" @label="Level" @value={{severity}} @sortable={{true}} @minSize={{80}}>
    <:cell as |c|><LogLevel @level={{c.data.severityText}} /></:cell>
  </@g.Column>
</template>

export default LevelColumn
