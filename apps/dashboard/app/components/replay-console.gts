import Component from '@glimmer/component'
import type { TOC } from '@ember/component/template-only'
import { tracked } from '@glimmer/tracking'
import { on } from '@ember/modifier'
import { Input } from '@ember-joinery/ember'

import DataGrid from './data-grid.gts'
import JsonTree from './json-tree.gts'
import Segmented from './segmented.gts'
import { currentIndex, rowTone } from '../replay-panels.ts'
import type { PanelArgs } from '../replay-panels.ts'
import { clockText } from '../replay-index.ts'
import type { ConsoleRecord, ReplayRow } from '../replay-index.ts'

const record = (r: ReplayRow) => r.payload as ConsoleRecord

/** The source of a console record: the last part of the first frame of its trace. */
export const consoleSource = (r: ReplayRow) => {
  const frame = record(r).trace[0] ?? ''
  const m = /([^/( ]+:\d+:\d+)\)?$/.exec(frame)
  return m ? m[1]! : frame
}

const time = (r: ReplayRow) => r.time
const clock = (v: unknown) => clockText(Number(v))
const level = (r: ReplayRow) => record(r).level
const text = (r: ReplayRow) => r.text

const rowId = (r: ReplayRow) => r.id

const LEVELS: Record<string, (level: string) => boolean> = {
  all: () => true,
  error: l => l === 'error' || l === 'assert',
  warn: l => l === 'warn',
  info: l => l === 'info',
  log: l => l === 'log' || l === 'debug' || l === 'trace',
}

/** The JSON values of the arguments of a console record, for the tree. */
const values = (r: ReplayRow): unknown[] =>
  record(r).payload.map(arg => {
    try {
      return JSON.parse(arg) as unknown
    } catch {
      return arg
    }
  })

const ConsoleGrid: TOC<{ Args: { panel: ReplayConsole; onUserScroll: PanelArgs['onUserScroll'] } }> = <template>
  <DataGrid
    @label="Console"
    @rows={{@panel.rows}}
    @rowId={{rowId}}
    @maxRows={{12}}
    @fill={{true}}
    @rowTone={{@panel.tone}}
    @followIndex={{@panel.follow}}
    @onRowActivate={{@panel.activate}}
    @onUserScroll={{@onUserScroll}}
    as |g|
  >
    <g.Column @id="time" @label="Time" @value={{time}} @format={{clock}} @minSize={{96}} @cellKind="cheap">
      <:cell as |c|><span class="bd-mono">{{c.text}}</span></:cell>
    </g.Column>
    <g.Column @id="level" @label="Level" @value={{level}} @minSize={{64}} />
    <g.Column @id="message" @label="Message" @value={{text}} @flex={{4}} @minSize={{200}} @cellKind="cheap">
      <:cell as |c|><span class="bd-mono">{{c.text}}</span></:cell>
    </g.Column>
    <g.Column @id="source" @label="Source" @value={{consoleSource}} @minSize={{120}} />
  </DataGrid>
</template>

/**
 * The Console tab (FR-7): the level, the time, the message and the source of each record, with
 * level filters and counts and a text filter. The selected record shows each argument as a tree
 * to depth 4, and its stack. The text is user data: it shows as text, never as HTML.
 */
export default class ReplayConsole extends Component<{ Args: PanelArgs }> {
  @tracked query = ''
  @tracked level = 'all'

  get all() {
    return this.args.clock.index.console
  }

  get levels() {
    const count = (key: string) => this.all.filter(r => LEVELS[key]!(record(r).level)).length
    return [
      { value: 'all', label: 'All' },
      { value: 'error', label: `Errors ${count('error')}` },
      { value: 'warn', label: `Warnings ${count('warn')}` },
      { value: 'info', label: `Info ${count('info')}` },
      { value: 'log', label: `Logs ${count('log')}` },
    ]
  }

  get rows(): ReplayRow[] {
    const q = this.query.trim().toLowerCase()
    const keep = LEVELS[this.level] ?? LEVELS.all!
    return this.all.filter(r => keep(record(r).level) && (!q || r.text.toLowerCase().includes(q)))
  }

  get tone() {
    return rowTone(this.rows, this.args.clock.time, this.args.selected)
  }

  get follow() {
    return this.args.follow ? currentIndex(this.rows, this.args.clock.time) : null
  }

  get chosen() {
    return this.all.find(r => r.id === this.args.selected)
  }

  get chosenValues() {
    return this.chosen ? values(this.chosen) : []
  }

  get chosenTrace() {
    return this.chosen ? record(this.chosen).trace : []
  }

  get empty() {
    return !this.args.clock.index.hasBenchdogEvents && this.all.length === 0
  }

  search = (event: Event) => (this.query = (event.target as HTMLInputElement).value)
  setLevel = (level: string) => (this.level = level)
  activate = (id: string) => {
    const row = this.rows.find(r => r.id === id)
    if (row) this.args.onSelect(row)
  }

  <template>
    {{#if this.empty}}
      <p class="bd-inspector-note" data-test-empty>This replay was recorded by an SDK before 0.6. It has no console or network data.</p>
    {{else}}
      <div class="bd-inspector-tools">
        <Input type="search" placeholder="Filter messages" aria-label="Filter messages" value={{this.query}} {{on "input" this.search}} />
        <Segmented aria-label="Levels" @value={{this.level}} @options={{this.levels}} @onChange={{this.setLevel}} />
      </div>
      {{#if this.rows.length}}
        <ConsoleGrid @panel={{this}} @onUserScroll={{@onUserScroll}} />
      {{else}}
        <p class="bd-inspector-note" data-test-empty>No console message matches.</p>
      {{/if}}
      {{#if this.chosen}}
        <section class="bd-inspector-detail" aria-label="Console message" data-test-console-detail>
          {{#each this.chosenValues as |value|}}
            <JsonTree @value={{value}} />
          {{/each}}
          {{#if this.chosenTrace.length}}
            <h2 class="bd-inspector-head">Stack</h2>
            <pre class="bd-stack">{{#each this.chosenTrace as |line|}}{{line}}
{{/each}}</pre>
          {{/if}}
        </section>
      {{/if}}
      <p class="bd-inspector-note">The page redacts each message with the Observe rules before it leaves the browser. Objects stop at depth 4, and each argument stops at 5,000 characters.</p>
    {{/if}}
  </template>
}
