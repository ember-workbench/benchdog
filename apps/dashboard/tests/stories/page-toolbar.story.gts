import type { PlayContext } from '@jig-ts/harnessed'

import PageToolbar from 'benchdog-dashboard/components/page-toolbar'
import { WorkspaceHarness } from '../harnesses/workspace.ts'

// FR-10 of the console workspace PRD: the one-line header of a page, with its title, a short sub
// text and the actions at the right.
export const story = {
  name: 'Dashboard/Page toolbar',
  parameters: { order: 17 },
  harness: WorkspaceHarness,
  play: async ({ env }: PlayContext<WorkspaceHarness>) => {
    const page = new WorkspaceHarness(env)
    await page.toolbarTitle().should.equal('Flags')
    await page.toolbarSub().should.equal('· 38 in production')
    await page.toolbarActions().should.eql(['New flag'])
  },
}

export const template = <template>
  <div data-test-workspace style="width: 900px">
    <PageToolbar @title="Flags" @sub="38 in production">
      <button type="button" class="jn-button">New flag</button>
    </PageToolbar>
  </div>
</template>
