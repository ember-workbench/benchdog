import Component from '@glimmer/component'
import { tracked } from '@glimmer/tracking'
import { on } from '@ember/modifier'
import { Input } from '@ember-joinery/ember'

import DataGrid from './data-grid.gts'
import TraceLinkCell from './trace-link-cell.gts'
import Segmented from './segmented.gts'
import { currentIndex, rowTone } from '../replay-panels.ts'
import type { PanelArgs } from '../replay-panels.ts'
import { clockText } from '../replay-index.ts'
import type { ReplayRow } from '../replay-index.ts'

const KINDS = [
  { value: 'all', label: 'All' },
  { value: 'clicks', label: 'Clicks' },
  { value: 'pages', label: 'Pages' },
  { value: 'state', label: 'State' },
  { value: 'flags', label: 'Flags' },
]

const KIND_OF: Record<string, (r: ReplayRow) => boolean> = {
  all: () => true,
  clicks: r => r.kind === 'click' || r.kind === 'input' || r.kind === 'signal',
  pages: r => r.kind === 'navigation' || r.kind === 'visibility',
  state: r => r.kind === 'state',
  flags: r => r.kind === 'flag',
}

const time = (r: ReplayRow) => r.time
const clock = (v: unknown) => clockText(Number(v))
const text = (r: ReplayRow) => r.text
const trace = (r: ReplayRow) => r.traceId ?? ''

const rowId = (r: ReplayRow) => r.id
const isError = (r: ReplayRow) => r.kind === 'error'

/** The Activity tab (FR-6): one list of all events, with a text search and kind filters. */
export default class ReplayActivity extends Component<{ Args: PanelArgs }> {
  @tracked query = ''
  @tracked kind = 'all'

  get rows(): ReplayRow[] {
    const q = this.query.trim().toLowerCase()
    const keep = KIND_OF[this.kind] ?? KIND_OF.all!
    return this.args.clock.index.activity.filter(
      r => keep(r) && (!q || r.text.toLowerCase().includes(q)),
    )
  }

  get tone() {
    return rowTone(this.rows, this.args.clock.time, this.args.selected)
  }

  get follow() {
    return this.args.follow ? currentIndex(this.rows, this.args.clock.time) : null
  }

  search = (event: Event) => (this.query = (event.target as HTMLInputElement).value)
  setKind = (kind: string) => (this.kind = kind)
  activate = (id: string) => {
    const row = this.rows.find(r => r.id === id)
    if (row) this.args.onSelect(row)
  }

  <template>
    <div class="bd-inspector-tools">
      <Input type="search" placeholder="Search activity" aria-label="Search activity" value={{this.query}} {{on "input" this.search}} />
      <Segmented aria-label="Kinds" @value={{this.kind}} @options={{KINDS}} @onChange={{this.setKind}} />
    </div>
    {{#if this.rows.length}}
      <DataGrid
        @label="Activity"
        @rows={{this.rows}}
        @rowId={{rowId}}
        @maxRows={{14}}
        @fill={{true}}
        @rowTone={{this.tone}}
        @followIndex={{this.follow}}
        @onRowActivate={{this.activate}}
        @onUserScroll={{@onUserScroll}}
        as |g|
      >
        <g.Column @id="time" @label="Time" @value={{time}} @format={{clock}} @minSize={{96}} @cellKind="cheap">
          <:cell as |c|><span class="bd-mono">{{c.text}}</span></:cell>
        </g.Column>
        <g.Column @id="event" @label="Event" @value={{text}} @flex={{4}} @minSize={{200}}>
          <:cell as |c|>
            {{#if (isError c.data)}}<span class="bd-activity-error" data-test-activity-error>{{c.text}}</span>{{else}}{{c.text}}{{/if}}
          </:cell>
        </g.Column>
        <g.Column @id="trace" @label="Trace" @value={{trace}} @minSize={{124}}>
          <:cell as |c|><TraceLinkCell @row={{c.data}} /></:cell>
        </g.Column>
      </DataGrid>
    {{else}}
      <p class="bd-inspector-note" data-test-empty>No activity matches.</p>
    {{/if}}
  </template>
}
