import { module, test } from 'qunit'
import { setupRenderingTest } from 'ember-qunit'
import { click, findAll, render, settled } from '@ember/test-helpers'
import { tracked } from '@glimmer/tracking'
import type { CodeFrame } from '@benchdog-ts/core'

import StackView from 'benchdog-dashboard/components/stack-view'

const frame = (name: string): CodeFrame => ({
  function: name,
  file: `app/${name}.ts`,
  line: 2,
  inApp: true,
  context: { start: 1, hit: 2, lines: ['one', 'two'] },
})

class State {
  @tracked frames = [frame('first'), frame('second')]
}

const open = () => findAll('.bd-code').map(e => e.getAttribute('aria-label'))

module('Integration | stack view', function (hooks) {
  setupRenderingTest(hooks)

  test('a click on a frame does not close the cause, and a new stack opens its first frame', async function (assert) {
    const state = new State()
    const causes = [
      { service: 'shop-api', release: '', releaseCode: null, type: 'E', message: 'm', frames: [frame('cause')] },
    ]
    await render(<template>
      <StackView @type="E" @message="m" @frames={{state.frames}} @raw="" @service="web" @release="" @releaseCode={{null}} @causes={{causes}} />
    </template>)
    assert.deepEqual(open(), ['Code of first', 'Code of cause'])
    const buttons = findAll('.bd-frame-code')
    await click(buttons[1]!)
    assert.deepEqual(open(), ['Code of first', 'Code of second', 'Code of cause'])
    await click(buttons[0]!)
    assert.deepEqual(open(), ['Code of second', 'Code of cause'])

    state.frames = [frame('third'), frame('fourth')]
    await settled()
    assert.deepEqual(open(), ['Code of third', 'Code of cause'])
  })
})
