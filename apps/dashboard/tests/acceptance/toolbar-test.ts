import { module, test } from 'qunit'
import { setupApplicationTest } from 'ember-qunit'
import { visit } from '@ember/test-helpers'

import { demoMigrations } from 'benchdog-dashboard/demo-migrate'

import { auditA11y, setupBackend } from '../helpers.ts'
import { shown } from '../looks.ts'

const PAGES = [
  '/',
  '/flags/new-checkout',
  '/new',
  '/segments',
  '/audience',
  '/approvals',
  '/health',
  '/migrations',
  '/migrations/users-email-citext',
  '/events',
  '/experiments',
  '/experiments/new',
  '/issues',
  '/releases',
  '/replays',
  '/traces',
  `/traces/${'0'.repeat(32)}`,
  '/code',
  '/logs',
  '/alerts',
  '/alerts/rules/new',
  '/settings/privacy',
  '/settings/consent',
  '/settings/subjects',
  '/audit',
  '/access/users',
  '/access/roles',
]

/** The height in CSS px: the test container scales the app, and `offsetHeight` does not change. */
const height = (element: HTMLElement) => element.offsetHeight

// The polish of 2026-12-26, step 5: one toolbar, and labels in sentence case (findings 7 and 9).
module('Acceptance | toolbar', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)

  test('each page has one toolbar of 52 px with a title of 16 px', async function (assert) {
    backend().migrations = demoMigrations()
    await backend().seed('development', { key: 'new-checkout', gates: { percentageOfActors: 25 } })
    for (const path of PAGES) {
      await visit(path)
      const bars = [...document.querySelectorAll<HTMLElement>('main .bd-page-toolbar')]
      assert.strictEqual(bars.length, 1, `${path}: one toolbar`)
      assert.strictEqual(height(bars[0]!), 52, `${path}: 52 px`)
      const titles = [...document.querySelectorAll<HTMLElement>('main h1')]
      assert.strictEqual(titles.length, 1, `${path}: one title`)
      assert.true(bars[0]!.contains(titles[0]!), `${path}: the title is in the toolbar`)
      assert.strictEqual(getComputedStyle(titles[0]!).fontSize, '16px', `${path}: 16 px`)
      const main = shown('[data-test-workspace]').getBoundingClientRect()
      const bar = bars[0]!.getBoundingClientRect()
      assert.strictEqual(Math.round(bar.left), Math.round(main.left), `${path}: at the left edge`)
      assert.strictEqual(Math.round(bar.top), Math.round(main.top), `${path}: at the top`)
    }
  })

  test('no label is in capitals, on any page', async function (assert) {
    backend().migrations = demoMigrations()
    await backend().seed('development', { key: 'new-checkout', gates: { percentageOfActors: 25 } })
    for (const path of [...PAGES, '/?sel=new-checkout']) {
      await visit(path)
      const capitals = [...document.querySelectorAll<HTMLElement>('#ember-testing *')]
        .filter(e => getComputedStyle(e).textTransform === 'uppercase')
        .map(e => e.className)
      assert.deepEqual([...new Set(capitals)], [], path)
    }
    for (const label of document.querySelectorAll<HTMLElement>('[data-sidebar="group-label"]')) {
      const { fontSize, letterSpacing } = getComputedStyle(label)
      assert.strictEqual(fontSize, '12px')
      assert.strictEqual(letterSpacing, 'normal')
      assert.true(/^[A-Z][a-z]+$/.test(label.textContent!.trim()), label.textContent!.trim())
    }
  })

  test('Health and Migrations pass the accessibility audit with the toolbar', async function (assert) {
    backend().migrations = demoMigrations()
    await visit('/health')
    await auditA11y(assert)
    await visit('/migrations')
    await auditA11y(assert)
    await visit('/migrations/users-email-citext')
    await auditA11y(assert)
  })
})
