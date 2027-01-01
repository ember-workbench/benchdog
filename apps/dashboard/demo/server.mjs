// A local demo: the built dashboard and the real admin API on a store in memory, with some
// flags. Everyone is signed in as an admin. Run `pnpm build` first, then `pnpm dashboard:demo`.
import { MemoryStore } from '@benchdog-ts/core'
import { dashboardDir } from '@benchdog-ts/dashboard'
import { benchdog } from '@benchdog-ts/express'
import express from 'express'

const store = new MemoryStore()
const who = reason => ({ actor: { id: 'joe', name: 'Joe' }, source: 'code', reason })
const seed = (env, flag, reason) => store.write(env, { kind: 'putFlag', flag }, who(reason))

await seed(
  'staging',
  { key: 'new-checkout', gates: { percentageOfActors: 25 }, tags: ['client'] },
  'Start the ramp',
)
await seed(
  'staging',
  { key: 'dark-mode', gates: { boolean: true }, tags: ['client'] },
  'Ship dark mode',
)
await seed(
  'staging',
  { key: 'search-v2', gates: { actors: ['user:1', 'user:7'], groups: ['staff'] } },
  'Staff first',
)
await seed('staging', { key: 'legacy-export', enabled: false }, 'Incident 812')
await seed(
  'staging',
  {
    key: 'pricing-page',
    type: 'string',
    variations: [
      { key: 'classic', value: 'classic' },
      { key: 'simple', value: 'simple' },
    ],
    offVariation: 'classic',
    onVariation: 'simple',
    fallthrough: {
      rollout: [
        { variation: 'classic', weight: 50 },
        { variation: 'simple', weight: 50 },
      ],
    },
  },
  'A/B test the pricing page',
)
await seed('production', { key: 'dark-mode', gates: { boolean: true } }, 'Ship dark mode')

// The groups and the audience of the live demo (`app/demo.ts`), with fewer actors.
const STAFF = ['user:1', 'user:7', 'user:42']
const groups = {
  staff: actor => STAFF.includes(actor.id),
  admins: actor => actor.id === 'user:1',
  'beta-testers': actor => ['user:3', 'user:7', 'user:12', 'org:2'].includes(actor.id),
  trial: actor => ['org:4', 'org:6'].includes(actor.id),
}
const ACTORS = [
  { id: 'user:1', name: 'Ana Ferreira', note: 'ana@example.com' },
  { id: 'user:3', name: 'Chidi Okafor', note: 'chidi@example.com' },
  { id: 'user:7', name: 'Farah Siddiqui', note: 'farah@example.com' },
  { id: 'user:12', name: 'Hana Novak', note: 'hana@example.com' },
  { id: 'user:42', name: 'Lena Fischer', note: 'lena@example.com' },
  { id: 'org:2', name: 'Birch Logistics', note: 'Enterprise plan' },
  { id: 'org:4', name: 'Dune Robotics', note: 'Trial' },
  { id: 'org:6', name: 'Fjord Studio', note: 'Trial' },
]
const audience = {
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
          (a.id.toLowerCase().includes(text) || a.name.toLowerCase().includes(text)),
    ).slice(0, limit)
  },
}

const app = express()
app.use(
  '/benchdog/api',
  benchdog({
    store,
    environments: [{ name: 'staging', promotesTo: 'production' }, { name: 'production' }],
    authenticate: () => ({ id: 'joe', name: 'Joe' }),
    roleFor: () => 'admin',
    groups,
    audience,
  }),
)
app.use('/benchdog', express.static(dashboardDir))
const port = Number(process.env.PORT ?? 4600)
app.listen(port, '127.0.0.1', error => {
  if (error) throw error
  console.log(`Benchdog demo: http://127.0.0.1:${port}/benchdog/`)
})
