import { module, test } from 'qunit'
import { setupApplicationTest } from 'docs-app/tests/helpers'
import { visit } from '@ember/test-helpers'
import { a11yAudit } from 'ember-a11y-testing/test-support'
import { ember } from '@harnessed-ts/ember'

import { GuidePage, GuideSidebar, LiveEvaluator } from '../harnesses/guide.ts'

/**
 * Every guide page, as `<section>/<page>.md`, straight from docs-app/app/templates: a new page
 * is tested as soon as it exists, with no list to edit.
 */
const PAGES = Object.keys(
  import.meta.glob('../../app/templates/**/*.md', { query: '?raw', import: 'default' }),
)
  .map(path => path.replace('../../app/templates/', ''))
  .sort()

module('Acceptance | guide pages', function (hooks) {
  setupApplicationTest(hooks)

  for (const page of PAGES) {
    test(`${page} renders`, async function () {
      await visit(`/${page}`)
      const guide = new GuidePage(ember())
      await guide.ready()
      await guide.error().should.equal(null)
      await guide.title().should.not.equal('')
      // Every section heading links to itself, so it can be shared.
      await guide.unlinkedSections().should.eql([])
      await a11yAudit()
    })
  }

  test('the sidebar lists the sections in order', async function () {
    await visit('/getting-started/introduction.md')
    await new GuidePage(ember()).ready()
    const sidebar = new GuideSidebar(ember())
    await sidebar
      .sections()
      .should.eql([
        'Getting Started',
        'Concepts',
        'Servers',
        'Front Ends',
        'Authz',
        'Operations',
        'Migrate',
        'Observe',
        'More',
      ])
    await sidebar.activePages().should.eql(['Introduction'])
  })

  test('the guide starts at the introduction', async function () {
    await visit('/')
    const guide = new GuidePage(ember())
    await guide.ready()
    await guide.title().should.equal('Introduction')
  })

  test('the live evaluator runs the real core', async function () {
    await visit('/concepts/evaluation.md')
    const evaluator = new LiveEvaluator(ember())
    await evaluator.ready()
    await evaluator.setActor('user:1')
    await evaluator.result().should.include('"gate": "actor"')
    await evaluator.setActor('')
    await evaluator.result().should.include('"gate": "fallthrough"')
  })
})
