import { module, test } from 'qunit'
import { setupApplicationTest } from 'ember-qunit'
import { visit } from '@ember/test-helpers'

import { auditA11y, setupBackend } from '../helpers.ts'
import { DashboardShellHarness } from '../harnesses/shell.ts'

const shell = () => new DashboardShellHarness()

// Phase 31c, WI-12: each dashboard page is in the Joinery AppShell (FR-19).
module('Acceptance | shell', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)

  test('each page is in a fullscreen Joinery AppShell', async function (assert) {
    await visit('/')
    await shell().isFullscreen().should.be.true()
    await shell().sidebarLabel().should.equal('Main')
    await shell().has('main').should.be.true()
    await shell().user().should.equal('A alice admin')
    await shell()
      .navLinks()
      .should.eql([
        'Flags',
        'Segments',
        'Audience',
        'Approvals',
        'Health',
        'Events',
        'Experiments',
        'Issues',
        'Replays',
        'Traces',
        'Code',
        'Logs',
        'Alerts',
        'Privacy',
        'Consent',
        'Data requests',
        'Audit log',
        'Access',
      ])
    await shell().page().heading().should.equal('Flags')
    await auditA11y(assert)
  })

  test('only Main scrolls, and the sidebar stays in place', async function () {
    await backend().seed('development', { key: 'flag-0' })
    // The list pages (Flags, the audit log) scroll their lists in the inspector layout. The page of a flag is long.
    await visit('/flags/flag-0')
    await shell().onlyMainScrolls().should.be.true()
    await shell().scrollMain(400).should.equal(0)
  })

  test('the skip link moves focus to Main', async function () {
    await visit('/')
    await shell().skipLinkLabel().should.equal('Skip to main content')
    await shell().skipToMain()
    await shell().mainHasFocus().should.be.true()
  })

  test('a production environment shows the live banner above the content', async function (assert) {
    await visit('/')
    await shell().liveBanner().should.equal('')
    await shell().selectEnvironment('production')
    await shell().environment().should.equal('production')
    await shell().liveBanner().should.equal('production Live. Changes reach users at once.')
    await auditA11y(assert)
  })

  test('the navigation opens each page', async function () {
    await visit('/')
    await shell().navigate('Segments')
    await shell().page().url().should.equal('/segments')
    await shell().navigate('Replays')
    await shell()
      .page()
      .url()
      .should.match(/^\/replays/)
  })
})
