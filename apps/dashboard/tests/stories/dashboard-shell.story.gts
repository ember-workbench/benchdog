import type { PlayContext } from '@jig-ts/harnessed'

import DashboardShell from 'benchdog-dashboard/components/dashboard-shell'
import { navGroups } from 'benchdog-dashboard/navigation'
import { DashboardShellHarness } from '../harnesses/shell.ts'

const environments = ['staging', 'production']
const noop = () => {}
const hrefFor = (route: string) => `#/${route}`
const groups = navGroups({
  observe: true,
  current: 'issues',
  counts: { approvals: 3, issues: 12, migrations: 0 },
  views: [{ label: 'Regressed', query: { state: 'regressed' }, count: 2 }],
})

// FR-19 and FR-20: the frame of each dashboard page, a fullscreen Joinery AppShell, with the
// sidebar in groups by job. FR-10 of the console workspace PRD: the live banner across the shell,
// the environment and "Go to or run…" at the top, and the saved views of the current page. The
// play goes through the badges, a closed group and the rail, and leaves the sidebar as it found it.
export const story = {
  name: 'Dashboard/Shell',
  parameters: { order: 15 },
  harness: DashboardShellHarness,
  play: async ({ env }: PlayContext<DashboardShellHarness>) => {
    const shell = new DashboardShellHarness(env)
    await shell.isFullscreen().should.be.true()
    await shell.sidebarLabel().should.equal('Main')
    await shell.view().should.equal('expanded')
    await shell
      .groups()
      .should.eql([
        'RELEASE: Flags, Segments, Audience, Approvals, Health',
        'PRODUCT: Events, Experiments',
        'OBSERVE: Issues, Replays, Traces, Code, Logs, Alerts',
        'TRUST: Privacy, Consent, Data requests, Audit log',
      ])
    await shell.badges().should.eql(['Approvals 3 (3 pending)', 'Issues 12 (12 new)'])
    await shell.toggleGroup('PRODUCT')
    await shell.isGroupOpen('PRODUCT').should.be.false()
    await shell.toggleGroup('PRODUCT')
    await shell.toggleSidebar()
    await shell.view().should.equal('rail')
    await shell.navLinks().should.include('Replays')
    await shell.toggleSidebar()
    await shell.view().should.equal('expanded')
    await shell.environment().should.equal('production')
    await shell.liveBanner().should.equal('production Protected. Changes go to Approvals first.')
    await shell.bannerSpansShell().should.be.true()
    await shell.top().should.eql(['environment', 'search'])
    await shell.views().should.eql(['Regressed 2'])
    await shell.user().should.equal('J joe Admin')
  },
}

export const template = <template>
  <DashboardShell
    @environment="production"
    @environments={{environments}}
    @userId="joe"
    @role="Admin"
    @live={{true}}
    @liveLine="Protected. Changes go to Approvals first."
    @groups={{groups}}
    @hrefFor={{hrefFor}}
    @onNavigate={{noop}}
    @onEnvironmentChange={{noop}}
  >
    <h1>Issues</h1>
    <p>The content of the page is here. Only this part scrolls.</p>
  </DashboardShell>
</template>
