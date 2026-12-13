# @benchdog-ts/migrate

The TypeScript core of Benchdog Migrate. Migrate moves a field or a table to a new form while
the app runs. It adds a plan, a ledger and a phase machine to the migrator that the app already
has.

This package is pure logic. It has no I/O.

- `transition(state, request, policy)` is the phase machine. A person moves a migration
  forward. Automation takes only the edges that do not change what the app reads or writes, and
  the edges back.
- `behaviour(phase, status, variant)` gives what the app writes and reads in a phase.
- `validatePlan(plan)` gives the codes of the rules that a plan breaks.
- `backfillConfig(plan)` and `verifyPolicy(plan)` give the settings of a plan, with the defaults.
- `nextBatch(job, config, signals)` tells the backfill runner to run a batch, to wait or to pause.
- `compareValues(expected, actual, rules)` compares the old side with the new side.

The Ruby gem `benchdog-migrate` and the Python package `benchdog-migrate` have the same
functions. The three cores pass the same vectors in `spec/vectors/migrate/`. The JSON Schema of
a plan is `spec/schema/migrate/plan.schema.json`.

## Phases

`planned`, `expanded`, `dual_writing`, `backfilling`, `backfilled`, `verifying`,
`reads_ramping`, `cut_over`, `soaking`, `cleanup_merged`, `contracted`, `closed`. The second end
state is `rolled_back`. Each migration also has a status: `active`, `paused` or `failed`.

```ts
import { behaviour, transition, verifyPolicy } from '@benchdog-ts/migrate'

const result = transition(
  { phase: 'verifying', status: 'active' },
  { action: 'advance', to: 'reads_ramping', actor: { kind: 'person', id: 'ana' }, facts },
  verifyPolicy(plan),
)
if (!result.ok) console.log(result.code, result.missing)

behaviour('reads_ramping', 'active', 'new') // { write: 'both', authority: 'old', read: 'new', backfill: false }
```

## Licence

MIT.
