#!/usr/bin/env node
// `pnpm site:highlight`: highlights the code blocks of the landing page (docs/site/index.html)
// with Shiki, in the page itself. The page loads no highlighter. Each block names its language:
// `<pre data-lang="typescript"><code>…</code></pre>`. The script reads the text of each block
// again, so run it after you change a block. A second run changes nothing. A `<pre>` with no
// `data-lang` stays as it is.
//
//   pnpm site:highlight

import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const page = join(repoRoot, 'docs', 'site', 'index.html')

// Each token gets the name of a colour (`--shiki-token-keyword`), and docs/site/site.css gives the
// names the code colours of the Workbench. Each colour meets WCAG AA on the background of the code
// (scripts/site.test.mjs checks it).
// Prettier can put the attribute on a line of its own: `<pre\n  data-lang="bash"\n>`.
const BLOCK = /(<pre\s+data-lang="([\w-]+)"\s*>)<code>([\s\S]*?)<\/code><\/pre>/g

/** The text of a block: no tags, and the entities that Shiki and the page use decoded. */
const decode = fragment =>
  fragment
    .replace(/<[^>]+>/g, '')
    .replace(/&#x3C;|&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&#x26;|&amp;/g, '&')

/** The page, with each `<pre data-lang>` block highlighted. Shiki comes from the guide. */
export async function highlightPage(html) {
  const require = createRequire(join(repoRoot, 'docs-app', 'package.json'))
  const { codeToHtml, createCssVariablesTheme } = await import(
    pathToFileURL(require.resolve('shiki')).href
  )
  const theme = createCssVariablesTheme({ name: 'workbench', variablePrefix: '--shiki-' })
  const blocks = [...html.matchAll(BLOCK)]
  const highlighted = await Promise.all(
    blocks.map(async ([, open, lang, body]) => {
      const shiki = await codeToHtml(decode(body), {
        lang,
        theme,
      })
      return `${open}<code>${shiki.match(/<code>([\s\S]*)<\/code>/)[1]}</code></pre>`
    }),
  )
  let index = 0
  return html.replace(BLOCK, () => highlighted[index++])
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  writeFileSync(page, await highlightPage(readFileSync(page, 'utf8')))
  console.log('docs/site/index.html')
}
