import { module, test } from 'qunit'
import { setupRenderingTest } from 'ember-qunit'
import { render, settled } from '@ember/test-helpers'
import { tracked } from '@glimmer/tracking'
import { ember } from '@harnessed-ts/ember'

import ListInspector from 'benchdog-dashboard/components/list-inspector'

import { ListInspectorHarness } from '../harnesses/inspector.ts'

const inspector = () => new ListInspectorHarness(ember())
const IDS = ['a', 'b', 'c']

class State {
  @tracked sel = 'a'
  opened = 0
  select = (id: string) => (this.sel = id)
  close = () => (this.sel = '')
  open = () => (this.opened += 1)
}

// The console workspace PRD, FR-1 and FR-3: ListInspector alone.
module('Integration | ListInspector', function (hooks) {
  setupRenderingTest(hooks)

  test('shows the selected row, moves with J and K, closes with Esc, and opens with Enter', async function (assert) {
    const state = new State()
    await render(
      <template>
        <ListInspector
          @label="Row"
          @selected={{state.sel}}
          @ids={{IDS}}
          @onSelect={{state.select}}
          @onClose={{state.close}}
          @onOpen={{state.open}}
        >
          <:list><div role="grid" aria-label="Rows" tabindex="0">rows</div></:list>
          <:pane as |pane|>
            <pane.Header><pane.Title>Row {{state.sel}}</pane.Title></pane.Header>
          </:pane>
        </ListInspector>
      </template>,
    )
    await inspector().label().should.equal('Row')
    await inspector().title().should.equal('Row a')
    await inspector().press('J')
    await inspector().title().should.equal('Row b')
    await inspector().press('K')
    await inspector().title().should.equal('Row a')
    await inspector().press('K')
    await inspector().title().should.equal('Row a')
    await inspector().press('Enter')
    assert.strictEqual(state.opened, 1, 'Enter in the pane opens the full page')
    await inspector().press('Escape')
    await settled()
    await inspector().isOpen().should.be.false()
  })
})
