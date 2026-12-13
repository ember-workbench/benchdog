// The site shows the shared Ember Workbench "Works on" rack at the top of #servers: a gem for each
// host that a server package plugs into. Its source is workbench-works-on.json.
// `node scripts/workbench-works-on/works-on.mjs` writes it, and `--registries` updates the versions.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

test('the Works on rack is current, and each entry names a package folder of the repo', async () => {
  assert.ok(
    existsSync(new URL('../workbench-works-on.json', import.meta.url)),
    'workbench-works-on.json is missing',
  )
  const { check } = await import('./workbench-works-on/works-on.mjs')
  assert.deepEqual(check(ROOT), [])
})

// A host is in the rack one time. So a second package for the same host is not in the list: the
// directory-* packages, authz-prisma, and benchdog-otel for Ruby and Python. The cores, the
// admin API and the front-end packages plug into no host.
test('the rack has a package for each framework, job runner, store, IdP, engine and telemetry host', () => {
  const config = JSON.parse(
    readFileSync(new URL('../workbench-works-on.json', import.meta.url), 'utf8'),
  )
  const paths = config.shelves.flatMap(shelf => shelf.entries.map(entry => entry.path)).sort()
  assert.deepEqual(paths, [
    'packages/authz-casbin',
    'packages/authz-cerbos',
    'packages/authz-drizzle',
    'packages/authz-opa',
    'packages/authz-openfga',
    'packages/express',
    'packages/fastify',
    'packages/hono',
    'packages/identity-auth0',
    'packages/identity-clerk',
    'packages/identity-firebase',
    'packages/identity-oidc',
    'packages/identity-supabase',
    'packages/identity-workos',
    'packages/kysely',
    'packages/nestjs',
    'packages/next',
    'packages/openfeature',
    'packages/otel',
    'packages/prisma',
    'packages/redis',
    'packages/remix',
    'python/benchdog-celery',
    'python/benchdog-django',
    'python/benchdog-fastapi',
    'python/benchdog-flask',
    'ruby/benchdog-flipper',
    'ruby/benchdog-rails',
    'ruby/benchdog-sidekiq',
  ])
})
