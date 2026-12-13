import { module, test } from 'qunit'
import { setupRenderingTest } from 'ember-qunit'
import { render, settled } from '@ember/test-helpers'
import { tracked } from '@glimmer/tracking'

import DashboardShell from 'benchdog-dashboard/components/dashboard-shell'
import { navGroups } from 'benchdog-dashboard/navigation'

import { auditA11y } from '../helpers.ts'
import { DashboardShellHarness } from '../harnesses/shell.ts'

const shell = () => new DashboardShellHarness()
const environments = ['development', 'production']
const noop = () => {}
const hrefFor = (route: string) => `#/${route}`

/** Says if the shell is on the page, so a test can take it off and put it back, as a reload does. */
class Page {
  @tracked shown = true
  @tracked phone = false
}

const groups = navGroups({ observe: true, current: 'index', counts: { approvals: 0, issues: 0, migrations: 0 } })

function clearStorage() {
  for (const key of Object.keys(localStorage))
    if (key.startsWith('benchdog.sidebar')) localStorage.removeItem(key)
}

/** Takes the shell off the page and renders it again: what a reload does to its state. */
async function reload(page: Page) {
  page.shown = false
  await settled()
  page.shown = true
  await settled()
}

// Phase 31c, WI-17: the sidebar keeps its rail and its groups, and is a sheet on a phone (FR-20).
module('Integration | dashboard shell', function (hooks) {
  setupRenderingTest(hooks)
  hooks.beforeEach(clearStorage)
  hooks.afterEach(clearStorage)

  const renderShell = async (page: Page) => {
    // A phone is narrower than any breakpoint: the test makes the breakpoint wider than the window.
    await render(
      <template>
        {{#if page.shown}}
          <DashboardShell
            @environment="development"
            @environments={{environments}}
            @userId="joe"
            @role="admin"
            @live={{false}}
            @groups={{groups}}
            @hrefFor={{hrefFor}}
            @onNavigate={{noop}}
            @onEnvironmentChange={{noop}}
            @mobileBreakpoint={{if page.phone 100000 undefined}}
          >
            <h1>Flags</h1>
          </DashboardShell>
        {{/if}}
      </template>,
    )
  }

  test('the rail stays after a reload', async function () {
    const page = new Page()
    await renderShell(page)
    await shell().view().should.equal('expanded')
    await shell().toggleSidebar()
    await reload(page)
    await shell().view().should.equal('rail')
    await shell().toggleSidebar()
    await reload(page)
    await shell().view().should.equal('expanded')
  })

  test('the open state of each group stays after a reload', async function () {
    const page = new Page()
    await renderShell(page)
    await shell().toggleGroup('OBSERVE')
    await shell().toggleGroup('TRUST')
    await reload(page)
    await shell().isGroupOpen('OBSERVE').should.be.false()
    await shell().isGroupOpen('TRUST').should.be.false()
    await shell().isGroupOpen('PRODUCT').should.be.true()
    await shell().toggleGroup('TRUST')
    await reload(page)
    await shell().isGroupOpen('TRUST').should.be.true()
  })

  test('on a phone the sidebar is a sheet that a trigger opens', async function (assert) {
    const page = new Page()
    page.phone = true
    await renderShell(page)
    await shell().view().should.equal('sheet closed')
    await shell().triggerLabel().should.equal('Menu')
    await shell().toggleSidebar()
    await shell().view().should.equal('sheet open')
    await shell()
      .groups()
      .should.eql([
        'RELEASE: Flags, Segments, Audience, Approvals, Health',
        'PRODUCT: Events, Experiments',
        'OBSERVE: Issues, Replays, Traces, Code, Logs, Alerts',
        'TRUST: Privacy, Consent, Data requests, Audit log',
      ])
    await shell().top().should.eql(['environment', 'search'])
    await shell().foot().should.eql(['user'])
    await auditA11y(assert)
  })
})
