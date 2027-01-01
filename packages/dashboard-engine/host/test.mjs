// The engine in a host app, on the real admin API: the host mounts it at /benchdog, beside a rail
// and under a header, and the API is behind the prefix /api/benchdog. It checks the place of the
// dashboard, its links, a write, the change of the environment, the color schemes, a phone, and
// that the styles stay in the engine. Then it opens each page with the data of the live demo.
//
//   pnpm --filter dashboard-engine-host test
//
// Run `pnpm build` first. It uses the Chrome of the computer. It stops at the first failed step.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { preview } from 'vite'

const ROOT = join(import.meta.dirname, '../../..')
const SERVER = 4691
const BASE = 'http://localhost:4918'
const WIDTH = 1440
const HEIGHT = 900
const HEADER = 48
const RAIL = 60

const ISSUE = 'issues/a3f1c2e4b5d6a7f8091a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f70'

/** Each page. The ids are of the live demo. */
const PAGES = [
  '',
  'new',
  'segments',
  'audience',
  'audit',
  'approvals',
  'health',
  'migrations',
  'events',
  'experiments',
  'experiments/new',
  'issues',
  'releases',
  'traces',
  'code',
  'logs',
  'replays',
  'alerts',
  'alerts/rules/new',
  'alerts/channels/new',
  'events/schema',
  'settings/privacy',
  'settings/consent',
  'settings/subjects',
  'access',
  'access/roles',
  'access/grants',
  'access/explain',
  'flags/new-checkout',
  'migrations/users-email-citext',
  'experiments/new-checkout-revenue',
  ISSUE,
  'traces/4bf92f3577b34da6a3ce929d0e0e4736',
  'replays/replay-product',
]

/** Parts of the API that the demo server does not have, and the two errors that the test causes. */
const EXPECTED =
  /\/api\/benchdog\/(authz\/me|migrate\/migrations|references|me|environments\/staging\/flags\/nope)$/

process.env.BENCHDOG_SERVER = `http://127.0.0.1:${SERVER}`
const server = spawn(process.execPath, ['demo/server.mjs'], {
  cwd: join(ROOT, 'apps/dashboard'),
  env: { ...process.env, PORT: String(SERVER) },
  stdio: 'inherit',
})
// An old server on the port answers in its place: the exit of this one is the sign. The `kill` at
// the end gives no code.
server.on(
  'exit',
  code => code !== null && fail(new Error(`The server stopped. Is port ${SERVER} in use?`)),
)
process.on('exit', () => server.kill())

function fail(error) {
  console.error(error)
  process.exit(1)
}

/** Waits until `read` gives a true value. */
async function until(what, read) {
  const end = Date.now() + 20_000
  for (;;) {
    const value = await Promise.resolve(read()).catch(() => null)
    if (value) return value
    if (Date.now() > end) throw new Error(`Timeout: ${what}`)
    await new Promise(resolve => setTimeout(resolve, 100))
  }
}

const problems = []
async function open(options = {}) {
  const context = await browser.newContext({
    viewport: { width: WIDTH, height: HEIGHT },
    permissions: ['clipboard-read', 'clipboard-write'],
    ...options,
  })
  context.setDefaultTimeout(15_000)
  const page = await context.newPage()
  page.on('pageerror', error => problems.push(`${page.url()}: ${error.message}`))
  page.on('response', answer => {
    if (answer.status() >= 400 && !EXPECTED.test(answer.url()))
      problems.push(`HTTP ${answer.status()} ${answer.url()}`)
  })
  return page
}

/** Each style and each token of the host and of its elements. */
const looks = page =>
  page.evaluate(() => {
    const look = element => {
      const style = getComputedStyle(element)
      return Object.fromEntries([...style].map(name => [name, style.getPropertyValue(name)]))
    }
    const elements = document.querySelectorAll(
      'body, .host-header, .host-header *, #probe, #probe *',
    )
    const all = { ...document.documentElement.dataset, class: document.documentElement.className }
    for (const [i, element] of [...elements].entries()) {
      all[`${i} ${element.tagName}`] = look(element)
    }
    // The height of the page changes with its content.
    for (const name of ['height', 'block-size', 'perspective-origin', 'transform-origin'])
      delete all['0 BODY'][name]
    // Not its background: a full-screen shell of Joinery gives <html> the `--background` of the host.
    const html = getComputedStyle(document.documentElement)
    for (const name of ['color', 'font-family', 'color-scheme', '--primary', '--fw-accent'])
      all[`html ${name}`] = html.getPropertyValue(name)
    return all
  })

const token = (locator, name) =>
  locator.evaluate((e, n) => getComputedStyle(e).getPropertyValue(n).trim(), name)

let host, browser
try {
  host = await preview({ root: import.meta.dirname, preview: { port: 4918, strictPort: true } })
  browser = await chromium.launch({ channel: 'chrome' })
  await until(
    'the server',
    async () => (await fetch(`${process.env.BENCHDOG_SERVER}/benchdog/api/environments`)).ok,
  )
  const page = await open()
  const root = page.locator('[data-benchdog-root]')
  const flag = key => root.locator(`[data-test-flag="${key}"]`)
  const path = () => new URL(page.url()).pathname

  await page.goto(BASE)
  await page.locator('#probe').waitFor()
  const before = await looks(page)
  await page.evaluate(() => (window.sameLoad = true))

  await page.click('#open')
  await flag('new-checkout').waitFor()
  assert.equal(path(), '/benchdog')
  assert.deepEqual(await looks(page), before, 'the host keeps its look beside the engine')
  const boxOf = locator => locator.boundingBox()
  const shell = await boxOf(root.locator('.bd-shell'))
  assert.deepEqual(shell, { x: RAIL, y: HEADER, width: WIDTH - RAIL, height: HEIGHT - HEADER })
  const side = await boxOf(root.locator('[data-sidebar="sidebar"]'))
  assert.deepEqual([side.x, side.y, side.height], [RAIL, HEADER, HEIGHT - HEADER], 'the sidebar')
  const logo = root.locator('.bd-sidebar img').first()
  assert.ok(await logo.evaluate(img => img.complete && img.naturalWidth > 0), 'the logo loads')
  console.log('ok the dashboard fills the place that the host gives, and the host keeps its look')

  // The tokens: of Joinery and of the dashboard, not of the host. Also those made from a token.
  assert.equal(await token(root, '--primary'), '#15803d')
  assert.equal(parseFloat(await token(root, '--radius')), 0.5)
  assert.equal(parseFloat(await token(root, '--radius-lg')), 0.5)
  assert.notEqual(await token(root, '--card'), '#eee8d5')
  await page.keyboard.press('ControlOrMeta+k')
  const menu = page.getByRole('dialog')
  await menu.getByText('dark-mode').waitFor()
  assert.notEqual(await token(menu, '--background'), '#fdf6e3', 'a dialog has the tokens too')
  await menu.getByText('dark-mode').click()
  await page.waitForURL(`${BASE}/benchdog/flags/dark-mode`)
  console.log('ok the command menu opens a flag, and has the tokens of the dashboard')

  // The brand and the sidebar: links of the router, with an address for a new tab.
  assert.equal(await root.locator('.bd-brand').first().getAttribute('href'), '/benchdog')
  await root.locator('.bd-brand').first().click()
  await page.waitForURL(`${BASE}/benchdog`)
  await root.locator('[data-test-nav-segments]').click()
  await page.waitForURL(`${BASE}/benchdog/segments`)
  assert.equal(
    await root.locator('[data-sidebar="menu-button"][aria-current="page"]').innerText(),
    'Segments',
  )
  const late = []
  const note = request => request.url().includes('/api/benchdog/') && late.push(request.url())
  page.on('request', note)
  await page.click('#home')
  await root.waitFor({ state: 'detached' })
  await page.waitForTimeout(300)
  page.off('request', note)
  assert.deepEqual(late, [], 'the dashboard sends no request after the person leaves')
  assert.deepEqual(await looks(page), before, 'the host has its look again')
  await page.click('#open')
  await flag('new-checkout').waitFor()
  assert.ok(await page.evaluate(() => window.sameLoad), 'with no page load')
  console.log('ok the links stay under the path of the host, and a person leaves and comes back')

  // A deep link, a reload and a write.
  await page.goto(`${BASE}/benchdog/flags/new-checkout`)
  await page.reload()
  await root.locator('[data-test-fw-field="percentageOfActors"] input').fill('75')
  await root.locator('[data-test-fw-field="reason"] input').fill('The ramp goes on')
  await root.locator('[data-test-fw-submit]').click()
  const stored = `${process.env.BENCHDOG_SERVER}/benchdog/api/environments/staging/flags`
  await until('the write', async () => {
    const { flags } = await (await fetch(stored)).json()
    return flags['new-checkout'].gates.percentageOfActors === 75
  })
  console.log('ok a deep link opens a flag, and a change goes to the server')

  // The session ends: the host opens its own page.
  const guest = await open()
  await guest.route('**/api/benchdog/me', route => route.fulfill({ status: 401, json: {} }))
  await guest.goto(`${BASE}/benchdog`)
  await guest.locator('#sign-in').waitFor()
  assert.equal(new URL(guest.url()).pathname, '/sign-in')
  // A flag that does not exist: the host shows its error page.
  await page.goto(`${BASE}/benchdog/flags/nope`)
  await page.locator('#host-error').waitFor()
  assert.equal(path(), '/benchdog/flags/nope')
  console.log('ok the host shows its sign-in page after a 401, and its page for an error')

  // The change of the environment loads the routes of the engine again.
  await page.goto(`${BASE}/benchdog`)
  await flag('search-v2').waitFor()
  await root.locator('[data-test-environment]').selectOption('production')
  await flag('search-v2').waitFor({ state: 'detached' })
  await flag('dark-mode').waitFor()
  await root.locator('[data-test-live-banner]').waitFor()
  const live = await boxOf(root.locator('.bd-shell'))
  assert.deepEqual([live.y, live.height], [HEADER, HEIGHT - HEADER], 'the shell with its banner')
  console.log('ok the environment changes')

  // The color scheme is the one of the host: the class `dark` on <html>.
  await page.evaluate(() => document.documentElement.classList.add('dark'))
  assert.equal(await token(root, '--background'), '#161b22')
  assert.equal(await token(root, '--fw-accent'), '#4ade80')
  assert.equal(await token(root, 'color-scheme'), 'dark')
  console.log('ok the dashboard has the color scheme of the host')

  // A phone: the sheet closes after a link.
  await page.goto(`${BASE}/benchdog/segments`)
  await page.setViewportSize({ width: 390, height: 844 })
  await root.locator('.bd-menu-button').first().click()
  await page.getByRole('dialog').locator('[data-test-nav-index], [data-test-nav-flags]').click()
  await page.waitForURL(`${BASE}/benchdog`)
  await page.getByRole('dialog').waitFor({ state: 'detached' })
  console.log('ok the pages open from the sheet of a phone')

  // Each page, with the data of the live demo.
  const demo = await open()
  for (const name of PAGES) {
    await demo.goto(`${BASE}/benchdog/${name}?demo`)
    await demo.locator('[data-benchdog-root] main h1').first().waitFor()
  }
  // The player of a replay comes in a file of its own.
  await demo.locator('[data-benchdog-root] .replayer-wrapper iframe').waitFor()
  // On a phone, its height is a part of the place that the host leaves, not of the window.
  await demo.setViewportSize({ width: 390, height: 844 })
  const split = demo.locator('.bd-split')
  await until('the height of the replay', async () => {
    const { height } = await split.boundingBox()
    return Math.abs(height - 0.85 * (844 - HEADER)) < 1
  })
  await demo.setViewportSize({ width: WIDTH, height: HEIGHT })
  // An overlay is beside its anchor, and the shell does not start at the corner of the window.
  await demo.goto(`${BASE}/benchdog/flags/search-v2?demo`)
  const add = demo.locator('[data-test-add]')
  await add.click()
  await until('the menu below its button', async () => {
    const [menu, button] = [
      await demo.locator('.bd-expr-menu').boundingBox(),
      await add.boundingBox(),
    ]
    const gap = menu.y - button.y - button.height
    return Math.abs(menu.x - button.x) < 2 && gap >= 0 && gap < 10
  })
  await demo.keyboard.press('Escape')
  await demo.locator('[data-sidebar="trigger"]').first().click()
  const item = demo.locator('[data-sidebar="menu-button"]', { hasText: 'Segments' }).first()
  await item.hover()
  await until('the tooltip beside its item', async () => {
    const tip = await demo.locator('[role=tooltip], .jn-tooltip-content').first().boundingBox()
    const box = await item.boundingBox()
    const gap = tip.x - box.x - box.width
    return Math.abs(tip.y - box.y) < 10 && gap >= 0 && gap < 20
  })
  await demo.locator('[data-sidebar="trigger"]').first().click()
  await demo.goto(`${BASE}/benchdog/issues?demo`)
  await demo.locator('[data-test-nav-view]', { hasText: 'Regressed' }).waitFor()
  // The host has a color for each link. The links of the dashboard have their own.
  await demo.goto(`${BASE}/benchdog/${ISSUE}?demo`)
  const commit = demo.locator('[data-test-code-fact] a')
  assert.equal(await commit.evaluate(e => getComputedStyle(e).color), 'rgb(21, 128, 61)')
  await demo.goto(`${BASE}/benchdog?demo`)
  const button = demo.locator('a.jn-button', { hasText: 'New flag' })
  assert.equal(await button.evaluate(e => getComputedStyle(e).color), 'rgb(255, 255, 255)')
  await demo.goto(`${BASE}/benchdog/replays?demo`)
  await demo.locator('[data-row-id]').first().click()
  await demo.getByRole('button', { name: 'Copy link' }).click()
  await until('the link', async () => {
    const link = await demo.evaluate(() => navigator.clipboard.readText())
    return new RegExp(`^${BASE}/benchdog/replays/replay-[a-z]+$`).test(link)
  })
  console.log(`ok each of the ${PAGES.length} pages opens, with its saved views and its links`)

  assert.deepEqual(problems, [])
} catch (error) {
  console.error(error, problems)
  for (const [i, page] of (browser?.contexts() ?? []).flatMap(c => c.pages()).entries())
    await page.screenshot({ path: `failure-${i}.png` })
  process.exitCode = 1
} finally {
  await browser?.close()
  await host?.close()
  server.kill()
}
