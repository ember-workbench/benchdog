# benchdog-migrate (Python)

The Python core of Benchdog Migrate, a part of [Benchdog](https://ember-workbench.dev/benchdog/).
Migrate moves data from an old shape to a new shape in phases, with no downtime. This package is
a port of the TypeScript core `@benchdog-ts/migrate`. It passes the shared vectors in
`spec/vectors/migrate/`.

The core is pure logic. It does not read a database and it does not write one. The caller
reads the facts and writes the result. It uses only the standard library.

`benchdog_migrate.django` is the runtime for Django. See [The Django runtime](#the-django-runtime).
`benchdog_migrate.sqlalchemy` is the runtime for SQLAlchemy and Alembic. See
[The SQLAlchemy and Alembic runtime](#the-sqlalchemy-and-alembic-runtime).

The package has:

- `transition`, the phase machine, with `gate_open` and `next_phase`.
- `behaviour`, which tells the app where to write and where to read in a phase.
- `validate_plan`, the plan rules that the JSON Schema cannot state.
- `backfill_config` and `verify_policy`, the settings of a plan with their defaults.
- `next_batch`, the pace of the backfill.
- `compare_values`, the compare of the old side with the new side.
- `CAPABILITIES`, what each store can do.

Data crosses the API as plain dicts. The keys are the same camelCase keys as the JSON vectors.
`benchdog_migrate.types` has a `TypedDict` for each shape.

## The phase machine

```python
from benchdog_migrate import transition

policy = {
    "fullDiff": False,
    "shadowReads": False,
    "minSamples": 0,
    "offlineBudget": 0,
    "shadowRate": 0,
    "soakHours": 24,
}
state = {"phase": "planned", "status": "active"}
request = {
    "action": "advance",
    "to": "expanded",
    "actor": {"kind": "person", "id": "ana"},
    "facts": {"expandApplied": True},
}
transition(state, request, policy)  # {"ok": True, "phase": "expanded", "status": "active"}
```

A refusal has a code: `{"ok": False, "code": "gate_failed", "missing": ["expand_applied"]}`.
A fact that is not there closes its gate. `False` is not `0`: a gate that needs a count of zero
does not accept a boolean.

A person moves a migration forward. Automation takes only the edges in `AUTOMATION_OK` and the
edges back. The edges in `APPROVAL` need the approval of a second person.

## What the app does

```python
from benchdog_migrate import behaviour

behaviour("reads_ramping", "active", "shadow")
# {"write": "both", "authority": "old", "read": "shadow", "backfill": False}
```

The third argument is the variation of the managed flag: `old`, `shadow` or `new`. Give `None`
when the flag store gives no answer. The app then reads the old side.

## A plan

```python
from benchdog_migrate import backfill_config, validate_plan, verify_policy

codes = validate_plan(plan)  # [] when the plan breaks no rule
config = backfill_config(plan)
policy = verify_policy(plan)
```

Check the plan against `spec/schema/migrate/plan.schema.json` first. `validate_plan` gives the
codes of the rules that the plan breaks, in a fixed order.

## The backfill

```python
from benchdog_migrate import next_batch

next_batch({"batchSize": 1000}, config, {"lastBatchMs": 400})
# {"action": "run", "batchSize": 1500, "sleepMs": 100}
```

The result is `run`, `wait` or `pause`. A signal that is not there does not stop the run.

## Compare

```python
from benchdog_migrate import compare_values

compare_values(" Ana ", "ana", {"trim": True, "caseInsensitive": True})  # True
compare_values(True, 1)  # False
```

Objects compare by key, in any order. Arrays compare in order. A boolean is not a number.
The `trim` and `caseInsensitive` rules use ASCII only, so each language gives the same result.

## The Django runtime

`benchdog_migrate.django` adds the runtime for Django. Install it with the `django` extra:

```bash
pip install "benchdog-migrate[django]"
```

It needs the files that `benchdog migrate init` and `benchdog migrate compile` write: the
ledger app, the expand and contract migrations, and `benchdog/migrate/<id>.lock.json`.
The engine is PostgreSQL, MySQL or SQLite. The database throttle signals are for PostgreSQL only.

Add the app to the settings:

```python
INSTALLED_APPS = [..., "benchdog_migrate.django"]

BENCHDOG_MIGRATE = {
    "MANIFEST_DIR": BASE_DIR / "benchdog" / "migrate",  # the default
    "SERVICE": "shop-web",
    "BUILD": os.environ.get("GIT_SHA", "dev"),
    "CACHE_TTL": 5,
    "WRITER_TTL": 90,
    "HEARTBEAT": True,
    "ENVIRONMENT": "production",
    "AUTHENTICATE": "shop.benchdog.authenticate",  # for the admin API
    "ROLE_FOR": "shop.benchdog.role_for",  # for the admin API
    "ENQUEUE": "shop.benchdog.enqueue",  # for the admin API
    "ON_SHADOW": "shop.benchdog.on_shadow",
}
```

Each setting is optional. When Django starts, the app loads the manifests and adds the
dual-write hooks to the model of each plan. It also starts the heartbeat thread of the writer
rows. A setting that is a callable takes the callable or its dotted path. Set `HEARTBEAT` to `False`, or `BENCHDOG_MIGRATE_HEARTBEAT=0`, to stop the thread. Do
this in the test settings.

| Part | What it does |
| --- | --- |
| Dual write | A hook transform runs in `pre_save`. An expression transform runs in the database in `post_save`, in the transaction of the save. |
| Bulk guard | `QuerySet.update`, `bulk_create` and `bulk_update` make the rows equal again. |
| `read(id, key=, old=, new=)` | Reads the side that the phase selects. In the shadow mode it compares the two sides. |
| `mode_of(id)` | The write mode, the authority and the read mode now. |
| `backfill_runner(id).run()` | Copies the old side in key ranges, with the throttles of the plan. |
| `benchdog_migrate.celery.backfill` | The same backfill as a Celery task, when the app has Celery. |
| `verifier(id).run()` | Runs the invariants and the full diff, and records each result. |
| `control(id)` | Moves the phase: `advance`, `retreat`, `rollback`, `change`, `ramp`, `request`, `withdraw`, `approve`. |
| Read guard | Each heartbeat moves the reads back to the old side when the new side is not safe. |
| `guard` and `contracted` | The ledger guard of the contract migration, and its last step. |
| `configure(**settings)` | Changes the settings of the runtime: `signals`, `variant`, `on_shadow`, `clock`, `database` and more. |

Import each function from `benchdog_migrate.django`.

A hook is the dotted path of a callable, for example `shop.transforms.split_name`. It gets a
row as a dict and gives a dict with a value for each column that it writes.

The management command does the same work:

```bash
python manage.py benchdog_migrate plan
python manage.py benchdog_migrate status split_customer_name
python manage.py benchdog_migrate advance split_customer_name --actor ana
python manage.py benchdog_migrate backfill split_customer_name
python manage.py benchdog_migrate verify split_customer_name
python manage.py benchdog_migrate ramp split_customer_name 10
python manage.py benchdog_migrate advance split_customer_name --actor ana --approved-by ben
python manage.py benchdog_migrate events split_customer_name
```

The exit code is 0 for success, 1 for a refusal and 2 for an error.

A person moves a migration forward. The cut over and the cleanup need a second person
(`--approved-by`). Automation (`--automation`) takes only the edges that do not change what the
app reads or writes.

### The read guard

Each heartbeat runs `control(id).guard_reads()` for each migration of the process. Automation
retreats to `verifying` in two cases:

- The phase is `reads_ramping`, and the shadow mismatch rate is more than the `shadowRate` of
  the plan. The guard needs `minSamples` shadow reads first.
- The `signals` callable gives `{"observeGuard": "harm"}`, in `reads_ramping`, `cut_over` or
  `soaking`.

The shadow counters are for one visit to a phase. An entry to `verifying` or `reads_ramping`
sets them to zero.

`on_shadow` gets `(id, compared, mismatches)` after each batch of shadow reads. Use it to send
the mismatch count to Benchdog Observe. In this example, `track` is the function of your app
that sends an event:

```python
def on_shadow(id: str, compared: int, mismatches: int) -> None:
    track("migrate.shadow", migration=id, compared=compared, mismatches=mismatches)


configure(on_shadow=on_shadow)
```

### The admin API

The dashboard uses the admin API. Add its URLs:

```python
urlpatterns = [
    path("benchdog/api/migrate/", include("benchdog_migrate.django.urls")),
    path("benchdog/", include("benchdog_django.urls")),  # when the app has benchdog-django
]
```

Put the line of Migrate first. The answers match `spec/schema/migrate/admin.schema.json`.

| Request | Role | Answer |
| --- | --- | --- |
| `GET migrations` | viewer | The migrations, each with the gates of its next phase. |
| `GET migrations/<id>` | viewer | One migration: facts, jobs, checks, events and permissions. |
| `POST migrations/<id>/actions` | editor | Does an action, then gives the migration. `approve` needs the approver role. |

The body of an action is `{"action": ..., "reason": ...}`. The reason is necessary. The
actions are `advance`, `retreat` (`to`), `rollback`, `pause`, `resume`, `retry`, `ramp`
(`percent`), `request`, `withdraw`, `approve`, `verify` (`direction`) and `backfill`.
`advance` and `approve` also take `attest`.

The cut over and the cleanup need two persons. One person sends `request`. A different person
with the approver role sends `approve`. The person who asked is the actor of the event.

The API gets the user and the role from the settings of the runtime:

```python
configure(
    # The Django request. Give a mapping with an "id", or None.
    authenticate=lambda request: (
        {"id": str(request.user.pk)} if request.user.is_authenticated else None
    ),
    # "viewer", "editor", "approver", "admin" or None.
    role_for=lambda user, environment: "editor",
    environment="production",
    # Starts the backfill on the job system of the app.
    enqueue=backfill.delay,  # from benchdog_migrate.celery
)
```

With no `authenticate` the API answers 401. With no `role_for` it answers 403. With no
`enqueue` the `backfill` action answers 422.

An error is `application/problem+json` with a `code`:

| Status | Code | When |
| --- | --- | --- |
| 401 | `UNAUTHENTICATED` | No user. |
| 403 | `FORBIDDEN` | The role is too low. |
| 404 | `NOT_FOUND` | No route, or no migration. |
| 409 | `REFUSED` | The phase machine refused. `refusal` has its code, `missing` the closed gates. |
| 422 | `INVALID` | The body or a value is not correct. |

The view does not use the CSRF token of Django. A write must have an `Authorization` header
or an `X-Benchdog-Source` header. A write with no such header gets 401. The dashboard sends
`X-Benchdog-Source`.

### Sync triggers

A plan with `sync: { mode: trigger }` or `sync: { triggerNet: true }` gets sync triggers. The
expand migration makes them. The contract migration removes them. The manifest has their SQL
in `triggers`.

The triggers keep the two sides equal for each write, also for raw SQL and for a write of a
process that does not have this package. They do not read the phase.

| Plan | Who does the dual write |
| --- | --- |
| `mode: trigger` | The triggers. The app does no dual write, and the bulk guard does nothing. |
| `mode: app`, `triggerNet: true` | The app, as with no triggers. The triggers get each other write. |

A rollback runs the `drop` statements of the manifest: the app uses only the old side, and
the triggers must not write it. MySQL commits at a `DROP TRIGGER` statement.

After a save in the trigger mode, the record in memory does not have the value of the
trigger. Call `refresh_from_db()` to read it.

The reverse full diff runs after the cut over. A row passes when the old side is the reverse
transform of the new side. A row also passes when it is as the forward transform left it: no
write changed the row after the cut over.

A trigger of SQLite runs after the write. An insert that gives only the new side fails there
when an old column is `NOT NULL`.

### Deploy phases

An expand migration runs before the new code is live. A contract migration runs after it.
Use `benchdog_deploy` in place of `migrate` in the deploy:

```bash
python manage.py benchdog_deploy --phase pre   # before the new code is live
python manage.py benchdog_deploy --phase post  # after the new code is live
```

The pre phase stops each app before its first post-deploy migration. The post phase applies
each migration. A migration is post-deploy when its header comment contains `(post-deploy)`.
The compiler writes this comment in each contract migration. To mark a migration of your own,
add the line `# benchdog:phase post` to its file.

### The Celery task

```python
from benchdog_migrate.celery import backfill

backfill.delay("split_customer_name")
```

Each run has a budget of 50 seconds. A run that did not end puts the next run in the queue.
The name of the task is `benchdog_migrate.backfill`. Use `task_routes` to give it a queue.

### Limits of this version

- A process that does not have this package is not in the writer rows. Deploy the package
  before the plan.
- The bulk guard reads the keys of the queryset before `update`. Do not use it for a very
  large queryset in a dual-write phase.
- `bulk_create` must give the primary keys in a dual-write phase. Do not use
  `ignore_conflicts` there.
- Raw SQL does not run the hooks or the guard. Do not write the columns of a plan with raw
  SQL, unless the plan has sync triggers.
- The full diff of an expression transform is exact: the compare rules of the plan apply to
  hook transforms and to shadow reads.

## The SQLAlchemy and Alembic runtime

`benchdog_migrate.sqlalchemy` adds the runtime for an app that uses SQLAlchemy 2 and Alembic.
Install it with the `sqlalchemy` extra:

```bash
pip install "benchdog-migrate[sqlalchemy]"
```

Write the plan with `adapter: { migrator: alembic, store: postgres }`. The store is `postgres`,
`mysql` or `sqlite`. The CLI writes the files:

```bash
benchdog migrate init --migrator alembic --store postgres --head <revision>
benchdog migrate compile plan.yaml --head <revision>
benchdog migrate compile plan.yaml --head <revision> --contract
```

`--head` is the head revision of the Alembic history at that time. Give it each time, also
with `--contract`. `init` writes the ledger migration. `compile` writes the expand migration,
the contract migration and `benchdog/migrate/<id>.lock.json`. Apply the ledger migration and
the expand migration with `alembic upgrade`.

Configure the runtime when the app starts:

```python
from benchdog_migrate.sqlalchemy import configure, install

configure(
    engine=engine,  # an Engine, or a database URL
    manifests_dir="benchdog/migrate",
    service="shop-web",
    build=os.environ.get("GIT_SHA", "dev"),
    on_shadow=on_shadow,
)
install(Customer, "split_customer_name")
```

`configure` takes the same settings as the Django runtime, without `database`. It also takes
`metadata` and `cleanup_deployed`. See [The cleanup gate](#the-cleanup-gate).

| Part | What it does |
| --- | --- |
| `install(Model, id)` | Adds the dual write to the flush events of a mapped class. |
| `dual_write(connection, id, *keys)` | Does the dual write for the rows of the keys, in the transaction of the caller. |
| `ready(id)` | Tells the runtime that the app calls `dual_write` for each write of the plan. |
| `read(id, key=, old=, new=)` | Reads the side that the phase selects. In the shadow mode it compares the two sides. |
| `mode_of(id)` | The write mode, the authority and the read mode now. |
| `backfill_runner(id).run()` | Copies the old side in key ranges, with the throttles of the plan. |
| `verifier(id).run()` | Runs the invariants and the full diff, and records each result. |
| `control(id)` | Moves the phase: `advance`, `retreat`, `rollback`, `change`, `ramp`, `request`, `withdraw`, `approve`. |
| `tick()` | One round of the automation. See [The tick](#the-tick). |
| `admin_api(request)` and `wsgi_app()` | The admin API for a host with no Django. |

Import each function from `benchdog_migrate.sqlalchemy`. A hook is the dotted path of a
callable, as in the Django runtime.

The runtime runs each statement with `exec_driver_sql`. The driver must read `%s` or `?`
parameters: psycopg, psycopg2, PyMySQL, mysqlclient and sqlite3 do. A manifest has the
parameter form of its store. The runtime refuses a manifest of a different form.

### The dual write

A plan with `sync: { mode: trigger }` needs no code in the app: the triggers of the expand
migration do the dual write. Call `install` for such a plan only for the cleanup gate.

A plan with `sync: { mode: app }` needs `install(Model, id)`. In a dual-write phase, the
`before_flush` event runs a hook transform, and the `after_flush` event runs an expression
transform in the database. The statements use the connection of the session. The flush and
its dual write are one transaction.

A write that does not flush a record does not run the events: SQLAlchemy Core, raw SQL, and
a bulk `insert()`, `update()` or `delete()` statement of the ORM. Call `dual_write` after such a
write, with the session or the connection that did the write:

```python
with Session(engine) as session:
    session.execute(update(Customer).where(Customer.id == key).values(name="Ada King"))
    dual_write(session, "split_customer_name", key)
    session.commit()
```

`dual_write` does nothing when the phase is not a dual-write phase. It also does nothing when
the plan has the trigger mode. An app that has no mapped class for the table calls
`ready(id)` one time after `configure`. Then its writer row is ready.

After a flush in the trigger mode, the record in memory does not have the value of the
trigger. Call `session.refresh(record)` to read it.

### The tick

`tick()` does one round of the automation:

1. It writes the writer row of this process for each migration.
2. It writes the shadow counters and runs [the read guard](#the-read-guard).
3. Automation takes each edge that the phase machine permits it to take.

The gate of `dual_writing` needs a writer row. So each process of the app must call `tick()`
on a timer, or start the thread: `runtime().start_heartbeat()`. The thread calls `tick()` each
`heartbeat_every` seconds (the default is 30). A job of the scheduler can also run
`benchdog-migrate tick`. Without the module of the app, that process is not a writer: it runs
the read guard and the automatic edges only.

The Alembic contract migration is plain SQL. It starts with a ledger guard in SQL: it fails
unless the phase is `cleanup_merged`. It cannot write an event to the ledger, so it does not
change the phase. The next tick sees that the old columns are gone. Automation then moves the
phase to `contracted`.

### The cleanup gate

The gate of `cleanup_merged` needs the cleanup deploy: the code of the app does not have the
old columns. The runtime reads this from the first of these that is there:

1. The `cleanup_deployed` setting: a callable that gets the manifest and gives `True` or `False`.
2. The mapped class of `install(Model, id)`.
3. The table of the plan in the `metadata` setting, for example `configure(metadata=Base.metadata)`.

With none of them, the gate stays closed.

### The command

The package installs the `benchdog-migrate` command. It has the commands of
`python manage.py benchdog_migrate`, and two more:

```bash
export DATABASE_URL=postgresql://...
benchdog-migrate plan
benchdog-migrate status split_customer_name
benchdog-migrate advance split_customer_name --actor ana
benchdog-migrate backfill split_customer_name
benchdog-migrate verify split_customer_name
benchdog-migrate tick
benchdog-migrate deploy --phase pre   # before the new code is live
benchdog-migrate deploy --phase post  # after the new code is live
```

The database is `DATABASE_URL`, or `--database-url`. The manifests are in `benchdog/migrate`,
or in `BENCHDOG_MIGRATE_DIR`, or in `--manifests`. The exit code is 0 for success, 1 for a
refusal and 2 for an error.

With no more settings, the command does not import the app. It then does not know the mapped
classes, and its `tick` writes no writer row. Give the module of the app that calls `configure`
and `install`, with `BENCHDOG_MIGRATE_APP` or `--app`:

```bash
export BENCHDOG_MIGRATE_APP=shop.benchdog
benchdog-migrate advance split_customer_name --references 0 --approved-by ben
```

The command imports the module first. The cleanup gate needs it: see
[The cleanup gate](#the-cleanup-gate). With the module, `DATABASE_URL` is optional.

`deploy` runs `alembic upgrade` with `alembic.ini`, or the file of `--config`. The pre phase
stops before the first post-deploy migration. A migration is post-deploy when its docstring
contains `(post-deploy)` or the line `benchdog:phase post`. The compiler writes the two in each
contract migration. The history must have one head.

### The admin API without Django

`admin_api` gets a request as a mapping and gives the answer as a mapping. The answers are
the same as the answers of [the Django admin API](#the-admin-api):

```python
from benchdog_migrate.sqlalchemy import admin_api

answer = admin_api(
    {
        "method": "GET",
        "path": "/migrations",  # from the root of the API
        "headers": {"Authorization": "Bearer ..."},
        "body": None,  # text or bytes, for a POST
    }
)
answer["status"], answer["headers"]["Content-Type"], answer["body"]  # the body is JSON text
```

`wsgi_app()` gives a WSGI app that does the same. Mount it at `benchdog/api/migrate`. When the
host does not remove the mount path from `PATH_INFO`, give it: `wsgi_app("/benchdog/api/migrate")`.

The `authenticate` setting gets the request mapping. With the WSGI app, it gets the WSGI
environ. The other settings and the CSRF rule are the same as in the Django runtime.

### Limits of the SQLAlchemy runtime

- There is no bulk guard. A bulk statement of the ORM needs `dual_write`, or a plan with sync
  triggers.
- The runtime uses the sync engine. An app with an async engine gives a sync engine for the
  same database to `configure`.
- A SQLite database must be a file. Each statement of the runtime outside a flush uses a
  connection of its own.
- `benchdog_migrate.celery` is for the Django runtime. Give a callable of your job system to
  the `enqueue` setting.
- The limits of the Django runtime for raw SQL and for the full diff also apply.

## Development

```bash
uv run ruff check
uv run ruff format --check
uv run mypy
uv run pytest
```

The runtime tests need PostgreSQL. Without the variable, pytest skips them:

```bash
BENCHDOG_TEST_POSTGRES_URL=postgresql://... uv run pytest
```

The engine tests run the sync triggers on PostgreSQL, SQLite and MySQL. SQLite needs no server.
The MySQL tests need `BENCHDOG_TEST_MYSQL_URL=mysql://...` and the `mysqlclient` package or PyMySQL. PyMySQL is in the dev group.
`tests/fixtures/compile` has the files that `benchdog migrate compile` wrote for the SQLite and
MySQL plans. Do not edit them. Run the compiler again with the `plan.yaml` of each directory.

The SQLAlchemy tests run real Alembic. They always run on SQLite. They also run on PostgreSQL
and MySQL when the two variables are there. `tests/fixtures/compile/alembic_*` has their files.
An `alembic_init_<store>` directory has the ledger migration of `benchdog migrate init`. Its
`options.json` has the options of the command. The `options.json` of a plan has the `--head`
of the two `compile` commands.
