import { readFile, readdir } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'

/** One place where code names a flag key. */
export interface Reference {
  file: string
  line: number
  text: string
}

const SOURCE = /\.(m?[jt]sx?|c[jt]s|g[jt]s|hbs|rb|erb|haml|slim|py|html|jinja2?|vue|svelte)$/
const SKIP = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'tmp',
  'vendor',
  'coverage',
  '.venv',
  '__pycache__',
])

async function* files(dir: string): AsyncGenerator<string> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) yield* files(path)
    else if (entry.isFile() && SOURCE.test(entry.name)) yield path
  }
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Finds each flag key in quotes (`'key'`, `"key"` or `` `key` ``) in the source files under
 * `dir`. It skips dependency and build folders. `paths` (directories under `dir`) limit the
 * search. Each file path stays relative to `dir`.
 */
export async function findReferences(
  dir: string,
  keys: string[],
  paths: string[] = ['.'],
): Promise<Record<string, Reference[]>> {
  const result: Record<string, Reference[]> = Object.fromEntries(keys.map(k => [k, []]))
  const patterns = keys.map(k => [k, new RegExp(`(['"\`])${escape(k)}\\1`)] as const)
  const found = new Set<string>()
  for (const sub of paths) for await (const path of files(join(dir, sub))) found.add(path)
  const sorted = [...found].sort()
  for (const path of sorted) {
    const lines = (await readFile(path, 'utf8')).split('\n')
    lines.forEach((text, i) => {
      for (const [key, pattern] of patterns) {
        if (pattern.test(text)) {
          result[key]!.push({
            file: relative(dir, path).split(sep).join('/'),
            line: i + 1,
            text: text.trim(),
          })
        }
      }
    })
  }
  return result
}

/** The keys of a flag set JSON file (`{ "flags": { ... } }`). */
export async function flagKeys(path: string): Promise<string[]> {
  const set = JSON.parse(await readFile(path, 'utf8')) as { flags?: Record<string, unknown> }
  return Object.keys(set.flags ?? {}).sort()
}

export { eventsCodegen } from './codegen.js'
export type { CodegenLanguage } from './codegen.js'
export { codeTelemetry } from './code.js'
export type { CodeCommandOptions } from './code.js'
export { parsePathMap, setReleaseCode } from './releases.js'
export type { ReleaseSetOptions } from './releases.js'
export { uploadSourceMaps } from './sourcemaps.js'
export type { UploadOptions } from './sourcemaps.js'
export { detectMigrator, migrateCompile, migrateInit, migrateLint } from './migrate.js'
export type {
  MigrateCompileOptions,
  MigrateInitOptions,
  MigrateLintOptions,
  MigrateResult,
} from './migrate.js'
export { RAILWAY_CLICKHOUSE_HOST, railwaySpec } from './railway.js'
export type { RailwaySpecOptions } from './railway.js'
