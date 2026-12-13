import Component from '@glimmer/component'
import { tracked } from '@glimmer/tracking'
import type { PlayContext } from '@jig-ts/harnessed'

import QueryBar from 'benchdog-dashboard/components/query-bar'
import { WorkspaceHarness } from '../harnesses/workspace.ts'

const ROWS = [
  { key: 'new-checkout', state: 'rolling' },
  { key: 'search-v2', state: 'rolling' },
  { key: 'dark-mode', state: 'on' },
  { key: 'legacy-export', state: 'off' },
]

/** The query and the chip in the component, as a controller keeps them in its query parameters. */
class FlagsDemo extends Component {
  @tracked query = ''
  @tracked chip = 'rolling'

  get chips() {
    return [
      { id: 'rolling', label: 'Rolling out' },
      { id: 'on', label: 'On' },
      { id: 'off', label: 'Off' },
    ].map(c => ({ ...c, count: ROWS.filter(r => r.state === c.id).length }))
  }

  get rows() {
    return ROWS.filter(r => (!this.chip || r.state === this.chip) && r.key.includes(this.query))
  }

  setQuery = (query: string) => {
    this.query = query
  }

  setChip = (chip: string) => {
    this.chip = chip
  }

  <template>
    <QueryBar
      @label="Filter flags"
      @placeholder="Key"
      @query={{this.query}}
      @onQuery={{this.setQuery}}
      @chips={{this.chips}}
      @active={{this.chip}}
      @onChip={{this.setChip}}
    />
    <ul aria-label="Flags">
      {{#each this.rows as |row|}}<li class="bd-mono" data-test-row>{{row.key}}</li>{{/each}}
    </ul>
  </template>
}

// FR-12 of the console workspace PRD: a text query and filter chips with counts. The page keeps
// the state and filters its rows in the browser.
export const story = {
  name: 'Dashboard/Query bar',
  parameters: { order: 18 },
  harness: WorkspaceHarness,
  play: async ({ env }: PlayContext<WorkspaceHarness>) => {
    const page = new WorkspaceHarness(env)
    await page.chips().should.eql(['[Rolling out · 2]', 'On · 1', 'Off · 1'])
    await page.type('search')
    await page.query().should.equal('search')
    await page.chip('On · 1')
    await page.chips().should.eql(['Rolling out · 2', '[On · 1]', 'Off · 1'])
    await page.type('')
    await page.chip('On · 1')
    await page.chip('Rolling out · 2')
  },
}

export const template = <template><div data-test-workspace style="width: 900px"><FlagsDemo /></div></template>
