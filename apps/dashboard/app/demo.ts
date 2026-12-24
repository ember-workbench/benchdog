// The live demo: the real admin API and a store in memory, in the browser. The site and the guide
// use it through `<meta name="benchdog-api" content="demo:memory">`. Nothing leaves the page.
import { createAdminApi } from '@benchdog-ts/admin-api'
import { authzAdmin } from '@benchdog-ts/admin-api/authz'
import { MemoryGrantStore } from '@benchdog-ts/authz'
import type { Policy } from '@benchdog-ts/authz'
import { MemoryApprovalStore, MemoryStore } from '@benchdog-ts/core'
import type { Approval, Expression, Flag, GroupRegistry } from '@benchdog-ts/core'
import type { ActorMatch, AudienceOptions, References } from '@benchdog-ts/admin-api'

import { demoMigrations, migrateApi } from './demo-migrate.ts'
import { seedObserve } from './demo-observe.ts'

// Segments in staging. Rules and expression gates below use the first two.
const SEGMENTS: [string, Expression][] = [
  ['beta-testers', { Equal: [{ Property: 'beta' }, true] }],
  [
    'enterprise',
    {
      Any: [
        { Equal: [{ Property: 'plan' }, 'enterprise'] },
        { GreaterThanOrEqualTo: [{ Property: 'seats' }, 50] },
      ],
    },
  ],
  ['internal', { Equal: [{ Property: 'email_domain' }, 'example.com'] }],
  // An actor list: a segment that names each actor by `flipper_id`, which is the actor id.
  [
    'design-partners',
    {
      Any: [
        { Equal: [{ Property: 'flipper_id' }, 'org:2'] },
        { Equal: [{ Property: 'flipper_id' }, 'org:4'] },
      ],
    },
  ],
]

const DEMO_POLICY: Policy = {
  roles: {
    viewer: { permissions: ['invoice.read', 'project.read'] },
    accountant: { permissions: ['invoice.*'] },
  },
  rules: [
    {
      name: 'freeze-window',
      effect: 'deny',
      permissions: ['invoice.approve'],
      when: { eq: [{ ref: 'context.freeze' }, true] },
    },
    {
      name: 'owner-reads-own',
      effect: 'allow',
      permissions: ['invoice.read'],
      when: { eq: [{ ref: 'resource.attributes.ownerId' }, { ref: 'principal.id' }] },
    },
  ],
}

const SEED: [string, Flag, string][] = [
  [
    'staging',
    {
      key: 'new-checkout',
      owner: 'Payments Team',
      gates: { percentageOfActors: 25 },
      tags: ['client'],
    },
    'Start the ramp',
  ],
  [
    'staging',
    { key: 'dark-mode', owner: 'ana@example.com', gates: { boolean: true }, tags: ['client'] },
    'Ship dark mode',
  ],
  [
    'staging',
    {
      key: 'search-v2',
      owner: 'Search Team',
      gates: {
        actors: ['user:1', 'user:7'],
        groups: ['staff'],
        expression: {
          All: [
            { Equal: [{ Property: 'country' }, 'CA'] },
            { PercentageOfActors: [{ Property: 'flipper_id' }, 20] },
          ],
        },
      },
    },
    'Staff first',
  ],
  ['staging', { key: 'legacy-export', enabled: false }, 'Incident 812'],
  [
    'staging',
    {
      key: 'bulk-import',
      owner: 'Data Team',
      // The visual editor cannot show `Number`, so this gate opens as JSON.
      gates: { expression: { GreaterThan: [{ Number: { Property: 'account_age_days' } }, 30] } },
    },
    'Older accounts only',
  ],
  [
    'staging',
    {
      key: 'pricing-page',
      owner: 'Growth Team',
      type: 'string',
      variations: [
        { key: 'classic', value: 'classic' },
        { key: 'simple', value: 'simple' },
      ],
      offVariation: 'classic',
      onVariation: 'simple',
      rules: [
        { id: 'enterprise', expression: { Segment: 'enterprise' }, serve: { variation: 'simple' } },
        {
          id: 'beta-small-teams',
          expression: {
            All: [
              { Segment: 'beta-testers' },
              {
                Any: [
                  { Equal: [{ Property: 'plan' }, 'pro'] },
                  { LessThan: [{ Property: 'seats' }, 5] },
                ],
              },
            ],
          },
          serve: { variation: 'simple' },
        },
      ],
      fallthrough: {
        rollout: [
          { variation: 'classic', weight: 50 },
          { variation: 'simple', weight: 50 },
        ],
      },
    },
    'A/B test the pricing page',
  ],
  ['production', { key: 'dark-mode', gates: { boolean: true } }, 'Ship dark mode'],
]

// The groups that the app registers in code. Each predicate reads the actor id only.
const STAFF = ['user:1', 'user:7', 'user:42']
const GROUPS: GroupRegistry = {
  staff: actor => STAFF.includes(actor.id),
  admins: actor => actor.id === 'user:1',
  'beta-testers': actor => ['user:3', 'user:7', 'user:12', 'org:2'].includes(actor.id),
  trial: actor => ['org:4', 'org:6'].includes(actor.id),
}

// The actors that the actor field of the dashboard can find. The names are invented.
const ACTORS: ActorMatch[] = [
  { id: 'user:1', name: 'Ana Ferreira', note: 'ana@example.com' },
  { id: 'user:2', name: 'Bram de Vries', note: 'bram@example.com' },
  { id: 'user:3', name: 'Chidi Okafor', note: 'chidi@example.com' },
  { id: 'user:4', name: 'Dalia Haddad', note: 'dalia@example.com' },
  { id: 'user:5', name: 'Emil Lindqvist', note: 'emil@example.com' },
  { id: 'user:7', name: 'Farah Siddiqui', note: 'farah@example.com' },
  { id: 'user:9', name: 'Goro Tanaka', note: 'goro@example.com' },
  { id: 'user:12', name: 'Hana Novak', note: 'hana@example.com' },
  { id: 'user:18', name: 'Iker Mendoza', note: 'iker@example.com' },
  { id: 'user:23', name: 'Jude Abara', note: 'jude@example.com' },
  { id: 'user:31', name: 'Kiri Waititi', note: 'kiri@example.com' },
  { id: 'user:42', name: 'Lena Fischer', note: 'lena@example.com' },
  { id: 'org:1', name: 'Alder Bakery', note: 'Pro plan' },
  { id: 'org:2', name: 'Birch Logistics', note: 'Enterprise plan' },
  { id: 'org:3', name: 'Cedar Clinic', note: 'Pro plan' },
  { id: 'org:4', name: 'Dune Robotics', note: 'Trial' },
  { id: 'org:5', name: 'Elm Street Books', note: 'Free plan' },
  { id: 'org:6', name: 'Fjord Studio', note: 'Trial' },
]

const AUDIENCE: AudienceOptions = {
  groups: [
    { key: 'staff', description: 'The people who work at the shop' },
    { key: 'admins', description: 'The staff who can change each setting' },
    { key: 'beta-testers', description: 'The customers who asked for early features' },
    { key: 'trial', description: 'The accounts in a free trial' },
  ],
  actorTypes: [
    { type: 'user', label: 'A person' },
    { type: 'org', label: 'A customer account' },
    { type: 'device', label: 'A device' },
  ],
  lookupActors({ q = '', ids, type, limit }) {
    const text = q.toLowerCase()
    return ACTORS.filter(a =>
      ids
        ? ids.includes(a.id)
        : (!type || a.id.startsWith(`${type}:`)) &&
          (a.id.toLowerCase().includes(text) || a.name!.toLowerCase().includes(text)),
    ).slice(0, limit)
  },
}

// What `benchdog refs --json` prints for a small shop. No code uses `legacy-export`.
const REFERENCES: References = {
  root: '/Users/you/code/shop',
  generatedAt: '2026-12-01T09:30:00.000Z',
  references: {
    'new-checkout': [
      {
        file: 'app/controllers/checkout_controller.rb',
        line: 14,
        text: "if Benchdog.enabled?('new-checkout', current_user)",
      },
      {
        file: 'app/controllers/checkout_controller.rb',
        line: 52,
        text: "redirect_to new_checkout_path if Benchdog.enabled?('new-checkout', current_user)",
      },
      {
        file: 'frontend/app/components/cart-summary.gts',
        line: 31,
        text: '{{#if (flag "new-checkout")}}',
      },
    ],
    'dark-mode': [
      {
        file: 'frontend/app/routes/application.ts',
        line: 18,
        text: "document.body.classList.toggle('dark', this.flags.isEnabled('dark-mode'))",
      },
    ],
    'search-v2': [
      {
        file: 'app/services/search.rb',
        line: 7,
        text: "return SearchV2.new(query) if Benchdog.enabled?('search-v2', user)",
      },
      {
        file: 'frontend/app/components/search-box.gts',
        line: 9,
        text: '{{#if (flag "search-v2")}}',
      },
    ],
    'pricing-page': [
      {
        file: 'app/views/pricing/show.html.erb',
        line: 3,
        text: "<% if Benchdog.variation('pricing-page', current_user) == 'simple' %>",
      },
    ],
    'legacy-export': [],
  },
}

const MIN = 60_000
const HOUR = 60 * MIN

/** The store of the flags and the segments, with the log of a week. */
async function seedFlags(now: number): Promise<MemoryStore> {
  // The seed writes take past times, so that the audit log and the Observe data line up: the
  // flags were made a week ago, and `new-checkout` started its ramp 18 minutes ago. The card
  // error of the checkout story comes about 11 minutes later, so it shows a suspect change (FR-7).
  let seededAt: number | undefined = now - 7 * 24 * HOUR
  const store = new MemoryStore({ clock: () => seededAt ?? Date.now() })
  const audit = { actor: { id: 'demo', name: 'Demo' }, source: 'code' } as const
  for (const [name, expression] of SEGMENTS) {
    await store.write(
      'staging',
      { kind: 'putSegment', name, expression },
      { ...audit, reason: 'Seed the segments' },
    )
  }
  // The ramp of `new-checkout` is the last write, so the order of the log is the order of the times.
  const ramp = SEED.filter(([, flag]) => flag.key === 'new-checkout')
  for (const [env, flag, reason] of [...SEED.filter(s => !ramp.includes(s)), ...ramp]) {
    if (flag.key === 'new-checkout') seededAt = now - 18 * MIN
    await store.write(env, { kind: 'putFlag', flag }, { ...audit, reason })
  }
  // The changes of the user take the time of the click.
  seededAt = undefined
  return store
}

/** A change request of the demo, `ago` ms old. */
const requestOf = (
  flag: Flag,
  { requestedBy, reason, ago }: { requestedBy: string; reason: string; ago: number },
): Approval => ({
  id: `demo-${flag.key}-production`,
  environment: 'production',
  state: 'pending',
  requestedBy,
  requestedAt: new Date(Date.now() - ago).toISOString(),
  reason,
  decidedBy: null,
  change: { kind: 'putFlag', flag },
})

/**
 * Production is protected, as on the boards. One change waits there for a second person, so the
 * Approvals page, the pending pill and Approve show the flow. Ana asks; you can decide.
 */
async function seedApprovals(): Promise<MemoryApprovalStore> {
  const approvals = new MemoryApprovalStore()
  await approvals.create(
    requestOf(
      {
        key: 'new-checkout',
        owner: 'Payments Team',
        gates: { percentageOfActors: 25 },
        tags: ['client'],
      },
      {
        requestedBy: 'ana',
        reason: 'Staging is clean. Start the ramp in production.',
        ago: 6 * MIN,
      },
    ),
  )
  // One request that Bo rejected, for the Rejected chip of Approvals (console API data, FR-7).
  const rejected = requestOf(
    { key: 'dark-mode', gates: {} },
    {
      requestedBy: 'cara',
      reason: 'Turn dark mode off until the contrast fix ships.',
      ago: 26 * HOUR,
    },
  )
  await approvals.create(rejected)
  await approvals.decide('production', rejected.id, {
    state: 'rejected',
    decidedBy: 'bo',
    decisionReason: 'The fix is in review. Keep dark mode on.',
    decidedAt: new Date(Date.now() - 25 * HOUR).toISOString(),
  })
  return approvals
}

/** Authz for the Access pages: the roles of a sample invoicing app, and two grants. */
async function seedGrants(): Promise<MemoryGrantStore> {
  const grants = new MemoryGrantStore()
  const seed = { actor: { id: 'seed' }, source: 'code' as const, reason: 'Demo data' }
  await grants.grant({ subject: 'auth0|ana', role: 'accountant', tenant: 'org_acme' }, seed)
  await grants.grant({ subject: 'auth0|bo', role: 'viewer' }, seed)
  return grants
}

/** The admin API of the demo, with its data in this page. */
async function demoApi(basePath: string) {
  const now = Date.now()
  const store = await seedFlags(now)
  const approvals = await seedApprovals()
  const grants = await seedGrants()
  // The Observe data of the shop: traces, logs, RUM, events, an experiment, issues, replays.
  const { store: observe, config: observeConfig } = await seedObserve(now)
  return createAdminApi({
    authz: authzAdmin({ store: grants, policy: DEMO_POLICY }),
    store,
    observe,
    privacy: observe,
    sourceMaps: observe,
    observeConfig,
    environments: [
      { name: 'staging', promotesTo: 'production' },
      { name: 'production', protected: true },
    ],
    approvals,
    authenticate: () => ({ id: 'you', name: 'You' }),
    roleFor: () => 'admin',
    references: REFERENCES,
    groups: GROUPS,
    audience: AUDIENCE,
    basePath,
  })
}

/** A fetch function that sends each request to an admin API in this page. */
export async function demoFetch(
  base: string,
): Promise<(url: string, init: RequestInit) => Promise<Response>> {
  const basePath = new URL(base).pathname
  const handle = await demoApi(basePath)
  // Benchdog Migrate: four migrations in memory, beside the admin API.
  const migrate = migrateApi({
    migrations: demoMigrations(),
    basePath: `${basePath}/migrate`,
    user: () => 'you',
    role: () => 'admin',
  })
  return async (url, init) =>
    (await migrate(new Request(url, init))) ?? handle(new Request(url, init))
}
