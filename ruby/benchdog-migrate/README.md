# benchdog-migrate

The Ruby core of Benchdog Migrate. It has the phase machine, the plan rules, the backfill
decisions and the compare rules of a data migration. It passes the same vectors as the
TypeScript core (`spec/vectors/migrate`).

The core is pure logic. It reads no database and no flag store. It uses only the standard
library. The runtime for Rails is a second entry point: see "The Rails runtime".

```ruby
require "benchdog/migrate"

policy = Benchdog::Migrate.verify_policy(plan) # the plan is a hash with string keys
state = { "phase" => "planned", "status" => "active" }
request = {
  "action" => "advance", "to" => "expanded",
  "actor" => { "kind" => "person", "id" => "ana" },
  "facts" => { "expandApplied" => true }
}

Benchdog::Migrate.transition(state, request, policy)
# => { "ok" => true, "phase" => "expanded", "status" => "active" }
```

Each value is a hash with string keys, in the shape of the JSON vectors. A result that is not
ok has a `code`. The code `gate_failed` also has `missing`, the gates that are not open.

## Functions

| Function | Result |
| --- | --- |
| `transition(state, request, policy)` | The next phase and status, or the code of the refusal. |
| `gate_open?(gate, facts, policy)` | `true` when the facts open the gate. |
| `next_phase(phase)` | The phase after `phase`, or `nil` at the end. |
| `behaviour(phase, status, variant)` | The write mode, the authority, the read mode, and if the backfill can run. |
| `validate_plan(plan)` | The codes of the rules that the plan breaks. |
| `backfill_config(plan)` | The backfill settings of the plan, with the defaults. |
| `verify_policy(plan)` | What the gates ask for, from the `verify` section of the plan. |
| `source_store(plan)`, `target_store(plan)` | The store that the plan reads from or writes to. |
| `next_batch(job, config, signals)` | Run a batch, wait, or pause. |
| `compare_values(expected, actual, rules = {})` | `true` when the two values are the same under the rules. |

The constants `PHASES`, `STATUSES`, `GATES`, `AUTOMATION_OK`, `APPROVAL`, `RETREATS`,
`ROLLBACK_FROM` and `CAPABILITIES` hold the tables of the spec. `SPEC_VERSION` is the version
in `spec/MIGRATE_VERSION`.

## Rules to know

- A person moves a migration forward. Automation takes only the edges in `AUTOMATION_OK` and
  the edges back.
- A fact that is not there closes its gate. Do not guess a fact.
- `validate_plan` takes a plan that the JSON Schema accepts. It does not check the schema.
- `compare_values` trims and changes case for ASCII characters only. A boolean is not a number.

## Tests

```bash
bundle install
bundle exec rubocop
bundle exec steep check
bundle exec rspec
```

## The Rails runtime

`require "benchdog/migrate/rails"` adds the runtime for ActiveRecord. It needs the files that
`benchdog migrate init` and `benchdog migrate compile` write: the ledger migration, the expand
and contract migrations, and `benchdog/migrate/<id>.lock.json`. PostgreSQL is the engine of
this version.

In a Rails app, the Railtie loads the manifests, adds the dual-write hooks to the model of each
plan, and starts the heartbeat of the writer rows.

| Part | What it does |
| --- | --- |
| Dual write | A hook transform runs before the save. An expression transform runs in the database, in the transaction of the save. |
| Bulk guard | `update_all`, `update_columns`, `insert_all` and `upsert_all` make the rows equal again. |
| `Benchdog::Migrate.read(id, key:, old:, new:)` | Reads the side that the phase selects. In the shadow mode it compares the two sides. |
| `Benchdog::Migrate.mode_of(id)` | The write mode, the authority and the read mode now. |
| `Benchdog::Migrate.backfill_runner(id).run` | Copies the old side in key ranges, with the throttles of the plan. |
| `Benchdog::Migrate::BackfillJob` | The same backfill as a Sidekiq job, when the app has Sidekiq. |
| `Benchdog::Migrate.verifier(id).run` | Runs the invariants and the full diff, and records each result. |
| `Benchdog::Migrate.control(id)` | Moves the phase: `advance`, `retreat`, `rollback`, `change`, `ramp`. |
| `Benchdog::Migrate.guard!` | The ledger guard of the contract migration. |

The command line does the same work:

```bash
bundle exec benchdog-migrate plan
bundle exec benchdog-migrate status split_customer_name
bundle exec benchdog-migrate advance split_customer_name --actor ana
bundle exec benchdog-migrate backfill split_customer_name
bundle exec benchdog-migrate verify split_customer_name
bundle exec benchdog-migrate ramp split_customer_name 10
bundle exec benchdog-migrate advance split_customer_name --actor ana --approved-by ben
bundle exec benchdog-migrate events split_customer_name
```

A person moves a migration forward. The cut over and the cleanup need a second person
(`--approved-by`). Automation (`--automation`) takes only the edges that do not change what the
app reads or writes.

### Deploy phases

A contract migration is a post-deploy migration: it removes columns that the old code reads.
Its ledger guard stops it when the phase is not `cleanup_merged`. Do not run `db:migrate` in
the deploy. Run the two tasks:

```bash
bin/rails benchdog:migrate:pre    # before the new code is live
bin/rails benchdog:migrate:post   # after the new code is live
```

A migration of the app is post-deploy when it has the comment `# benchdog:phase post`.
`benchdog migrate lint` gives an error for a removal or a rename that is not post-deploy.

Limits of this version:

- A process that does not have this gem is not in the writer rows. Deploy the gem before the
  plan.
- The bulk guard reads the keys of the relation before `update_all`. Do not use it for a very
  large relation in a dual-write phase.
- The full diff of an expression transform is exact: the compare rules of the plan apply to
  hook transforms and to shadow reads.

The runtime specs need PostgreSQL: `BENCHDOG_TEST_POSTGRES_URL=postgresql://... bundle exec rspec`.

### The admin API and approvals

The Rails engine of Benchdog mounts the admin API at `/benchdog/api/migrate` when the app has
this gem. The dashboard uses it. It uses the `authenticate` and `role_for` settings of the engine.

| Request                           | Role     | Result                                         |
| --------------------------------- | -------- | ---------------------------------------------- |
| `GET /migrations`                 | viewer   | The migrations, with phase, status and percent |
| `GET /migrations/:id`             | viewer   | Gates, checks, jobs, writers, events           |
| `POST /migrations/:id/actions`    | editor   | Runs one action                                |
| The action `approve`              | approver | Approves the request of a different person     |

The actions are `advance`, `retreat`, `rollback`, `pause`, `resume`, `retry`, `ramp`, `request`,
`withdraw`, `approve`, `verify` and `backfill`. A refused action gives status 409 with the code
`REFUSED`, the refusal code and the gates that are missing.

The cut over and the cleanup need two persons. The first person sends `request`. A different
person with the approver role sends `approve`. The ledger keeps both events.

The guard of the reads runs with the heartbeat. It moves the migration back to `verifying` when
the shadow mismatch rate is above the policy. To send the shadow counts to Benchdog Observe:

```ruby
Benchdog::Migrate.configure do |config|
  config.on_shadow = ->(id, compared, mismatches) {
    tracker.track("migrate.shadow", "migration" => id, "compared" => compared, "mismatches" => mismatches)
  }
end
```

### Sync triggers, MySQL and SQLite

A plan with `sync: { mode: trigger }` keeps the two sides equal with database triggers. The
expand migration makes them, and the contract migration removes them. The app needs no dual
write code. A write that does not go through the models also stays in sync.

`sync: { triggerNet: true }` keeps the app dual write and adds the triggers as a safety net.

The runtime works on PostgreSQL, MySQL and SQLite. The throttle signals are for PostgreSQL only.
The MySQL specs run when `BENCHDOG_TEST_MYSQL_URL` is set.

### Plans with two tables

The shape `move_field` moves columns to a table that is there. `target.joinKey` is the column of
that table with the key of the source row. The shape `table_rewrite` makes a new table with the
key of the old table, and its contract migration drops the old table.

The manifest has the two models: `host.model` and `host.targetModel`. The runtime adds the dual
write to each of them. Before the cut over, a write to the old model goes to the new table.
After the cut over, a write to the new model goes to the old table. In a table rewrite, a delete
goes to the other table too, and the ledger keeps a tombstone for it.

The full diff of a table rewrite also finds each row of the new table that has no row in the
old table. Sync triggers are not available for these shapes: use `sync: { mode: app }`.
