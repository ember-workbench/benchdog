import Component from '@glimmer/component'
import { tracked } from '@glimmer/tracking'
import { fn } from '@ember/helper'
import { on } from '@ember/modifier'
import type { PlayContext } from '@jig-ts/harnessed'

import ListInspector from 'benchdog-dashboard/components/list-inspector'
import { ListInspectorHarness } from '../harnesses/inspector.ts'

const FLAGS = [
  { key: 'new-checkout', owner: '@checkout', state: 'Rolling 50%' },
  { key: 'search-v2', owner: '@search', state: 'Rolling 10%' },
  { key: 'dark-mode', owner: '@web', state: 'On' },
]
const ids = FLAGS.map(f => f.key)
const TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'targeting', label: 'Targeting' },
]
const eq = (a: unknown, b: unknown) => a === b

/** A list of flags with the selection in the component, as a controller keeps it in `sel`. */
class FlagsDemo extends Component {
  @tracked sel = 'new-checkout'

  select = (key: string) => {
    this.sel = key
  }

  close = () => {
    this.sel = ''
  }

  @tracked tab = 'overview'

  setTab = (tab: string) => {
    this.tab = tab
  }

  get flag() {
    return FLAGS.find(f => f.key === this.sel)
  }

  <template>
    <ListInspector @label="Flag" @selected={{this.sel}} @ids={{ids}} @onSelect={{this.select}} @onClose={{this.close}}>
      <:list>
        <ul class="bd-story-list" role="grid" aria-label="Flags" tabindex="0">
          {{#each FLAGS as |f|}}
            <li role="row" aria-selected={{if (eq f.key this.sel) "true" "false"}}>
              <span role="gridcell">
                {{! eslint-disable-next-line ember/template-no-nested-interactive -- a cell of a grid can have a button; the rule looks at the row only }}
                <button type="button" class="bd-link-button" {{on "click" (fn this.select f.key)}}>{{f.key}}</button>
              </span>
            </li>
          {{/each}}
        </ul>
      </:list>
      <:pane as |pane Header|>
        <Header
          @badge={{this.flag.state}}
          @tone="on"
          @tabs={{TABS}}
          @tab={{this.tab}}
          @onTabChange={{this.setTab}}
        >
          <:title><span class="bd-mono">{{this.flag.key}}</span></:title>
          <:actions><button type="button" class="bd-link-button">Turn off</button></:actions>
          <:tab as |tab|>
            {{#if (eq tab "targeting")}}
              <p data-test-flag-targeting>Rules of {{this.flag.key}}</p>
            {{else}}
              <p data-test-flag-state>{{this.flag.state}} · {{this.flag.owner}}</p>
            {{/if}}
          </:tab>
        </Header>
      </:pane>
    </ListInspector>
  </template>
}

export const story = {
  name: 'Dashboard/List inspector',
  parameters: { order: 16 },
  harness: ListInspectorHarness,
  play: async ({ env }: PlayContext<ListInspectorHarness>) => {
    const view = new ListInspectorHarness(env)
    await view.label().should.equal('Flag')
    await view.title().should.equal('new-checkout')
    await view.textOf('flag-state').should.equal('Rolling 50% · @checkout')
    // FR-11: the header has the badge, the icons, the actions and the tabs.
    await view.badge().should.equal('Rolling 50%')
    await view.headerControls().should.eql(['Close the inspector', 'Turn off'])
    await view.selectTab('Targeting')
    await view.tabs().should.eql(['Overview', '[Targeting]'])
    await view.textOf('flag-targeting').should.equal('Rules of new-checkout')
    await view.selectTab('Overview')
    // Keys (J, K, Esc) and the close are in the integration test: in Jig the pane's exit does not
    // settle, and Jig has its own keys for its stories.
  },
}

// The story has no `@onOpen`: the header shows no "Open" button.
// The inspector measures its own width: below 768 px its pane is a sheet. The story shows a desktop.
export const template = <template><div style="width: 1100px; height: 480px"><FlagsDemo /></div></template>
