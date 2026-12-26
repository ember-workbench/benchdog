// Checks the static landing page in docs/site (the parts that Pages and link previews need, and
// the shared look of the Workbench), the guide's docs-app sources and the site build.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { highlightPage } from './site-highlight.mjs'

const site = new URL('../docs/site/', import.meta.url)
const read = file => readFileSync(new URL(file, site), 'utf8')

test('index.html has a title, a description and the canonical URL', () => {
  const html = read('index.html')
  assert.match(html, /<title>Benchdog<\/title>/)
  assert.match(html, /<meta\s+name="description"\s+content="[^"]+"/)
  assert.match(html, /<link rel="canonical" href="https:\/\/ember-workbench\.dev\/benchdog\/" \/>/)
})

test('index.html links the favicon and shows the logo', () => {
  const html = read('index.html')
  assert.match(html, /<link rel="icon" href="logo\.svg" type="image\/svg\+xml" \/>/)
  assert.match(html, /src="logo\.svg"/)
  for (const file of ['logo.svg', 'site.css']) {
    assert.ok(existsSync(new URL(file, site)), `${file} is missing`)
  }
})

test('the page has the look of the Workbench, with the green of Benchdog', () => {
  const html = read('index.html')
  assert.match(html, /<link rel="stylesheet" href="workbench-landing\.css" \/>/)
  assert.match(html, /<div class="wb-page"[^>]*style="--a: #23994c; --at: #86c79d"/)
  assert.match(html, /<meta name="theme-color" content="#1b1c1e" \/>/)
})

test('the logo is two dogs that hold a board on a bench top', () => {
  const svg = read('logo.svg')
  assert.match(svg, /<title id="t">Benchdog<\/title>/)
  // The two dogs are the only parts in the accent paint.
  assert.equal(svg.match(/<rect[^>]+fill="url\(#o\)"/g)?.length, 2)
})

test('the landing page says that Benchdog is released on npm, RubyGems and PyPI', () => {
  const html = read('index.html')
  // "Planned" is also the name of the first phase of a migration, in the Migrate diagram.
  const migrate = sectionOf(html, 'migrate-title') ?? ''
  assert.doesNotMatch(html.replace(migrate, ''), /not released yet|Planned/)
  const status = html.match(/class="status"[^>]*>([\s\S]*?)<\/span/)?.[1] ?? ''
  assert.match(status, /npmjs\.com\/package\/@benchdog-ts\/core/)
  assert.match(status, /rubygems\.org\/gems\/benchdog-rails/)
  assert.match(status, /pypi\.org\/project\/benchdog-django/)
})

test('the landing page embeds the live demo and links the guide', () => {
  const html = read('index.html')
  assert.match(html, /<iframe[^>]+src="demo\/"[^>]+title="[^"]+"/)
  assert.match(html, /href="guide\/"/)
  for (const stack of ['Express', 'Prisma', 'Ember', 'Rails', 'Django'])
    assert.match(html, new RegExp(stack))
})

test('the landing page links the Jig stories', () => {
  const html = read('index.html')
  assert.match(html, /<li><a href="stories\/">Stories<\/a><\/li>/)
  assert.match(html, /<a href="stories\/">Stories<\/a>/)
})

test('the stories build from the Ember test app, as in the siblings', () => {
  const root = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(root.scripts['stories:build'], 'pnpm --filter test-app run build:jig')
  const app = JSON.parse(
    readFileSync(new URL('../test-apps/ember/package.json', import.meta.url), 'utf8'),
  )
  assert.equal(app.scripts['build:jig'], 'JIG_BUILD=1 vite build')
  const pages = readFileSync(new URL('../.github/workflows/pages.yml', import.meta.url), 'utf8')
  assert.match(pages, /- run: pnpm stories:build\n\s+- run: pnpm site:build/)
})

test('the landing page has an Authz section that links the Authz guide', () => {
  const html = readFileSync(new URL('index.html', site), 'utf8')
  assert.match(html, /<h2 id="authz-title">\s*Authz/)
  assert.match(html, /href="guide\/authz\/concepts\.md"/)
  for (const engine of ['Casbin', 'OPA', 'Cerbos', 'OpenFGA'])
    assert.match(html, new RegExp(engine))
})

test('the landing page has the Ember Workbench header and footer', () => {
  const html = read('index.html')
  const header = html.slice(html.indexOf('<header class="wb-header">'), html.indexOf('</header>'))
  assert.match(header, /<a class="wb-tool" href="\.\/">/)
  for (const href of ['guide/', 'stories/', 'https://github.com/ember-workbench/benchdog'])
    assert.ok(header.includes(`href="${href}"`), `the header links ${href}`)
  assert.match(header, /data-workbench-search="header"/)
  assert.match(html, /<footer class="wb-footer">/)
  assert.match(html, /data-workbench-search="footer"/)
  assert.match(html, /Part of Ember Workbench/)
  assert.match(html, /<link rel="stylesheet" href="workbench-footer\.css"/)
  assert.match(html, /href="https:\/\/ember-workbench\.dev\/benchdog\/" aria-current="page">/)
  for (const sibling of [
    'harnessed',
    'real-enums',
    'formwright',
    'joinery',
    'switchyard',
  ])
    assert.match(html, new RegExp(`href="https://ember-workbench\\.dev/${sibling}/"`))
})

test('the guide has the header, the footer and the look of the Workbench', () => {
  const chrome = readApp('app/templates/application.gts')
  assert.match(chrome, /<WorkbenchHeader \/>/)
  assert.match(chrome, /<WorkbenchFooter \/>/)
  const styles = [...readApp('app/app.ts').matchAll(/import '\.\/styles\/([\w-]+)\.css'/g)]
  assert.equal(styles.at(-1)?.[1], 'workbench-guide', 'the shared look comes last')
  assert.match(readApp('app/styles/app.css'), /--wb-tool: #86c79d;/)
})

// The guide is the docs-app (Kolay), as in the sibling projects. Its build writes
// docs/site/guide/, which is not in git, so these tests read the sources.
const docsApp = new URL('../docs-app/', import.meta.url)
const readApp = file => readFileSync(new URL(file, docsApp), 'utf8')

test('the guide is a docs-app with a page for each topic, in sections', () => {
  const order = JSON.parse(readApp('app/templates/meta.json')).order
  assert.deepEqual(order, [
    'getting-started',
    'concepts',
    'servers',
    'front-ends',
    'authz',
    'operations',
    'migrate',
    'observe',
    'more',
  ])
  const pages = {
    'getting-started': ['introduction', 'installation'],
    concepts: ['flags', 'evaluation'],
    servers: [
      'express',
      'hono',
      'fastify',
      'next',
      'remix',
      'nestjs',
      'rails',
      'django',
      'prisma',
      'kysely',
      'redis',
    ],
    'front-ends': ['ember', 'browser-client', 'react', 'vue', 'svelte', 'openfeature'],
    authz: [
      'concepts',
      'node',
      'rails',
      'python',
      'front-ends',
      'ember-router',
      'engines',
      'identity',
      'stores',
      'admin',
      'testing',
      'vectors',
    ],
    operations: [
      'dashboard',
      'audience',
      'segments',
      'audit-log',
      'lifecycle',
      'guarded-rollouts',
      'testing',
    ],
    observe: [
      'overview',
      'self-host',
      'railway',
      'events',
      'privacy',
      'experiments',
      'rum',
      'backends',
      'errors',
      'traces-and-logs',
      'code-links',
      'replay',
      'alerts',
      'testing',
    ],
    more: ['from-flipper'],
  }
  for (const [section, names] of Object.entries(pages)) {
    assert.deepEqual(JSON.parse(readApp(`app/templates/${section}/meta.json`)).order, names)
    for (const name of names) {
      const md = readApp(`app/templates/${section}/${name}.md`)
      assert.match(md, /^# \S/, `${section}/${name}.md has no title`)
    }
  }
})

test('the guide builds into docs/site/guide with a 404 fallback, as the siblings do', () => {
  const pkg = JSON.parse(readApp('package.json'))
  assert.equal(
    pkg.scripts.build,
    'BENCHDOG_GUIDE=1 vite build --outDir ../docs/site/guide --emptyOutDir && cp ../docs/site/guide/index.html ../docs/site/404.html',
  )
  const root = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(root.scripts['guide:build'], 'pnpm --filter docs-app run build')
  assert.match(root.scripts.typecheck, /--filter docs-app/)
  const ignored = readFileSync(new URL('../.gitignore', import.meta.url), 'utf8')
  assert.match(ignored, /^docs\/site\/guide\/$/m)
  assert.match(ignored, /^docs\/site\/404\.html$/m)
})

test('the guide has a live evaluator on the real core', () => {
  assert.match(readApp('app/templates/concepts/evaluation.md'), /<LiveEvaluator \/>/)
  assert.match(readApp('app/components/live-evaluator.gts'), /from '@benchdog-ts\/core'/)
})

test('scripts/build-site.mjs puts the dashboard in demo mode', async () => {
  const { demoIndex } = await import('./build-site.mjs')
  const out = demoIndex('<head><meta name="benchdog-api" content="" /></head>')
  assert.match(out, /<meta name="benchdog-api" content="demo:memory" \/>/)
  assert.throws(() => demoIndex('<head></head>'), /benchdog-api/)
})

test('demoIndex also reads the minified tag that Vite writes', async () => {
  const { demoIndex } = await import('./build-site.mjs')
  assert.match(demoIndex('<meta name="benchdog-api" content="">'), /content="demo:memory"/)
})

test('scripts/build-site.mjs needs the built guide and stories', async () => {
  const { missingParts } = await import('./build-site.mjs')
  assert.deepEqual(
    missingParts(() => true),
    [],
  )
  assert.deepEqual(
    missingParts(() => false),
    [
      'Run pnpm build first: no dashboard build',
      'Run pnpm guide:build first: no guide build',
      'Run pnpm stories:build first: no stories build',
    ],
  )
})

/** The first screen: the heading, the drawn dashboard, and the text under it. */
const heroOf = html => html.slice(html.indexOf('<header class="px top">'), html.indexOf('<main'))

test('the hero has a drawing of the dashboard with a tag for each part, and the install command', () => {
  const hero = heroOf(read('index.html'))
  assert.match(hero, /<h1>[^<]+<\/h1>/)
  assert.match(hero, /<div\s+class="stage"\s+role="img"\s+aria-label="[^"]+"/)
  for (const tag of ['Observe', 'Authz', 'three environments', 'Experiments', 'a second person'])
    assert.match(hero, new RegExp(`<span class="tg [^>]*>\\s*${tag}\\s*</span`), `a tag for ${tag}`)
  assert.match(hero, /class="install"/)
  assert.match(hero, /href="#demo-title"/)
})

/** The HTML of the section that the heading with this id starts, to the end of the section. */
const sectionOf = (html, id) => {
  const start = html.lastIndexOf('<section', html.indexOf(`id="${id}"`))
  // A section can hold sections (the panels of the Works on rack), so count the depth.
  const tag = /<section[\s>]|<\/section>/g
  tag.lastIndex = start
  let depth = 0
  for (let match = tag.exec(html); match; match = tag.exec(html)) {
    depth += match[0] === '</section>' ? -1 : 1
    if (depth === 0) return html.slice(start, match.index)
  }
  return html.slice(start)
}

test('the page links the server packages, and their section starts with the Works on rack', () => {
  const html = read('index.html')
  assert.match(sectionOf(html, 'together-title'), /<a href="#servers">/)
  const servers = sectionOf(html, 'servers')
  assert.match(servers, /^<section id="servers"[^>]*aria-labelledby="stacks-title"/)
  const rack = servers.indexOf('data-works-on="benchdog"')
  assert.ok(rack > 0, 'the section has the Works on rack')
  assert.ok(rack < servers.indexOf('<table'), 'the rack comes before the table of the parts')
})

// Benchdog is five products: flags, experiments, Observe (APM), Authz (RBAC, ABAC and user
// management) and Migrate (data migrations). The first screen names the first four. Migrate
// is in development: it has an entry in the overview and a section.
const PRODUCTS = ['flags', 'experiments', 'observe', 'authz', 'migrate']

test('the description, the hero and the overview name the products', () => {
  const html = read('index.html')
  const description = html.match(/<meta\s+name="description"\s+content="([^"]+)"/)?.[1] ?? ''
  for (const word of [/flags/i, /experiments/i, /APM/, /RBAC/, /ABAC/, /user management/i])
    assert.match(description, word)
  const hero = heroOf(html)
  for (const word of [/flags?/i, /experiments?/i, /traces/i, /APM/, /RBAC/, /ABAC/, /users/i])
    assert.match(hero, word)
  const overview = sectionOf(html, 'products-title')
  for (const product of PRODUCTS) assert.match(overview, new RegExp(`href="#${product}-title"`))
})

test('an overview links each product to its section and to its guide', () => {
  const html = read('index.html')
  const overview = sectionOf(html, 'products-title')
  assert.ok(overview, 'the products overview is missing')
  assert.ok(
    html.indexOf('id="products-title"') < html.indexOf('id="flags-title"'),
    'the overview comes before the products',
  )
  const products = overview.match(/<li class="product"/g) ?? []
  assert.equal(products.length, 5)
  for (const product of PRODUCTS) assert.match(overview, new RegExp(`href="#${product}-title"`))
  for (const guide of [
    'guide/concepts/flags.md',
    'guide/observe/experiments.md',
    'guide/observe/overview.md',
    'guide/authz/concepts.md',
    'guide/migrate/overview.md',
  ])
    assert.match(overview, new RegExp(`href="${guide}"`))
})

test('the products come in order, each with a section, and all of them before the demo', () => {
  const html = read('index.html')
  const at = PRODUCTS.map(product => html.indexOf(`id="${product}-title"`))
  for (const [index, position] of at.entries())
    assert.ok(position > 0, `the ${PRODUCTS[index]} section is missing`)
  assert.deepEqual(
    [...at].sort((a, b) => a - b),
    at,
    'flags, experiments, Observe, Authz, then Migrate',
  )
  assert.ok(at.at(-1) < html.indexOf('id="demo-title"'), 'the products come before the demo')
})

test('one release shows how the products work together', () => {
  const html = read('index.html')
  const release = sectionOf(html, 'together-title')
  const steps = release.match(/<li class="step[ "]/g) ?? []
  assert.equal(steps.length, 4)
  for (const word of [/feature_flag\./, /guardrail/i, /approv/i, /audit/i])
    assert.match(release, word)
})

test('the flags section shows the same flag in Node, Ember, Rails and Django', () => {
  const flags = sectionOf(read('index.html'), 'flags-title')
  for (const stack of ['Express', 'Prisma', 'Ember', 'Rails', 'Django'])
    assert.match(flags, new RegExp(stack))
  for (const lang of ['typescript', 'glimmer-ts', 'erb', 'python'])
    assert.match(flags, new RegExp(`data-lang="${lang}"`))
  assert.match(flags, /<table class="matrix">/, 'the flag comparison with Flipper and waffle')
})

test('the experiments section shows a result with guardrails, and the statistics', () => {
  const experiments = sectionOf(read('index.html'), 'experiments-title')
  assert.match(experiments, /<figure\s+class="experiment"/)
  assert.match(experiments, /Guardrail/)
  for (const feature of ['Always-valid', 'CUPED', 'Sample-ratio', 'Guardrails'])
    assert.match(experiments, new RegExp(`<h3>${feature}`), `a card for ${feature}`)
  assert.match(experiments, /createExposureLogger/)
})

test('the Observe section is APM: one trace from the click to the job, and its cards', () => {
  const observe = sectionOf(read('index.html'), 'observe-title')
  assert.match(observe, /APM/)
  // The trace picture: one click, through the backend, into a job.
  assert.match(observe, /<figure\s+class="trace"/)
  for (const span of ['click', 'POST /orders', 'OrdersController#create', 'ReceiptJob'])
    assert.ok(observe.includes(span), `the trace shows ${span}`)
  for (const feature of [
    'Typed events',
    'Consent',
    'Errors',
    'Session replay',
    'Logs',
    'Alerts',
    'AI spans',
  ])
    assert.match(observe, new RegExp(`<h3>${feature}`), `a card for ${feature}`)
})

test('the Authz section covers RBAC, ABAC and the user management of the host app', () => {
  const authz = sectionOf(read('index.html'), 'authz-title')
  assert.match(authz, /RBAC/)
  assert.match(authz, /ABAC/)
  assert.match(authz, /<figure\s+class="access"/)
  assert.match(authz, /<h3>User management/)
  for (const word of [/invite/i, /block/i, /Directory Sync/, /member list/i, /role picker/i])
    assert.match(authz, word)
  for (const idp of ['Auth0', 'Clerk', 'WorkOS', 'Supabase', 'Firebase', 'OIDC'])
    assert.match(authz, new RegExp(idp))
  for (const filter of ['Prisma', 'Drizzle', 'Arel', 'Django'])
    assert.match(authz, new RegExp(filter))
})

test('the page says what is released and what comes in the next release', () => {
  const html = read('index.html')
  const next = html.match(/class="status next"[^>]*>([\s\S]*?)<\/span/)?.[1] ?? ''
  assert.match(next, /Observe/)
  assert.match(next, /Authz/)
  const released = sectionOf(html, 'stacks-title')
  for (const part of ['Experiments', 'Observe', 'Authz'])
    assert.match(released, new RegExp(`<td>[^<]*${part}[\\s\\S]*?<td>Next release</td>`))
})

test('the comparison tables are matrices with marks, and Benchdog is the first column', () => {
  const html = read('index.html')
  const tables = html.match(/<table class="matrix">[\s\S]*?<\/table>/g) ?? []
  assert.equal(tables.length, 2)
  for (const table of tables) {
    assert.match(table, /<th scope="col" class="us">Benchdog<\/th>/)
    // Each yes, no and partly cell is a mark that a screen reader reads as a word.
    assert.doesNotMatch(table, /<td>(Yes|No|Partly)<\/td>/)
    assert.match(table, /<td class="yes"><span>Yes<\/span><\/td>/)
  }
})

test('the main comparison has a row for each product, and the date of our reading', () => {
  const compare = sectionOf(read('index.html'), 'compare-title')
  assert.match(compare, /<table class="matrix">/)
  for (const row of [
    'Feature flags',
    'Experiments',
    'Traces and logs',
    'Error issues',
    'Session replay',
    'RBAC and ABAC',
    'User management',
  ])
    assert.match(compare, new RegExp(`<th scope="row">${row}`), `a row for ${row}`)
  assert.match(compare, /Our reading of each project on \d{4}-\d{2}-\d{2}/)
})

test('the landing page copy avoids the slogan patterns', () => {
  const text = read('index.html').replace(/<[^>]+>/g, ' ')
  assert.doesNotMatch(text, /Audit you can trust|Same answer everywhere|Every change/)
})

test('pages.yml writes the skillsaw knowledge base as one bundle to docs/ of the site', async () => {
  const pages = readFileSync(new URL('../.github/workflows/pages.yml', import.meta.url), 'utf8')
  const bundle = pages.indexOf(
    'npx -y @skillsaw/cli@0.6 publish tree --assets files --out _site/docs',
  )
  assert.ok(
    bundle > pages.indexOf('pnpm site:build'),
    'site:build empties _site/, so the bundle comes after it',
  )
  assert.ok(bundle < pages.indexOf('upload-pages-artifact'), 'the upload has the bundle')
  assert.ok(existsSync(new URL('../docs/tree.json', import.meta.url)), 'docs/tree.json is missing')
  const build = await import('./build-site.mjs')
  assert.equal(
    build.KNOWLEDGE_BASE,
    undefined,
    'build-site.mjs does not copy the pages: the bundle has them',
  )
})

/** The text of an HTML fragment: no tags, and the entities that the page uses decoded. */
const textOf = fragment =>
  fragment
    .replace(/<[^>]+>/g, '')
    .replace(/&#x3C;|&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&#x26;|&amp;/g, '&')
/** The code blocks of the page: each `<pre>` with its attributes and the body of its `<code>`. */
const codeBlocks = html =>
  [...html.matchAll(/<pre(\s[^>]*)?><code[^>]*>([\s\S]*?)<\/code><\/pre>/g)].map(
    ([, attrs = '', body]) => ({ attrs, body }),
  )
const COLOUR = /color:var\((--shiki-[\w-]+)\)/g

test('the landing page highlights each code block with Shiki, in the code colours of the page', () => {
  const blocks = codeBlocks(read('index.html'))
  assert.equal(blocks.length, 9)
  for (const { attrs, body } of blocks) {
    assert.match(attrs, /^\s+data-lang="[\w-]+"\s*$/, 'each code block names its language')
    assert.match(body, /<span style="color:var\(--shiki-token-/, textOf(body).slice(0, 40))
  }
})

test('the landing page is the page that `pnpm site:highlight` writes', async () => {
  const html = read('index.html')
  assert.equal(await highlightPage(html), html, 'run pnpm site:highlight')
})

test('scripts/site-highlight.mjs highlights a block from its text, and a second run changes nothing', async () => {
  const plain = '<pre data-lang="bash"><code>pnpm add a &amp;&amp; echo &lt;b&gt;</code></pre>'
  const once = await highlightPage(plain)
  assert.match(
    once,
    /^<pre data-lang="bash"><code><span class="line"><span style="color:var\(--shiki-/,
  )
  assert.equal(textOf(once), 'pnpm add a && echo <b>')
  assert.equal(await highlightPage(once), once)
  // Prettier can put the attribute of a long first line on a line of its own.
  const wrapped = once.replace('<pre data-lang="bash">', '<pre\n  data-lang="bash"\n>')
  assert.equal(await highlightPage(wrapped), wrapped)
  assert.equal(
    await highlightPage('<pre><code>plain</code></pre>'),
    '<pre><code>plain</code></pre>',
  )
})

test('each colour of the code meets WCAG AA on the background of the code', () => {
  const css = read('site.css') + read('workbench-landing.css')
  /** The hex colour of a custom property, through each `var()`. */
  const hexOf = name => {
    const value = css.match(new RegExp(`${name}:\\s*([^;]+);`))?.[1] ?? ''
    const next = value.match(/^var\((--[\w-]+)\)$/)?.[1]
    return next ? hexOf(next) : value
  }
  const background = css.match(/\.wb-page \.win \{[^}]*background: (#[0-9a-f]{6});/)?.[1]
  assert.ok(background, 'the block has a background')
  const luminance = hex =>
    [1, 3, 5]
      .map(at => parseInt(hex.slice(at, at + 2), 16) / 255)
      .map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
      .reduce((sum, c, index) => sum + c * [0.2126, 0.7152, 0.0722][index], 0)
  const contrast = (a, b) => {
    const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x)
    return (high + 0.05) / (low + 0.05)
  }
  const names = new Set([...read('index.html').matchAll(COLOUR)].map(match => match[1]))
  assert.ok(names.size > 3)
  for (const name of names) {
    assert.match(hexOf(name), /^#[0-9a-f]{6}$/, `${name} has a colour`)
    assert.ok(contrast(hexOf(name), background) >= 4.5, `${name} on ${background}`)
  }
})

test('the Migrate section has the workflow diagram of the twelve phases, and links the guide', () => {
  const html = read('index.html')
  const migrate = sectionOf(html, 'migrate-title')
  assert.ok(migrate, 'the Migrate section is missing')
  assert.ok(
    html.indexOf('id="authz-title"') < html.indexOf('id="migrate-title"') &&
      html.indexOf('id="migrate-title"') < html.indexOf('id="demo-title"'),
    'Migrate comes after Authz and before the demo',
  )
  assert.match(migrate, /<figure class="migrate-flow">/)
  assert.match(
    migrate,
    /<svg[^>]+role="img"[^>]+aria-labelledby="migrate-flow-title migrate-flow-desc"/,
  )
  assert.equal((migrate.match(/class="mf-phase[ "]/g) ?? []).length, 12)
  assert.equal((migrate.match(/class="mf-phase mf-gate"/g) ?? []).length, 2)
  for (const phase of ['Planned', 'Backfilling', 'Cut over', 'Soaking', 'Closed'])
    assert.match(migrate, new RegExp(`>\\s*${phase}\\s*<`))
  assert.match(migrate, /in development/)
  assert.match(migrate, /href="guide\/migrate\/overview\.md"/)
  assert.match(read('site.css'), /\.mf-phase\.mf-gate \{\s*stroke: var\(--at\);/)
})
