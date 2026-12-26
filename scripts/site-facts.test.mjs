// The landing page draws the dashboard and names its parts. Each word here is in the source of the
// dashboard and on the page, so a change of one that makes the other wrong fails this test.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const root = new URL('..', import.meta.url).pathname
const html = readFileSync(join(root, 'docs/site/index.html'), 'utf8')
const page = html
  .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/g, '')
  .replace(/<[^>]+>/g, ' ')
  .replace(/\s+/g, ' ')
const source = readdirSync(join(root, 'apps/dashboard/app'), {
  recursive: true,
  withFileTypes: true,
})
  .filter(entry => entry.isFile() && /\.g?ts$/.test(entry.name))
  .map(entry => readFileSync(join(entry.parentPath, entry.name), 'utf8'))
  .join('\n')

const labels = [
  ...['Release', 'Product', 'Observe', 'Trust'],
  ...['Flags', 'Approvals', 'Health', 'Experiments', 'Issues', 'Traces', 'Logs'],
  ...['Audit log', 'Access', 'New flag'],
  ...['Serving', 'Exposures, 24 h', 'Changed', 'of actors', 'Everyone', 'Nobody, killed'],
]
for (const label of labels)
  test(`"${label}" is in the dashboard and on the landing page`, () => {
    assert.ok(source.includes(label), 'the dashboard')
    assert.ok(page.includes(label), 'the page')
  })

test('the landing page draws one environment, as the flag list does', () => {
  assert.doesNotMatch(page, /three environments/)
  assert.doesNotMatch(html, /<span>\s*development\s*<\/span>\s*<span>\s*staging\s*<\/span>/)
})

test('the header has the same links as the sites of the other tools', () => {
  const header = html.slice(html.indexOf('<header'), html.indexOf('</header>'))
  for (const link of ['Tools', 'Guide', 'Docs', 'Stories', 'Demo', 'GitHub'])
    assert.match(header, new RegExp(`>${link}</a>`))
})
