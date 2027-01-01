import { module, test } from 'qunit'
import { setupRenderingTest } from 'ember-qunit'
import { render } from '@ember/test-helpers'
import type { StoryContext, StoryModule } from '@jig-ts/core'

import * as canVisitStory from 'test-app/stories/authz-can-visit.story'
import * as memberListStory from 'test-app/stories/authz-member-list.story'

// Runs each Jig story as Jig does: setup, render, then play. So the stories stay true.
module('Integration | Authz Jig stories', function (hooks) {
  setupRenderingTest(hooks)

  for (const mod of [memberListStory, canVisitStory] as unknown as StoryModule[]) {
    test(`${mod.story.name}: setup, render and play`, async function (assert) {
      const context = {
        name: mod.story.name,
        args: {},
        owner: this.owner,
        element: (this as unknown as { element: HTMLElement }).element,
      } satisfies StoryContext
      const setups = [mod.story.setup ?? []].flat()
      for (const setup of setups) await setup(context)
      await render(mod.template as never)
      await (mod.story.play as (c: StoryContext) => Promise<void>)(context)
      assert.ok(true, 'the play function passed')
    })
  }
})
