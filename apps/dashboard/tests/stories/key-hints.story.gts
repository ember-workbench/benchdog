import Component from '@glimmer/component'
import type { PlayContext } from '@jig-ts/harnessed'

import KeyHints, { LIST_KEYS } from 'benchdog-dashboard/components/key-hints'
import RelativeTime from 'benchdog-dashboard/components/relative-time'
import { WorkspaceHarness } from '../harnesses/workspace.ts'

/** The times, from the moment the story renders. */
class Times extends Component {
  minutesAgo = new Date(Date.now() - 2 * 60_000 - 5_000).toISOString()
  daysAgo = new Date(Date.now() - 5 * 86_400_000 - 5_000).toISOString()

  <template>
    <p>Last seen <RelativeTime @iso={{this.minutesAgo}} />, first seen <RelativeTime @iso={{this.daysAgo}} />.</p>
  </template>
}

// FR-10 and FR-13 of the console workspace PRD: the key footer of a list page with an inspector,
// and relative times with the full time in the title.
export const story = {
  name: 'Dashboard/Key hints and times',
  parameters: { order: 19 },
  harness: WorkspaceHarness,
  play: async ({ env }: PlayContext<WorkspaceHarness>) => {
    const page = new WorkspaceHarness(env)
    await page.keyHints().should.equal('J K move · ↵ open · Esc close inspector')
    await page.times().should.eql(['2 min (title)', '5 d (title)'])
  },
}

export const template = <template>
  <div data-test-workspace style="width: 900px">
    <Times />
    <KeyHints @keys={{LIST_KEYS}} />
  </div>
</template>
