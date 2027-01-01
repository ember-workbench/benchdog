// Builds the engine from the source of the app (apps/dashboard/app): there is one copy of the code.
// The engine has the controllers, routes, services and templates of the app. It does not have what a
// host gives: the page (index.html), the color scheme, the config and the service `benchdog-host`.
import { existsSync, globSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { babel } from '@rollup/plugin-babel'
import { Addon } from '@embroider/addon-dev/rollup'

const APP = resolve(import.meta.dirname, '../../apps/dashboard/app')
const SRC = resolve(import.meta.dirname, 'src')
const MODULES = '\0benchdog:modules'
const ROOT = '[data-benchdog-root]'

const addon = new Addon({ srcDir: 'src', destDir: 'dist' })
const require = createRequire(import.meta.url)
const read = file => readFileSync(file, 'utf8')

/** The file of an import with or without its extension. */
const fileOf = path =>
  [path, `${path}.ts`, `${path}.gts`].find(file => /\.\w+$/.test(file) && existsSync(file))

const app = {
  name: 'benchdog:app',
  resolveId(id, importer) {
    if (id === 'benchdog:modules') return MODULES
    if (id === './benchdog.css') return { id, external: true }
    if (id.startsWith('benchdog-dashboard/'))
      return fileOf(join(APP, id.slice('benchdog-dashboard/'.length)))
    if (id.startsWith('.') && importer?.startsWith(APP)) return fileOf(join(dirname(importer), id))
    return null
  },
  load(id) {
    if (id === MODULES) return moduleMap()
    if (id.endsWith('.svg'))
      return `export default ${JSON.stringify(`data:image/svg+xml,${encodeURIComponent(read(id))}`)}`
    return null
  },
  generateBundle() {
    const css = [tokens(), read(join(APP, 'styles/app.css'))].join('\n')
    this.emitFile({ type: 'asset', fileName: 'benchdog.css', source: css })
    // It has only types and no import, so it is also a declaration file.
    this.emitFile({ type: 'asset', fileName: 'host.d.ts', source: read(join(APP, 'host.ts')) })
  },
}

/**
 * The tokens of Joinery on the root of the engine, for the two color schemes. The dashboard changes
 * only some of them, and the host can have its own values for the others. Joinery also makes tokens
 * from tokens (`--radius-md` from `--radius`) at `:root`, where they have the values of the host.
 */
function tokens() {
  const joinery = read(require.resolve('@ember-joinery/ember/joinery.css'))
  const derived = [...joinery.matchAll(/^ {2}:where\((?::root|\.dark)\) \{\n[\s\S]*?^ {2}\}/gm)]
  const base = read(require.resolve('@ember-joinery/ember/tokens.css'))
  const css = `${base}\n@layer joinery {\n${derived.map(([block]) => block).join('\n')}\n}\n`
  const scoped = css
    .replaceAll(/:root\b/g, ROOT)
    .replaceAll(/^\.dark \{/gm, `:where(.dark) ${ROOT} {`)
    .replaceAll(':where(.dark) {', `:where(.dark ${ROOT}) {`)
  if (derived.length < 2 || scoped.split(ROOT).length < 5)
    throw new Error('The tokens of Joinery have a new form. Change tokens() in rollup.config.mjs.')
  return scoped
}

/** The modules of the resolver of the engine, by their path. A file of `src` wins. */
function moduleMap() {
  const files = new Map()
  for (const folder of [APP, SRC])
    for (const file of globSync('{controllers,routes,services,templates}/**/*.{ts,gts}', {
      cwd: folder,
    }))
      files.set(file, join(folder, file))
  files.delete('services/benchdog-host.ts')
  const entries = [...files].sort()
  return [
    ...entries.map(([, file], i) => `import * as m${i} from ${JSON.stringify(file)}`),
    `export default { ${entries.map(([name], i) => `'./${name}': m${i}`).join(', ')} }`,
  ].join('\n')
}

export default {
  // An import that no dependency has is an error here, not in the build of a host.
  onwarn(warning) {
    throw new Error(warning.message)
  },
  output: addon.output(),
  plugins: [
    app,
    addon.publicEntrypoints(['engine.js', 'routes.js']),
    addon.dependencies(),
    babel({
      extensions: ['.js', '.gjs', '.ts', '.gts'],
      babelHelpers: 'bundled',
      configFile: resolve(import.meta.dirname, 'babel.config.json'),
    }),
    addon.gjs(),
    addon.clean(),
  ],
}
