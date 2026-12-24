# Operate a migration

Use the CLI of the runtime, or the Migrations page of the dashboard. The two use the same
control, the same gates and the same ledger.

| Runtime    | CLI                                 |
| ---------- | ----------------------------------- |
| Rails      | `bundle exec benchdog-migrate`      |
| Django     | `python manage.py benchdog_migrate` |
| SQLAlchemy | `benchdog-migrate`                  |
| Node       | `npx benchdog-migrate`              |

## Commands

| Command                     | What it does                                                 |
| --------------------------- | ------------------------------------------------------------ |
| `plan`                      | Registers each manifest in the ledger.                       |
| `status [<id>]`             | Shows the phase, the status and the gates of the next phase. |
| `advance <id>`              | Goes to the next phase, when its gates are open.             |
| `retreat <id> --to <phase>` | Goes back to an earlier phase.                               |
| `rollback <id>`             | Ends the migration. The app uses only the old side.          |
| `pause <id>`, `resume <id>` | Stops and starts the backfill and the automation.            |
| `ramp <id> <percent>`       | Sets the percent of the reads that use the new side.         |
| `backfill <id>`             | Runs the backfill in this process.                           |
| `verify <id>`               | Runs the invariants and the full diff.                       |
| `events <id>`               | Shows the audit trail.                                       |

## A refused step

When a gate is not open, the control refuses the step and names the gate.

| Gate                | What to do                                                     |
| ------------------- | -------------------------------------------------------------- |
| `expand_applied`    | Run the expand migration.                                      |
| `writers_ready`     | Deploy the code with the manifest to each service that writes. |
| `invariants_passed` | Run `verify`. Fix the rows that it names.                      |
| `full_diff_passed`  | Run `verify`. A mismatch names sample keys.                    |
| `shadow_mismatches` | Wait for more reads, or find why the two sides are not equal.  |
| `reads_at_100`      | Ramp the reads to 100.                                         |
| `soak_elapsed`      | Wait for the soak time of the plan.                            |
| `cleanup_deployed`  | Deploy the cleanup. See the cleanup page.                      |

## Approvals

The cut over and the cleanup need two persons. In the dashboard, the first person asks for the
phase. A different person with the approver role approves. With the CLI, give the second
person: `advance <id> --approved-by <name>`.

## The guard of the reads

While the reads ramp, the runtime compares the two sides for a sample of the reads. When the
mismatch rate is above the policy of the plan, automation moves the migration back to
`verifying`, and the reads go to the old side. The audit trail shows the cause.

## Go back

- `retreat` moves to an earlier phase. Use it to run the backfill or the checks again.
- `rollback` ends the migration before the cleanup. The old side is correct, because the
  reverse dual write kept it.
- After `cleanup_merged` there is no way back without a restore.
