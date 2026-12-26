import { module, test } from 'qunit'
import { setupApplicationTest } from 'ember-qunit'
import { fillIn, findAll, visit } from '@ember/test-helpers'

import type ApiService from 'benchdog-dashboard/services/api'

import { setupBackend } from '../helpers.ts'

const KEYS = ['benchdog.editor', 'benchdog.root']

module('Acceptance | code references', function (hooks) {
  setupApplicationTest(hooks)
  const backend = setupBackend(hooks)

  hooks.beforeEach(async function () {
    KEYS.forEach(k => localStorage.removeItem(k))
    await backend().seed('development', { key: 'new-checkout' })
    await backend().seed('development', { key: 'old-search' })
    backend().references = {
      root: '/srv/app',
      generatedAt: '2026-12-01T12:00:00.000Z',
      references: {
        'new-checkout': [
          {
            file: 'app/checkout.ts',
            line: 12,
            text: "if (flags.enabled('new-checkout', actor)) {",
          },
          { file: 'app/checkout.ts', line: 40, text: "track('new-checkout')" },
          { file: 'app/views/cart.gts', line: 3, text: '{{#if (enabled "new-checkout")}}' },
        ],
        'old-search': [],
      },
    }
  })

  hooks.afterEach(function () {
    KEYS.forEach(k => localStorage.removeItem(k))
  })

  test('shows each reference, grouped by file, with a VS Code link', async function (assert) {
    await visit('/flags/new-checkout')
    assert.dom('[data-test-ref-count]').hasText('3 references in 2 files')
    assert.deepEqual(
      findAll('[data-test-ref-file]').map(e => e.getAttribute('data-test-ref-file')),
      ['app/checkout.ts', 'app/views/cart.gts'],
    )
    assert
      .dom('[data-test-ref="app/checkout.ts:12"]')
      .hasAttribute('href', 'vscode://file/srv/app/app/checkout.ts:12')
    assert
      .dom('[data-test-ref-text="app/checkout.ts:12"]')
      .hasText("if (flags.enabled('new-checkout', actor)) {")
    assert.dom('[data-test-root] input').hasValue('/srv/app')
  })

  test('keeps the editor and the checkout root of the viewer', async function (assert) {
    await visit('/flags/new-checkout')
    await fillIn('[data-test-editor]', 'rubymine')
    await fillIn('[data-test-root] input', '/Users/me/app')
    assert
      .dom('[data-test-ref="app/views/cart.gts:3"]')
      .hasAttribute(
        'href',
        'x-mine://open?file=%2FUsers%2Fme%2Fapp%2Fapp%2Fviews%2Fcart.gts&line=3',
      )

    await visit('/')
    await visit('/flags/new-checkout')
    assert.dom('[data-test-editor]').hasValue('rubymine')
    assert.dom('[data-test-root] input').hasValue('/Users/me/app')
  })

  test('works when the browser storage fails', async function (assert) {
    const { getItem, setItem } = Storage.prototype
    Storage.prototype.getItem = () => {
      throw new Error('denied')
    }
    Storage.prototype.setItem = () => {
      throw new Error('denied')
    }
    try {
      await visit('/flags/new-checkout')
      await fillIn('[data-test-editor]', 'zed')
      assert
        .dom('[data-test-ref="app/checkout.ts:12"]')
        .hasAttribute('href', 'zed://file/srv/app/app/checkout.ts:12')
    } finally {
      Storage.prototype.getItem = getItem
      Storage.prototype.setItem = setItem
    }
  })

  test('says when no code uses the flag', async function (assert) {
    await visit('/flags/old-search')
    assert.dom('[data-test-references-empty]').hasText('No references found')
    assert.dom('[data-test-references]').includesText('may be safe to remove')
  })

  test('says when the references are not configured', async function (assert) {
    backend().references = undefined
    await visit('/flags/new-checkout')
    assert.dom('[data-test-references-empty]').hasText('Code references are not configured')
    assert.dom('[data-test-references]').includesText('benchdog refs --json')
  })

  test('keeps the flag page when the references fail to load', async function (assert) {
    const api = this.owner.lookup('service:api') as ApiService
    const inner = api.fetch
    api.use(
      (url, init) =>
        url.endsWith('/references')
          ? Promise.resolve(new Response('{}', { status: 500 }))
          : inner(url, init),
      api.base,
    )
    await visit('/flags/new-checkout')
    assert.dom('[data-test-flag-key]').hasText('new-checkout')
    assert.dom('[data-test-serving]').exists()
    assert.dom('[data-test-references-empty]').hasText('Code references could not be loaded')
  })
})
