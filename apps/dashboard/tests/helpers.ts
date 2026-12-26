import {
  MemoryApprovalStore,
  MemoryMetricStore,
  MemoryObserveConfigStore,
  MemoryStore,
  MemoryUsageStore,
} from '@benchdog-ts/core'
import { MemoryObserveStore } from '@benchdog-ts/observe'
import type { Expression, Flag, GroupRegistry } from '@benchdog-ts/core'
import { createAdminApi } from '@benchdog-ts/admin-api'
import { authzAdmin } from '@benchdog-ts/admin-api/authz'
import { MemoryGrantStore } from '@benchdog-ts/authz'
import type { Policy } from '@benchdog-ts/authz'
import type { AudienceOptions, References, Role } from '@benchdog-ts/admin-api'
import { click, fillIn, triggerKeyEvent } from '@ember/test-helpers'
import type { TestContext } from '@ember/test-helpers'
import axe from 'axe-core'

import { migrateApi } from 'benchdog-dashboard/demo-migrate'
import type { DemoMigration } from 'benchdog-dashboard/demo-migrate'
import type ApiService from 'benchdog-dashboard/services/api'

export interface Backend {
  store: MemoryStore
  usage: MemoryUsageStore
  /** The approvals of the protected environments. */
  approvals: MemoryApprovalStore
  /** The signed-in user. Change it before `visit` to test another role. */
  user: { id: string; name?: string }
  roles: Record<string, Record<string, Role>>
  /** The code references for `GET /references`. Without them, the API gives 404. */
  references?: References
  /** The groups that the app has in code. Add to this object before `visit`. */
  groups: GroupRegistry
  /** The `audience` option of the API. Add to this object before `visit`. */
  audience: AudienceOptions
  /** Set it before `visit` for a backend that does not have the audience API. */
  noAudience?: boolean
  /** The Observe data. Put OTLP data in it before `visit`. */
  observe: MemoryObserveStore
  observeConfig: MemoryObserveConfigStore
  /** Set it before `visit` for a backend with no Observe routes. */
  noObserve?: boolean
  /**
   * Set it before `visit` for a backend of before WI-2 of the console API data PRD: its
   * `GET /observe/events` gives no `users`.
   */
  noEventUsers?: boolean
  /** The alerts that the API sent: `<url> <body>` for Slack and webhooks, `<to> <subject>` for email. */
  alertsSent: string[]
  /** The authz store of the `/authz` routes (A8). */
  authzStore: MemoryGrantStore
  /** The metric samples and the guards of the Health page (Kiln Tracker WI-17). */
  metrics: MemoryMetricStore
  /** Set it before `visit` for a backend with no metric store. */
  noMetrics?: boolean
  /** Set it before `visit` for a backend that does not have Authz. */
  noAuthz?: boolean
  /** The migrations of Benchdog Migrate. Without them, the Migrate API gives 404. */
  migrations?: DemoMigration[]
  seed(env: string, flag: Flag): Promise<void>
  seedSegment(env: string, name: string, expression: Expression): Promise<void>
}

/** The code policy of the host app in the tests of the Access pages. */
export const ACCESS_POLICY: Policy = {
  roles: { viewer: { permissions: ['invoice.read'] }, accountant: { permissions: ['invoice.*'] } },
  rules: [
    {
      name: 'freeze',
      effect: 'deny',
      permissions: ['invoice.approve'],
      when: { eq: [{ ref: 'context.freeze' }, true] },
    },
  ],
}

/** Points the dashboard at the real admin API handler, with a store in memory. */
export function setupBackend(hooks: NestedHooks): () => Backend {
  let backend: Backend
  hooks.beforeEach(function (this: TestContext) {
    // The replay page keeps its layout in the browser (FR-17, FR-18), and the sidebar its rail and
    // its groups (FR-20), and the trace page its view (DEC-1 of the code links PRD): each test
    // starts with none.
    for (const key of Object.keys(localStorage))
      if (
        key.startsWith('benchdog.trace.') ||
        key === 'benchdog.root' ||
        key === 'benchdog.editor' ||
        key.startsWith('benchdog.replay.split') ||
        key.startsWith('benchdog.sidebar') ||
        key === 'benchdog.replay.trace' ||
        key === 'benchdog.replay.trail'
      )
        localStorage.removeItem(key)
    const store = new MemoryStore()
    const usage = new MemoryUsageStore()
    const approvals = new MemoryApprovalStore()
    backend = {
      store,
      usage,
      approvals,
      user: { id: 'alice', name: 'Alice' },
      roles: {
        alice: { development: 'admin', production: 'admin', regulated: 'admin' },
        val: { development: 'viewer', production: 'viewer', regulated: 'viewer' },
        eve: { development: 'editor', production: 'viewer', regulated: 'editor' },
        amy: { regulated: 'approver' },
      },
      groups: {},
      audience: {},
      observe: new MemoryObserveStore(),
      observeConfig: new MemoryObserveConfigStore(),
      alertsSent: [],
      authzStore: new MemoryGrantStore(),
      metrics: new MemoryMetricStore(),
      seed: async (env, flag) => {
        await store.write(
          env,
          { kind: 'putFlag', flag },
          { actor: { id: 'seed' }, source: 'code', reason: 'seed' },
        )
      },
      seedSegment: async (env, name, expression) => {
        await store.write(
          env,
          { kind: 'putSegment', name, expression },
          { actor: { id: 'seed' }, source: 'code', reason: 'seed' },
        )
      },
    }
    const options = {
      store,
      metrics: backend.metrics,
      environments: [
        { name: 'development', promotesTo: 'production' },
        { name: 'production' },
        { name: 'regulated', protected: true },
      ],
      usage,
      approvals,
      authenticate: () => backend.user,
      roleFor: (user: { id: string }, env: string) => backend.roles[user.id]?.[env] ?? null,
      basePath: '/api',
      groups: backend.groups,
      audience: backend.audience,
      authz: authzAdmin({ store: backend.authzStore, policy: ACCESS_POLICY }),
    }
    const handle = createAdminApi(options)
    const withObserve = createAdminApi({
      ...options,
      observe: backend.observe,
      privacy: backend.observe,
      sourceMaps: backend.observe,
      observeConfig: backend.observeConfig,
      alertFetch: async (url: string, init: RequestInit) => {
        backend.alertsSent.push(`${url} ${String(init.body)}`)
        return new Response(null, { status: 200 })
      },
      sendEmail: async (email: { to: string; subject: string }) =>
        void backend.alertsSent.push(`${email.to} ${email.subject}`),
    })
    const withReferences = createAdminApi({
      ...options,
      references: async () => backend.references!,
    })
    const api = this.owner.lookup('service:api') as ApiService
    api.use(async (url, init) => {
      const path = new URL(url).pathname
      // Benchdog Migrate: the API in memory, with the role of the user in `development`.
      if (path.startsWith('/api/migrate/')) {
        const migrate = migrateApi({
          migrations: backend.migrations ?? [],
          basePath: '/api/migrate',
          user: () => backend.user.id,
          role: () => backend.roles[backend.user.id]?.['development'] ?? null,
        })
        const answer = backend.migrations ? await migrate(new Request(url, init)) : null
        return answer ?? new Response(null, { status: 404 })
      }
      if (backend.noAudience && /\/(audience|actors|check)$/.test(path))
        return new Response(null, { status: 404 })
      if (backend.noMetrics && /\/(guards|metrics)$/.test(path))
        return new Response(null, { status: 404 })
      if (backend.noAuthz && path.includes('/api/authz/'))
        return new Response(null, { status: 404 })
      const response = await (
        backend.references && path.endsWith('/references')
          ? withReferences
          : backend.noObserve
            ? handle
            : withObserve
      )(new Request(url, init))
      if (backend.noEventUsers && path.endsWith('/observe/events')) {
        const { users: _users, ...counts } = (await response.json()) as Record<string, unknown>
        return Response.json(counts)
      }
      if (!backend.noAudience || !path.endsWith('/capabilities')) return response
      const { audience: _audience, ...rest } = (await response.json()) as Record<string, unknown>
      return Response.json(rest)
    })
  })
  return () => backend
}

export const field = (path: string, control = 'input, textarea') =>
  `[data-test-fw-field="${path}"] :is(${control})`

/** Chooses who gets the flag of the flag page: the one control for it (Off, Targeted, Everyone). */
export const chooseServing = (mode: 'off' | 'targeted' | 'everyone') =>
  click(`[data-test-serving] [data-test-option="${mode}"]`)

/** The choice that is on in the serving control. */
export const servingChoice = () =>
  document.querySelector<HTMLElement>('[data-test-serving] [aria-pressed="true"]')?.dataset
    .testOption

/** Types an id in a chip field, then adds it with Enter. */
export async function addActor(id: string, input = '[data-test-fw-field="actors"] input') {
  await fillIn(input, id)
  await triggerKeyEvent(input, 'keydown', 'Enter')
}

/**
 * Shows the app in the dark or the light theme. The `.dark` class on `<html>` sets the theme
 * (`app/app.ts`), as `auditA11y` does. Each test that calls it must set `light` again at its end.
 */
export function setColorScheme(scheme: 'light' | 'dark') {
  document.documentElement.classList.toggle('dark', scheme === 'dark')
}

/**
 * Runs axe on the rendered app, in the light scheme and in the dark scheme. Each violation fails
 * the test, with the scheme, the rule and the element. No rule is off. Add an exclusion for one
 * rule and one selector here, with its reason.
 */
export async function auditA11y(assert: Assert) {
  // QUnit gives its report `role="main"`. The app has the one `main` that the page must have.
  document.getElementById('qunit')?.removeAttribute('role')
  const root = document.documentElement
  const wasDark = root.classList.contains('dark')
  const found: string[] = []
  for (const dark of [false, true]) {
    // The `.dark` class sets the scheme (`app/app.ts`), so the two schemes do not need two browsers.
    root.classList.toggle('dark', dark)
    // A color that has a transition must get to its end before axe reads it.
    await Promise.all(document.getAnimations().map(a => a.finished.catch(() => null)))
    const { violations } = await axe.run('#ember-testing')
    for (const v of violations)
      for (const n of v.nodes)
        found.push(`${dark ? 'dark' : 'light'} ${v.id}: ${n.target.join(' ')}\n${n.failureSummary}`)
  }
  root.classList.toggle('dark', wasDark)
  assert.deepEqual(found, [], 'axe finds no accessibility violation')
}
