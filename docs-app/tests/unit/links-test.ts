import { module, test } from 'qunit'
import { routablePath } from 'docs-app/links'

const ROOT = '/benchdog/guide/'
const HERE = 'https://ember-workbench.dev/benchdog/guide/getting-started/introduction.md'

module('Unit | routablePath', function () {
  test('a link inside the guide becomes an app-relative path', function (assert) {
    assert.strictEqual(
      routablePath('/benchdog/guide/servers/express.md', HERE, ROOT),
      '/servers/express.md',
    )
    assert.strictEqual(
      routablePath('installation.md', HERE, ROOT),
      '/getting-started/installation.md',
    )
    assert.strictEqual(
      routablePath('/benchdog/guide/getting-started/installation.md#node', HERE, ROOT),
      '/getting-started/installation.md#node',
    )
    assert.strictEqual(routablePath('/benchdog/guide', HERE, ROOT), '/')
  })

  test('the browser follows links out of the guide', function (assert) {
    assert.strictEqual(routablePath('/benchdog/', HERE, ROOT), undefined, 'the project site')
    assert.strictEqual(routablePath('/benchdog/demo/', HERE, ROOT), undefined, 'the demo')
    assert.strictEqual(routablePath('/real-enums/', HERE, ROOT), undefined)
    assert.strictEqual(
      routablePath('https://github.com/ember-workbench/benchdog', HERE, ROOT),
      undefined,
    )
  })

  test('a jump to a heading on this page is left to the browser', function (assert) {
    assert.strictEqual(routablePath('#live-examples', HERE, ROOT), undefined)
  })

  test('served from the root, every same-origin path is the guide', function (assert) {
    const here = 'http://localhost:4200/getting-started/introduction.md'
    assert.strictEqual(routablePath('/servers/express.md', here, '/'), '/servers/express.md')
    assert.strictEqual(routablePath('http://example.com/', here, '/'), undefined)
  })
})
