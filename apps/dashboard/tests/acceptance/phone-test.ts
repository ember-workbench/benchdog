import { module, test } from 'qunit'

import { colorOf, textColor } from '../looks.ts'
import { PHONE, Phone } from '../phone.ts'

/** The pages with a list, and their titles. */
const LISTS: [string, string][] = [
  ['/', 'Flags'],
  ['/segments', 'Segments'],
  ['/audience', 'Audience'],
  ['/health', 'Health'],
  ['/migrations', 'Migrations'],
  ['/events', 'Events'],
  ['/experiments', 'Experiments'],
  ['/issues', 'Issues'],
  ['/replays', 'Replays'],
  ['/traces', 'Traces'],
  ['/code', 'Code'],
  ['/logs', 'Logs'],
  ['/alerts', 'Alerts'],
  ['/settings/privacy', 'Privacy'],
  ['/settings/consent', 'Consent'],
  ['/settings/subjects', 'Data requests'],
  ['/audit', 'Audit log'],
  ['/access/users', 'Access'],
  ['/access/roles', 'Access'],
  ['/releases', 'Releases and source maps'],
]

// The polish of 2026-12-26, step 2: the dashboard on a phone (findings 2 and 8).
module('Acceptance | phone', function (hooks) {
  let phone: Phone
  hooks.afterEach(() => phone?.close())

  test('Traces: the time range has its own row, and nothing hides under the search', async function (assert) {
    phone = await Phone.open('/traces')
    const box = (e: HTMLElement) => e.getBoundingClientRect()
    const range = box(phone.shown('[data-test-trace-range]'))
    const search = box(phone.shown('.bd-filter-form input'))
    const toolbar = box(phone.shown('[data-test-page-toolbar]'))
    assert.strictEqual(box(phone.shown('h1')).height, 56, 'the bar with the title is 56 px high')
    assert.true(range.top >= 56, 'the range is under the bar')
    assert.strictEqual(Math.round(range.left), 16, 'the range starts at the gutter')
    assert.strictEqual(Math.round(range.right), PHONE.width - 16, 'the range ends at the gutter')
    assert.true(range.bottom <= toolbar.bottom, 'the toolbar is as high as its rows')
    assert.true(search.top >= range.bottom, 'the search is under the range')
    for (const button of phone.boxes('[data-test-trace-range] button')) {
      assert.true(button.box.height >= 44, `${button.name}: 44 px`)
      const { left, top, width, height } = button.box
      const hit = phone.document.elementFromPoint(left + width / 2, top + height / 2)
      assert.strictEqual(hit?.textContent?.trim(), button.name, `${button.name}: a finger hits it`)
    }
    assert.strictEqual(phone.shown('[data-test-page-toolbar-actions] a').innerText.trim(), 'Logs')
    assert.strictEqual(phone.shown('[data-test-facets-toggle]').innerText.trim(), 'Filter')
    assert.deepEqual(phone.problems(), [])
  })

  test('Traces: each row has two lines, and a failed trace is red', async function (assert) {
    phone = await Phone.open('/traces')
    const row = phone.shown('[data-row-id]', 'Failed')
    const cell = (id: string) => row.querySelector<HTMLElement>(`[data-test-cell="${id}"]`)!
    const top = (id: string) => Math.round(cell(id).getBoundingClientRect().top / 10)
    assert.strictEqual(top('trace'), top('duration'), 'the name and the time are on line 1')
    assert.strictEqual(top('service'), top('start'), 'the service and the age are on line 2')
    assert.true(top('service') > top('trace'))
    assert.true(
      /^Failed, \d+ spans?$/.test(cell('service').innerText.trim()),
      cell('service').innerText,
    )
    const time = cell('duration').firstElementChild!
    assert.strictEqual(textColor(time), colorOf('var(--destructive)', time))
    const height = row.getBoundingClientRect().height
    assert.true(height >= 60 && height <= 72, `two lines: ${height} px`)
  })

  test('each list fits the phone: no cut control, 44 px for a finger, and no keys', async function (assert) {
    phone = await Phone.open('/')
    for (const [path, title] of LISTS) {
      await phone.visit(path, title)
      assert.deepEqual(phone.problems(), [], path)
      assert.deepEqual(phone.boxes('.bd-key-hints, .bd-kbd'), [], `${path}: no keyboard hints`)
      const grids = phone.boxes('main [role="grid"], main thead')
      assert.deepEqual(grids, [], `${path}: no desktop columns`)
    }
  })

  test('Audience: the choice of the list has its own row', async function (assert) {
    phone = await Phone.open('/audience')
    const tabs = phone.boxes('[data-test-page-tabs] [role="tab"]')
    assert.strictEqual(tabs.length, 3)
    for (const { name, box } of tabs) assert.true(box.top >= 56 && box.height >= 44, name)
    assert.deepEqual(phone.problems(), [])
  })

  test('a tap on a row opens its inspector as a sheet, and the close goes back to the list', async function (assert) {
    phone = await Phone.open('/issues')
    const sheet = () => phone.find('[role="dialog"]')
    const tap = async (text: string) => {
      phone.shown('[data-row-id]', text).click()
      await phone.until(() => sheet()?.textContent?.includes('Open the issue page'))
    }
    await tap('ChunkLoadError')
    assert.true(sheet()!.textContent!.includes('Loading chunk 417 failed.'))
    const box = sheet()!.getBoundingClientRect()
    assert.strictEqual(Math.round(box.width), PHONE.width, 'the sheet has the width of the phone')
    phone.shown('[role="dialog"] [aria-label="Close the inspector"]').click()
    await phone.until(() => !sheet())
    assert.false(phone.frame.contentWindow!.location.hash.includes('sel='), 'no row is selected')

    await tap('RangeError')
    assert.true(sheet()!.textContent!.includes('Invalid currency code'))
    // The sheet itself closes on Esc.
    sheet()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await phone.until(() => !sheet())
    assert.false(phone.frame.contentWindow!.location.hash.includes('sel='), 'no row is selected')
  })

  // The page has a hash address here, as in a host. The other tests have no address.
  test('Replays: a copied link opens the replay', async function (assert) {
    phone = await Phone.open('/replays')
    let copied = ''
    Object.defineProperty(phone.frame.contentWindow!.navigator, 'clipboard', {
      value: { writeText: (text: string) => Promise.resolve((copied = text)) },
    })
    phone.shown('[data-row-id]').click()
    await phone.until(() => phone.find('[role="dialog"]'))
    phone.shown('[role="dialog"] button', 'Copy link').click()
    await phone.until(() => copied)
    assert.true(/^#\/replays\/replay-[a-z]+$/.test(new URL(copied).hash), copied)
  })

  test('the menu button is at the start of the one bar, and opens the pages', async function (assert) {
    phone = await Phone.open('/issues')
    const menu = phone.shown('.bd-menu-button')
    const title = phone.shown('h1')
    assert.true(menu.getBoundingClientRect().bottom <= title.getBoundingClientRect().bottom)
    assert.true(menu.getBoundingClientRect().right <= title.getBoundingClientRect().left)
    menu.click()
    await phone.until(() => phone.find('[role="dialog"] [data-sidebar="menu-button"]'))
    for (const { name, box } of phone.boxes('[role="dialog"] [data-sidebar="menu-button"]'))
      assert.true(box.height >= 44, `${name}: ${box.height} px`)
  })
})
