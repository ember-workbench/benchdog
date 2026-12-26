# Benchdog Observe: plan

Benchdog has variants, but nothing measures them. Benchdog Observe adds product analytics,
experiments, consent, logs, traces, front-end RUM, errors, session replay and alerts. It lives in
this repo and uses the same dashboard.

Benchdog does not try to win on storage. OpenTelemetry and ClickHouse already work, and SigNoz and
HyperDX use them. Benchdog wins on integration:

- Ember route transitions are spans.
- Switchyard state changes are breadcrumbs.
- Each Benchdog flag check is an attribute on the active span.
- Marquetry model calls are AI spans (`gen_ai.*`).
- A click is the root of one trace, through the backend and into its jobs.
- Harnessed's stable selectors name the elements in spans and session replays.

The decisions are in [the plan page](docs/prd/2026-12-01-benchdog-plan/index.html), section "Decisions (from the
30-question intake, 2026-12-03)". This file has the design and the phases.

## Rules for every phase

Each phase is one PR, test first, and `main` stays green. A phase is done only when all of these
are true:

- Each new package and component has a Harnessed harness (`@harnessed-ts/*` or a harness built on
  `ComponentHarness`).
- Each test uses `@harnessed-ts/should` matchers (`await h.x.should.equal(v)`). No `assert.*`,
  no `expect(...)`, no raw DOM queries. Ruby and Python tests use the harness of their package.
- Each new UI part has a Jig story (consent banner, metric builder, trace waterfall, replay
  player, and so on).
- A cross-language rule has a section in `spec/OBSERVE.md` and vectors in `spec/vectors/observe/`.
  The TS, Ruby and Python cores pass the same vectors in the same PR.
- The guide has a page for the feature, and its samples use harnesses and `should`.
- The gates in CONTRIBUTING.md pass. The PR gives pass and fail counts.

### Forms

Each dashboard form follows `apps/dashboard/app/templates/new-flag.gts`:

- A class with `@tracked` fields is the model.
- A pure `validate(model)` returns `Record<string, string[]>`. Messages tell the user what to do.
- `<Form @model @name @validator @onSubmit as |f|>` from `@ember-formwright/ember`, with
  `f.Field @for @label @hint` (and `@control` when it is not text) and `f.Submit`.
- Each write is audited, so each form has a required `reason` field.
- A server error shows in `<Alert @variant="destructive" data-test-error>` from Joinery.
- The page uses `bd-page-header`, and the form is in `bd-card bd-card-padded bd-narrow`.
- Rows (metric steps, redaction rules, alert conditions) use the row-form pattern of the
  expression gate and the targeting rules.

New forms: experiment, metric, event schema upload, consent config, redaction rule, replay unmask
allowlist, sampling and retention, alert rule, alert channel, source-map release.

### Grids

Each grid in the dashboard is a Lattice grid (`@ember-lattice/ember` 1.0, from
[joegaudet/ember-lattice](https://github.com/ember-workbench/ember-lattice); guide at
<https://ember-workbench.dev/ember-lattice/guide/>). A plain `<table>` is not used for data.

- Use the Lattice theme with the Joinery tokens, so the grids match the dashboard.
- Columns sort where the data has an order. Long lists (logs, traces, events, issues) use the
  virtual row model, so a page does not put every row in the DOM.
- Each grid has a harness from `@ember-lattice/test-support`, and each test uses `should`.
- Each grid component has a Jig story.

Decided 2026-12-04 (Joe).

## Design

### Data path

```
browser (@benchdog-ts/rum)      backends (benchdog-otel gem, wheel, npm)
  OTLP/HTTP JSON  ──────────►  OTel Collector  ◄────────── OTLP
                                 │ redaction (rules from Benchdog)
                                 │ tail sampling
                                 ▼
                              ClickHouse  ◄── query API (admin-api) ◄── dashboard
```

- All SDKs send OTLP. An app that already uses OTel works with no Benchdog SDK.
- ClickHouse uses the schema of the OTel Collector ClickHouse exporter, plus Benchdog tables
  (events, exposures, aliases, consent log, issues, replays). The first task of Phase 20 is a
  side-by-side check of the SigNoz and HyperDX schemas. Record the result here before the
  schema is final.
- OpenSearch (decision change, 2026-12-12): the Collector also sends logs to OpenSearch with the
  contrib `opensearch` exporter, for Lumberyard. ClickHouse stays the store of record. The
  dashboard and `ObserveStore` read only ClickHouse.
- Analytics events are OTel log records with `event.name` and typed attributes. One pipeline
  carries all data.
- The query API is new routes in `admin-api`, with the same roles and audit as the flag routes.
- Self-host first: `docker compose` with the Collector, ClickHouse and the Benchdog server.

### Identity and exposure

- `anonymous_id` is the actor until login. `identify()` writes an alias row. Queries join both.
  The actor ID is the same ID that flags bucket on.
- Each variant evaluation logs one exposure for each actor, flag and session. The dedupe rule is
  in the spec with vectors.

### Consent

- A headless consent service in each front-end package, with the categories `necessary`,
  `analytics`, `replay` and `marketing`.
- An optional Joinery banner and a preferences dialog. Apps can use their own UI.
- Before a choice: cookieless mode. No IDs are stored. Only anonymous counts of pages, vitals and
  errors go out. Full data starts after opt-in.
- GDPR and UK GDPR (opt-in, consent log, export and delete for each user), CCPA and CPRA
  (opt-out, the `Sec-GPC` header), and Google Consent Mode v2 in the first consent phase.
  IAB TCF v2.2 is a late phase (see Risks).

### Click to backend

1. A click or submit starts an `interaction` span. Its name comes from the Harnessed selector of
   the target element.
2. Fetches, route transitions and Switchyard changes that the interaction causes are children.
3. `traceparent`, `tracestate` and `baggage` go on requests to same-origin URLs and to the
   origins in the allowlist only.
4. Each backend SDK adds these headers to its CORS allow-headers.
5. The backend span is a child of the browser span. A job that the request enqueues carries the
   context in its payload and links to the request span.

A contract test in `test-apps/` proves one trace from a click through Rails, Django and Express,
and through Sidekiq, Celery and BullMQ.

### Redaction and masking

- One rule format: key denylist, value patterns (email, card with Luhn, phone, JWT, API-key
  shapes, IP), custom regex, and the actions `drop`, `mask` and `hash` (salted, so joins still
  work).
- Rules live in Benchdog and go to the SDKs in `ClientPayload`, as a new optional field. A change
  writes an audit entry.
- The SDKs redact before data leaves the process.
- The Collector applies the same rules again. Benchdog compiles the rules into config for the
  contrib `transform` and `redaction` processors (OTTL). Benchdog does not write a Go processor.
  The vectors run against a real Collector in CI.
- Replay masks all text and all inputs. An allowlist of Harnessed selectors, or the
  `data-benchdog-unmask` attribute, unmasks an element.

### Experiments

- An experiment is a variant flag plus a primary metric, guardrail metrics and a minimum effect.
- The metric builder: event, aggregate (count, sum of a property, conversion, ratio) and window.
- The statistics are sequential tests (mSPRT, always-valid p-values) with CUPED, plus a
  sample-ratio-mismatch check. The server computes them in TypeScript only. They have vectors
  but no Ruby or Python core.
- A guardrail alert can stop the flag. The stop is a write by a system actor
  (`benchdog:experiments`), as `SCHEDULER_ACTOR` does. It writes an audit entry and goes
  through approvals.

### RUM addon

- `@benchdog-ts/rum` is the framework-free core. The budget is 15 kB gzip or less, with a
  `size-limit` check in CI. It has a small OTLP JSON encoder and does not use the OTel JS SDK.
- It records errors, web vitals, fetch and XHR spans, interactions, breadcrumbs, typed events and
  consent.
- Replay (rrweb) loads lazily, after replay consent and a sample hit. It is not in the budget.
- Front-end packages: Ember (route spans, Switchyard breadcrumbs, flag-check attributes), React
  and Next, Vue, Svelte. Each one adds router spans to the existing Benchdog package for that
  framework.

### Backends

- A thin layer on the official OTel SDKs: the `benchdog-otel` gem, the `benchdog-otel` wheel and
  `@benchdog-ts/otel`. Each one configures the SDK and its contrib instrumentation, and adds:
  - a span processor that writes flag checks as span attributes,
  - redaction,
  - log bridges (`Rails.logger` and `semantic_logger`, Python `logging`, `pino` and `console`)
    that add `trace_id` and `span_id`,
  - CORS allow-headers.
- v1 hosts: Rails, Django, FastAPI, Flask, Express, Fastify, Hono, Nest, Next.
- v1 jobs: Sidekiq, ActiveJob, GoodJob, Solid Queue, Celery, RQ, BullMQ.
- Go, Java and .NET: a guide page only (official OTel SDK plus the Benchdog attribute names).

### Retention and sampling

- The Collector keeps each trace that has an error, a slow span or a replay. It keeps 10% of the
  rest.
- ClickHouse TTL: traces and logs 14 days, analytics events 13 months, replays 30 days.
- All of these values are settings for each project.

### Dashboard

New sections in the same Ember app, with the Joinery shell: Analytics, Experiments, Issues,
Traces, Logs, Replays, Alerts, and Settings (privacy, sampling and retention).

## Phases

The order puts analytics and experiments first (Q30). That slice also builds the OTLP and
ClickHouse base that the observability phases use. These phases come after Phase 18. The flag
spec and the admin API freeze at 1.0 as planned. `spec/OBSERVE.md` has its own version and stays
0.x until Phase 33. Each change to the flag spec and the admin API (the `ClientPayload` field,
the new routes) is an additive change under the 1.0 stability policy.

### Phase 19: Observe spec and vectors

- `spec/OBSERVE.md` and `spec/vectors/observe/`: the event schema format and validation,
  exposure dedupe, consent gating (what each category lets through), the redaction rule format
  and its results, replay mask rules, and issue fingerprints.
- The optional `rules` field in `ClientPayload`, in TS, Ruby and Python, with vectors.

Done in `feature/joe/observe-spec` (2026-12-03):

- `spec/OBSERVE.md` 0.1 (`spec/OBSERVE_VERSION`) has six rules and the `rules` payload field.
  `spec/tools/observe-vectors.py` writes the 7 vector files (139 cases). It computes the hashes
  with Python's `hmac` and `hashlib`, not with a core.
- `spec/schema/events.schema.json` is the format of `benchdog.events.json`.
  `spec/schema/observe-rules.schema.json` is the format of the rules. The client payload schema
  refers to it.
- The TS core (`packages/core`, no new package), the Ruby core and the Python core pass all
  vectors. The TS `redact` and `fingerprint` are async, because they use Web Crypto.
- The hash is HMAC-SHA256 with the project salt as the key, 64 lowercase hex characters. This is
  the `hmac-sha256` hash of the Collector `redaction` processor, so Phase 20 can use it. OTTL has
  no HMAC.
- The salt goes to the browser in the payload, so it is not a secret. The spec says so, and
  tells users to use `drop` or `mask` for data that must not come back.
- A variation change in the same session does not log a second exposure (decision 7). An
  evaluation with no actor or no variation logs none.
- Each admin API (`createAdminApi`, `Benchdog::AdminApi`, `create_admin_api`) takes the rules
  from config (`observeRules`, `observe_rules`). shortcut: no route writes them, and no store
  keeps them. Phase 20 or 21 stores them, with audit and the dashboard form.
- Deferred: the guide page (Phase 31 writes the Observe guide pages), the consent mapping to
  Google Consent Mode (Phase 22), a pattern check for custom regex (the Phase 21 form), and
  custom fingerprints (Phase 27).

Status (paused 2026-12-03): the work is done and pushed. Left: open the draft PR (base
`test/joe/harnessed-should-and-stories`) if it is not open. The last gate was green: format,
build, lint and typecheck pass; Vitest 715 passed and 2 skipped (the Ruby contract suites, which
`ruby:check` runs); node:test 66 passed; Ember QUnit 15, 103 and 42 passed; RSpec 344, 16 and
25 passed, and the Ruby contract 76 passed; pytest 341 and 16 passed, and the Django contract 76
passed.

### Phase 20: Ingest base

- The SigNoz and HyperDX schema check (recorded here).
- Collector config: OTLP receivers, tail sampling, the compiled redaction processors.
- ClickHouse schema and TTLs. `docker compose` for self-host.
- Query routes in `admin-api`, with roles. A contract suite in `api-tests` for the new routes.

Done in `feature/joe/observe-20-ingest` (2026-12-03):

- Schema check (SigNoz and HyperDX, from `BENCHDOG_OBSERVE_RESEARCH.md`): SigNoz uses its own
  exporters and snake*case tables, so the contrib exporter cannot write them. ClickStack
  (HyperDX) keeps the contrib column set, sets `create_schema: false` and owns its DDL. Benchdog
  does the same: `packages/observe/schema/001_otel.sql` has the contrib v0.165.0 columns of
  `otel_traces`, `otel_traces_trace_id_ts` (and its MV) and `otel_logs`, plus `bd_events` (logs
  columns, 13 months). Benchdog adds MATERIALIZED columns (`Environment`, `ActorId`,
  `AnonymousId`, `SessionId`), the `EventName` index that the 26.8 auto DDL leaves out, and a TTL
  for each table. Bloom filter indexes, not text indexes. The other `bd*\*` tables come with the
  phase that needs them.
- The tenant is the environment: the resource attribute `deployment.environment.name`. This
  closes the open point "ProjectId" of the research. One Benchdog install is one project.
- Pins re-checked on the start day: `otel/opentelemetry-collector-contrib:0.165.0` and
  `clickhouse/clickhouse-server:26.8.41.14`.
- `@benchdog-ts/observe` (new package): `ClickHouseObserveStore` (HTTP interface, no
  dependencies, bound parameters), `MemoryObserveStore` (takes OTLP JSON), `migrate()` with
  retention, `collectorConfig()` and `collectorYaml()`. `collector/docker-compose.yml` runs
  ClickHouse, the schema and the Collector. `benchdog collector-config` prints the config.
- Query routes in `admin-api`: `GET /observe/events`, `GET /observe/traces/{traceId}`,
  `GET /observe/logs`, with the viewer role of the environment. `GET /capabilities` has
  `observe`. They are in `spec/openapi.yaml` (tag `observe`). `observeApiContract` in
  `api-tests` runs on the Express host. shortcut: the Rails and Django hosts do not serve the
  query routes (they give 404, which the spec permits). Upgrade when a Ruby or Python Observe
  store exists.
- Decision change (Phase 19): the Collector `hmac-sha256` needs a key of 32 bytes or more. The
  compiler refuses a hash rule with a shorter salt. The SDK rules and the vectors do not change.
  The rule store (Phase 21) makes salts of 32 bytes.
- The Collector cannot do all of section 4 of `spec/OBSERVE.md`: RE2 has no lookaround (the
  compiler removes it, so the Collector redacts more, never less), `card` has no Luhn check, a
  value `drop` masks, and the Collector hashes first and masks second. The `transform` processor
  flattens nested attributes first, so key rules find nested keys and ClickHouse gets flat keys.
  `tests/databases/redaction.test.ts` runs all `redact.json` vectors in a real Collector: an
  exact case gives the SDK result, and each other case keeps no value that the SDK removes.
- CI: the job `observe` starts `collector/docker-compose.yml` and runs `pnpm test:observe`.
- shortcut: no `SampleRate` column yet. Upgrade with the dashboard counts (Phase 23 or 28).
- shortcut: the compose file has no Benchdog server, because there is no server package. The
  host app mounts the admin API with a `ClickHouseObserveStore`. Upgrade when the server ships.
- The guide pages for Phases 20 to 30 come in Phase 31.

### Phase 21: Typed events

- `benchdog.events.json` (JSON Schema) in the app repo. `benchdog events codegen` writes TS
  types, Ruby classes and Python classes.
- `track()` in the browser and in each backend core. The ingest rejects unknown events and
  events with wrong types, and counts them in the dashboard.
- Dashboard: an events page (volume, schema, rejects) and the schema upload form.

Done in `feature/joe/observe-21-events` (2026-12-03):

- `spec/OBSERVE.md` 0.2: section 8, event records. `eventRecord(event)` makes the OTLP log
  record of an event: the time in nanoseconds, the event name, and the attributes sorted by key,
  with `user.id`, `benchdog.anonymous_id` and `session.id`. A whole number is an `intValue`, as
  in section 1.1. `vectors/observe/track.json` has 6 cases. The TS, Ruby and Python cores pass.
  Section 8.1 says what the ingest checks.
- `track()`: `createTracker` in the TS core (it runs in the browser and in Node), and
  `Benchdog::Observe::Tracker` and `benchdog.observe.Tracker`. Each one checks the event against
  the events file, redacts the properties, makes the record and sends it. A rejected event is
  counted by `<name> <code> <path>`. `otlpHttpSender` posts to the Collector. shortcut: one
  request for each event, with no batch. Upgrade in the RUM core (Phase 24).
- `benchdog events codegen --lang ts|ruby|python` writes a TS interface and a `TrackEvent` type,
  Ruby classes (required keyword arguments) and Python dataclasses. `track_event(event)` sends
  one in Ruby and Python. The Ruby and Python suites load the files that the generator writes
  from `packages/cli/tests/fixtures/benchdog.events.json`, and a TS test checks that the files
  are up to date.
- The ingest rejects: with an events file, the Collector config sets `benchdog.reject` on an
  event that fails it (OTTL in a `transform` processor, top level only), and the routing
  connector sends it to `bd_event_rejects` (schema 002). A real Collector checks it in
  `tests/databases/events.test.ts`. `GET /observe/events/rejects` counts the rejects.
- The Observe config store (closes the Phase 19 item "store the rules with audit and a form"):
  `ObserveConfigStore` in the core with a memory store, and `ClickHouseObserveConfigStore`
  (`bd_config`, `bd_config_audit`). Routes: `GET /observe/config`, `GET /observe/config/audit`,
  and `PUT /observe/rules` and `PUT /observe/events-schema` for the admin role. The Observe
  config has its own audit log, because the flag audit actions are frozen at 1.0. `GET /client`
  serves the stored rules. The API checks custom patterns with `checkPattern` (closes the
  Phase 19 item "the check of custom patterns"), and makes a salt of 32 bytes for a hash rule
  that has none. `benchdog collector-config --config` takes `GET /observe/config`.
- Dashboard: Events (the counts of 7 days, the rejects, which names the file has), the events
  file form, and Privacy (the redaction rules as rows, the salt, the unmask list). The forms
  follow `new-flag.gts`. `RedactRulesControl` and `EventsSummary` have Harnessed harnesses
  (`apps/dashboard/tests/harnesses/observe.ts`) and Jig stories. The dashboard now has Jig
  (`pnpm --filter benchdog-dashboard start`, then `/jig/`), and its stories run as tests.
- Bug fix: the generated admin API validators read `.default` of a CommonJS helper. Vite and
  other bundlers give `exports.default` for such a module, so a rule with `minLength` threw
  there. The generator now uses namespace imports and a small interop function.
- shortcut: the config routes do not use approvals in a protected environment. They need the
  admin role. Upgrade if a team asks for four eyes on privacy rules.
- shortcut: `ClickHouseObserveConfigStore` has no lock, so two writers at the same time can give
  two audit entries the same `seq`.

### Phase 22: Consent and identity

- The consent service in each front-end package, cookieless mode, GPC, Consent Mode v2, and the
  consent log.
- The Joinery banner and the preferences dialog, with harnesses and Jig stories.
- `identify()` and aliases. Export and delete for each user (GDPR and CCPA requests).
- Dashboard: the consent config form.

Done in `feature/joe/observe-22-consent` (2026-12-03):

- `spec/OBSERVE.md` 0.3: section 3.3 (opt-in and opt-out, `initialConsent`, the consent version),
  section 3.4 (the Google Consent Mode v2 mapping, `consentMode`, closes the Phase 19 item), and
  the `consent` field of the rules (`{ mode, version, policyUrl }`). `consent-mode.json` has the
  vectors. The TS, Ruby and Python cores pass. The Ruby event-record code moved to
  `observe_record.rb` (the module length limit).
- `createConsent` in `@benchdog-ts/client`: the headless consent service. It keeps the choice
  and its version (necessary data), keeps no id before analytics consent (the cookieless mode),
  removes the ids when the user refuses, reads Global Privacy Control, calls
  `gtag("consent", "default" | "update", ...)`, posts each choice to the consent log, and
  `identify()` posts the alias. `createTracker` takes `consent` and drops an event with no
  analytics consent (`dropped`, not counted as a reject).
- Ember: the `benchdog-consent` service, and `<BenchdogConsentBanner>` and
  `<BenchdogConsentPreferences>` (Joinery `Button`, `Switch` and `Dialog`) in the new entry
  `@benchdog-ts/ember/consent`. Joinery is an optional peer dependency, so an app with no banner
  does not need it. `ConsentBannerHarness`, `ConsentPreferencesHarness` and `setupConsent` are in
  `test-support`. The test app has tests and a Jig story.
- React `useConsent`, Vue `useConsent` and Svelte `consentState`.
- Server: `PrivacyStore` (the consent log and the aliases, export and delete for each person) in
  the memory store and the ClickHouse store (schema 003: `bd_consent_log`, `bd_aliases`). Routes:
  `POST /observe/consent` (no sign-in, as `GET /client`), `POST /observe/identify` (the actor of
  the request, so a browser cannot claim another actor), and `GET` and `DELETE
/observe/subjects/{subject}` for the admin role. A delete writes an `observe.subject.delete`
  entry to the Observe audit log. The ids of a subject are the subject and the ids that an alias
  links (one step each way).
- Dashboard: Consent (the mode, the version, the policy URL) and Data requests (export and
  delete), with harnesses and acceptance tests.
- shortcut: the consent log keeps the choice, not the text of the banner. The version names the
  text. Upgrade if a regulator asks for the text.
- shortcut: a delete removes the consent entries too. Some teams keep a proof of consent after
  an erasure. Upgrade with a setting when a team asks.
- shortcut: Rails and Django serve no consent or subject routes yet (the same shortcut as the
  query routes).

### Phase 23: Experiments

- Auto exposures, the experiment model, the metric builder, and the stats engine with vectors.
- Results page: the effect with an interval, the always-valid p-value, the sample-ratio check
  and the guardrails.
- The guardrail stop through the `benchdog:experiments` actor and approvals.

Done in `feature/joe/observe-23-experiments` (2026-12-03):

- Auto exposures: `createExposureLogger` (core) logs one `feature_flag.evaluation` event (OTel
  semantic conventions) for each actor, flag and session. `createClient({ onEvaluation })` and
  `createBenchdog({ onEvaluation })` call it on each evaluation. `spec/OBSERVE.md` 2.1 has the
  event.
- `@benchdog-ts/stats` (new package, TypeScript only): `msprt`, `cuped`, `srm`, and
  `analyzeMetric` and `sampleRatio`. `spec/OBSERVE.md` 0.4, section 10, has the formulas.
  `spec/tools/stats-vectors.py` writes `spec/vectors/stats/` (13 cases) with Python's `math`
  module. The chi-square oracle uses the closed forms for 1 to 3 degrees of freedom, not the
  series of the TS code. Only the version constant changes in the Ruby and Python cores.
- The experiment model (`Experiment`, `Metric`) is in the Observe config, with
  `observe.experiment` audit entries. `ObserveStore.experimentUnits` gives each unit (actor id,
  else anonymous id), its first variation, and the metric after the exposure and before it (the
  CUPED covariate), in the memory store and in ClickHouse (one query on `bd_events`).
- Routes: `GET /observe/experiments`, `PUT /observe/experiments/:key` (editor, checks the flag
  and its variations), `GET /observe/experiments/:key/results`, and
  `POST /observe/experiments/check` (the cron secret). The check stops a running experiment
  when a guardrail is harmful: the actor `benchdog:experiments` sets the fallthrough of the flag
  to the control, or asks for an approval in a protected environment, and marks the experiment
  `stopped`.
- Dashboard: Experiments (the list), the experiment form with the metric builder (the first row
  is the primary metric, the others are guardrails), and the results page. `MetricRowsControl`
  and `ExperimentResults` have harnesses and Jig stories.
- shortcut: `tau2` is `minimumEffect^2` for each metric, guardrails too. Upgrade with a minimum
  effect for each metric.
- shortcut: the p-value is the one of the current look (see section 10.1).
- shortcut: the unit does not follow aliases. A user who logs in during the experiment is two
  units. Upgrade with the alias join in the units query.
- shortcut: `ratio` metrics are not in the builder yet. SQL metrics come later (decision 8).

### Phase 24: RUM core

- `@benchdog-ts/rum` within the 15 kB budget: errors, vitals, fetch and XHR, interaction spans,
  breadcrumbs, the origin allowlist, and the pre-consent mode.

Done in `feature/joe/observe-24-rum` (2026-12-03):

- `@benchdog-ts/rum` (new package): `createRum` with page views, errors (the fingerprint, the
  stack, the last 30 breadcrumbs, redacted), web vitals (LCP, CLS, INP, sent when the page
  hides), fetch and XHR spans, interaction spans, breadcrumbs, and `track()` through the core
  tracker. Its own small OTLP JSON encoder, batches (every 5 seconds, and `sendBeacon` when the
  page hides), and consent: `drop`, `anonymous` (no ids) or `full` for each kind of record.
- The interaction span: a click or a submit is the root. Its name is the Harnessed selector
  (`click [data-test-save]`), else the tag and the `aria-label`, never the text. A submit right
  after a click is the same interaction. Fetches and XHRs in the next second are children.
  `traceparent` goes to the page origin and the `propagate` allowlist only.
- Budget: 6.7 kB gzip with its dependencies (core and client). `tests/size.test.ts` bundles
  `createRum` with esbuild, minified, and fails above 15 kB. This test is the size check in CI
  (the unit job), in place of the `size-limit` tool: it needs no new tool.
- `createExposureLogger` keeps at most `maxKeys` keys (default 1000) and forgets the oldest
  first (closes the Phase 19 item "a size limit for the exposure seen set").
- shortcut: vitals are LCP, CLS (a sum, not the session windows) and INP (the longest event).
  Upgrade to the `web-vitals` rules if the numbers differ from Chrome's.
- shortcut: no retry when a batch fails. Upgrade with an offline queue if users ask.

### Phase 25: Front-end tracing

- Ember: route transition spans, Switchyard breadcrumbs, flag-check attributes.
- React and Next, Vue, Svelte: router spans in the existing packages.

Done in `feature/joe/observe-25-frontend` (2026-12-03):

- RUM: `route(to, from)` starts a route span (a child of the interaction) and a page view, and
  gives the function that ends it. `flagChecked(key, variation)` adds `feature_flag.<key>` to the
  active span (the route span, else the interaction). `watchMachine(name, interpreter)` adds a
  breadcrumb for each state change of a Switchyard interpreter (`state checkout: paying
paying.card`). It uses the shape of the interpreter (`configuration`, `subscribe`), so RUM does
  not depend on Switchyard.
- Ember: `instrumentRum(owner, rum)` makes a route span from `routeWillChange` to
  `routeDidChange`, and sends each flag check of the `benchdog` service to the active span. The
  `benchdog` service has `onEvaluation(listener)`.
- React and Next: `useRumRoute(rum, path)` (in Next, `usePathname()`). Vue:
  `instrumentRouter(router, rum)` with `beforeEach` and `afterEach`. Svelte and SvelteKit:
  `routeSpans(rum, pathStore)`. Each one has the shape of the RUM core (`RumLike`), so no
  front-end package depends on `@benchdog-ts/rum`.
- No new UI part, so no new Jig story.

### Phase 26: Backend tracing and logs

- `benchdog-otel` for Ruby, Python and Node, with the hosts and jobs in "Backends".
- Log bridges. The click-to-job trace contract in `test-apps/`.
- The guide page for Go, Java and .NET.

Done in `feature/joe/observe-26-backend` (2026-12-03):

- `@benchdog-ts/otel` (Node): `startBenchdogOtel` sets the global tracer and logger providers
  with the Benchdog resource, OTLP/HTTP export, the W3C trace context and the async context.
  The span and log exporters redact with the Observe rules. `flagChecked` (for `onEvaluation`),
  `traceFields` (a pino `mixin`), `corsAllowHeaders`, `withIncomingContext`, and `enqueueJob` /
  `runJob` (a producer span, then a consumer span that is a child of it, with a link).
- The `benchdog-otel` gem: `Benchdog::Otel.configure` (the contrib instrumentations go in its
  block), the redacting exporter, `flag_checked`, `log_fields` and `log_tag` (Rails log tags),
  `cors_allow_headers`, `with_incoming_context`, `enqueue_job` and `run_job`.
- The `benchdog-otel` wheel: `configure`, `RedactingSpanExporter`, `flag_checked`, the
  `TraceFilter` logging filter, `cors_allow_headers`, `incoming_context`, and
  `enqueue_job` / `run_job` on the result. `install=False` keeps the global tracer provider,
  because OpenTelemetry Python sets it only once in a process.
- The Ruby and Python clients have `on_evaluation`, as the TypeScript core has `onEvaluation`.
- Each package has the click-to-job contract: a browser `traceparent`, the server span with a
  flag check and a redacted attribute, the log fields, the producer span and the worker span,
  all in one trace.
- No new UI part, so no new Jig story.
- shortcut: the click-to-job contract uses the in-memory exporter in each package, not the real
  hosts and brokers (Rails, Django, Express, Sidekiq, Celery, BullMQ) in `test-apps/`. Upgrade
  when a contrib instrumentation breaks the context in a real host.
- shortcut: the log bridges are fields and filters (pino `mixin`, Rails log tags, Python
  `logging`), not `semantic_logger` or a `console` patch. Upgrade if users ask.
- shortcut: the guide page for Go, Java and .NET moves to Phase 31, with the other guide pages.

### Phase 27: Errors

- Issues from fingerprints, the states (open, resolved, ignored, regressed) and releases.
- `benchdog sourcemaps upload` in the CLI. The server applies source maps to stack traces.
- Dashboard: issue list and issue page, with the trace, logs and breadcrumbs of each event.

Done in `feature/joe/observe-27-errors` (2026-12-03):

- An error record is a log record with `benchdog.fingerprint` (the RUM sets it). The Observe
  stores have `issues(range)` (count, first and last seen, the newest type and message, and the
  first and last record of each release) and `issueEvents`. ClickHouse reads them from
  `otel_logs`, so the issues need no new pipeline.
- The state of an issue is in the Observe config (`issues`, change kind `issue`, audit action
  `observe.issue`). `issueState` gives `regressed` when a resolved issue has an error after the
  resolve. With a fix release, only that release, or a release first seen after the resolve,
  makes it regress: the old release can still run for some time. This rule is for the server
  only, so it is not in `spec/OBSERVE.md`.
- Source maps: `SourceMapStore` (memory, and `bd_sourcemaps` in schema 004), `PUT
/observe/releases/:release/sourcemaps` (editor, audited as `observe.sourcemap`) and `benchdog
sourcemaps upload`. A frame uses the map of the file that its URL path ends with. The admin
  API applies the maps with `@jridgewell/trace-mapping` when it gives the events of an issue.
- Dashboard: the issue list (with a state filter), the issue page (the state form, and the
  stack, breadcrumbs, trace spans and logs of each of the last 10 events) and the releases page
  (the source map form). `IssueList` and `IssueEventView` have Jig stories.
- shortcut: the fingerprint comes from the SDK, so the server applies source maps to the stack
  that it shows, not before the fingerprint step (OBSERVE.md section 6). Minified names can thus
  give a new issue for each release. Upgrade with a Collector processor or an ingest worker that
  maps the frames first.
- shortcut: the backend SDKs record exceptions as span events with no fingerprint, so only the
  RUM errors make issues now. Upgrade by adding the fingerprint to the exceptions of
  `@benchdog-ts/otel`, the gem and the wheel.
- shortcut: the issue routes read the last 14 days by default (the log retention), and the
  regression check uses the releases in that range.

### Phase 28: Traces, logs and AI spans

- Trace waterfall, trace search, log search with trace links.
- Marquetry spans use the OTel GenAI conventions (model, tokens, cost, latency). Prompt and
  response content is opt-in, and redaction applies to it.

Done in `feature/joe/observe-28-traces` (2026-12-03):

- The Observe stores have `searchTraces` (a trace matches when one of its spans matches the
  span name, the service, the error status and the duration) and `aiUsage`. An AI span has
  `gen_ai.operation.name` or `gen_ai.request.model`. The model is `gen_ai.response.model`, else
  `gen_ai.request.model`; the provider is `gen_ai.provider.name`, else the older
  `gen_ai.system`.
- `@benchdog-ts/otel` has `traceModelCall(call, fn, describe, options)`: a `CLIENT` span named
  `<operation> <model>` with the GenAI attributes, the tokens, the finish reasons and
  `benchdog.gen_ai.cost_usd` (from a price table for each model, in USD for 1M tokens). The
  messages go in `gen_ai.input.messages` and `gen_ai.output.messages` only with
  `captureContent: true`, and the redacting exporter applies the Observe rules to them.
  Marquetry calls this helper, so Benchdog does not depend on Marquetry.
- Routes: `GET /observe/traces` and `GET /observe/ai`. The log search is the Phase 20 route
  `GET /observe/logs`.
- Dashboard: the traces page (the search form and the AI models), the trace page (the waterfall,
  with the model, the tokens and the cost of each AI span, and the logs of the trace) and the
  logs page (each log with a trace links to it). `TraceWaterfall` and `AiUsage` have Jig stories.
  The search forms do not write, so they have no reason field.
- shortcut: `traceModelCall` is in the Node package only. Upgrade with the same helper in the
  gem and the wheel when a Ruby or Python app calls a model.
- shortcut: the cost comes from the price table of the app, not from a price list that Benchdog
  keeps. Upgrade if users ask.
- shortcut: the trace and log pages search the last 7 days. Upgrade with a range picker.

Log search index, done in `claude/zealous-edison-84zshw` (2026-12-12), after a question to Joe
([ADR-0001](docs/adr/0001-log-search-text-index/index.html)):

- The log search read all the rows of its range: `positionCaseInsensitiveUTF8` cannot use the
  token bloom filter on `lower(Body)`. Joe chose a ClickHouse text index over OpenSearch, so
  ClickHouse stays the only Observe store.
- Schema 008 replaces `idx_lower_body` with `idx_body_text`, a text index on `lowerUTF8(Body)`
  with the `splitByNonAlpha` tokenizer. It needs ClickHouse 26.2 or later.
- `logs()` matches `position(lowerUTF8(Body), lowerUTF8(q)) > 0`, as `toLowerCase` in the memory
  store. For the 8 longest runs of 4 or more ASCII letters and digits of `q`, it adds
  `lowerUTF8(Body) LIKE '%<run>%'`. The index serves these filters. With a filter for each run, a
  text of 3,000 words failed: ClickHouse refused the request (too many HTTP parameters).
- With 5,000,000 records, a search for a rare word reads 49,152 rows in 9 ms. Before, it read all
  the rows in 91 ms. A common word costs 3 to 5 ms more. A text with no run of 4 reads all the
  rows, and is 15% slower.
- The ClickHouse search did not match a letter with a lower case of another length (the Kelvin
  sign). Now it finds the same records as the memory store.
- shortcut: the parts on disk get the index when they merge, and the 14-day TTL drops the rest.
  Upgrade: the self-host guide gives the `MATERIALIZE INDEX` command that indexes them now.
- Risk: the index was 58 MiB for 117 MiB of synthetic log data. Measure it on real logs.

### Phase 29: Session replay

- rrweb, lazy-loaded, with mask-all and the unmask allowlist.
- The player in the dashboard, linked from issues, traces and interactions.

Done in `feature/joe/observe-29-replay` (2026-12-03):

- `@benchdog-ts/rum/replay` (a second entry, so not in the RUM budget): `startReplay(rum,
options)` gives `null`, and loads nothing, with no replay consent or out of the sample
  (default 10%). Else it imports rrweb, records, and sends a chunk every 5 seconds and when the
  page hides. rrweb is an optional peer dependency.
- Masks: `maskOptions(unmask)` gives rrweb `maskAllInputs` and `maskTextSelector: '*'`, so rrweb
  sends each text node and each input value through `maskTextFn` and `maskInputFn`. These call
  `replayMasked` of the core with the path of the element, so the spec rule (and its vectors)
  decides. A test records a page with real rrweb in jsdom and checks the snapshot. This closes
  the risk "rrweb and masking".
- The RUM core has `decision(kind)`, `setReplay(id)` and `replayChunk(id, seq, events)`. While a
  replay records, each span has `benchdog.replay: true` (the Phase 20 sampling policy keeps its
  trace) and `benchdog.replay.id`, and each error has `benchdog.replay.id`.
- A chunk is a log record with the event name `benchdog.replay` and the rrweb events as JSON in
  the body. The Collector routes it to `bd_replays` (schema 005, TTL 30 days, `replaysDays` in
  `Retention`), and the events check does not reject it. The memory store keeps the chunks apart
  from the events too. A GDPR or CCPA delete removes the replays of the person.
- Routes: `GET /observe/replays` and `GET /observe/replays/:id` (the events of all chunks, in
  `seq` order).
- Dashboard: the replays page, and the replay page with `ReplayPlayer` (rrweb `Replayer`, loaded
  only on that page). An issue event and a trace with a replay link to it ("Watch the replay").
  `ReplayPlayer` has a Jig story. The privacy form now refuses an unmask selector outside the
  subset of the spec (`isUnmaskSelector` in the core), as OBSERVE.md section 5.1 says.
- shortcut: the player has play and pause only, with no timeline or speed control. Upgrade with
  a timeline when users ask.
- shortcut: no compression of the chunks. Upgrade with rrweb's `pack` if the size of
  `bd_replays` is a problem.

### Phase 30: Alerts

- New and regressed issues, metric thresholds (error rate, p95, vitals), experiment guardrails.
- Channels: Slack, email, webhook. A test send in the channel form.

Done in `feature/joe/observe-30-alerts` (2026-12-03):

- The Observe config has `alerts`: rules, channels and `active` (the signals of each rule that
  fire now). Change kinds `alertRule`, `alertChannel` and `alertState`, with the audit actions
  `observe.alert.rule`, `observe.alert.channel` and `observe.alert.fired`. The audit log and the
  viewers see a channel with no secret and a masked target (`maskTarget`).
- A rule has conditions (`issue.new`, `issue.regressed`, `errors`, `latency` (p95), `vital`
  (p75 of LCP, CLS or INP), `guardrail`), a window in minutes, channels and `enabled`. Each
  condition gives signals (`issue.new:<fingerprint>`, `errors`, `vital:LCP`, ...).
- `POST /observe/alerts/check` (the cron secret, as the experiment check) works out the signals
  of each rule, and `alertTransition` gives the new ones. Each new signal goes once to each
  channel of the rule; a signal that stops firing can fire again later. The state change is a
  write by `benchdog:alerts` (source `worker`), so the audit log is the alert history.
- The Observe stores have `alertMetric` (errors; the p95 span duration; the p75 of a web vital),
  with the nearest-rank quantile in memory and in ClickHouse.
- Channels: Slack (`{ text }`), webhook (JSON, signed with `x-benchdog-signature`, the key
  made by the server; `signWebhook` in the core), and email through the `sendEmail` option of
  the admin API (without it, an email channel is refused). `POST /observe/alerts/test` sends a
  test alert to the values of the channel form before a save; a failed send is `422 INVALID`
  with the reason, because the error codes of the API are fixed.
- Dashboard: the alerts page (rules and channels), the rule form with condition rows
  (`AlertConditionsControl`, with a Jig story) and the channel form with "Send a test".
- shortcut: no delete of a rule or a channel; a rule can be off. Upgrade when users ask.
- shortcut: the check runs from cron, so an alert waits for the next run. Upgrade with a timer
  in the server process if a host has no cron.

### Phase 31: Site and guide

- The site section "Observe" and the guide pages for each phase that do not exist yet.
- A comparison table (Sentry, PostHog, SigNoz, HyperDX, GrowthBook).

Done in `feature/joe/observe-31-guide` (2026-12-03):

- The guide has a new section, Observe, with one page for each part: Overview, Self-Host (the
  Collector, ClickHouse, cron, retention, disk use and backups, which closes the risk "ClickHouse
  upkeep"), Events, Privacy, Experiments, RUM, Backends (with the Go, Java and .NET names), Errors,
  Traces and Logs (with the AI spans), Replay, Alerts and Testing (harness samples with
  `should`). The guide tests render each page and run an a11y audit on it.
- The site has an Observe section, a comparison table (Sentry, PostHog, SigNoz, HyperDX,
  GrowthBook), and an Observe row in "What is released".
- The comparison is our reading of each project on 2026-12-03, and the site says so. Joe checks
  it before the release.

### Phase 31b: Lattice grids

Joe decided on 2026-12-04 that each dashboard grid is a Lattice grid (see "Grids"). A remote
session does this phase. Branch `feature/joe/observe-31b-lattice`, stacked on
`feature/joe/observe-31-guide` (PR #65).

- Move the 12 plain tables to Lattice: the Logs, Traces, Trace, Replays, Releases, Alerts and
  Experiments pages, and the components `issue-list`, `issue-event`, `experiment-results`,
  `events-summary` and `ai-usage`. Also move any other `<table>` with data in
  `apps/dashboard/app` (`grep -rn '<table' apps/dashboard/app`).
- The trace waterfall stays a waterfall if Lattice has no fit for it. Record the reason here.
- The existing acceptance tests keep their meaning. Change their harness calls to the Lattice
  harness, not their expectations, unless a column order changes on purpose.
- Read the Lattice guide and the source in `joegaudet/ember-lattice` (the `ember`, `ui`,
  `virtual`, `theme` and `test-support` packages) before you write code. Do not guess the API.
- Add the Lattice packages to `apps/dashboard/package.json` and `packages/dashboard` if it
  builds the app. Report the bundle change in the PR.
- Check the demo (`pnpm build && pnpm site:build`, then `_site/demo/`, hash URLs) with screenshots
  of each changed page at desktop and phone width, in light and dark themes.
- If Lattice has a bug or a missing feature that blocks a grid, do not patch around it in
  Benchdog. Note it in the PR and in this section, keep that one grid as it is, and go on.

Done in `feature/joe/observe-31b-lattice` (2026-12-04):

- `<DataGrid>` (`apps/dashboard/app/components/data-grid.gts`) wraps `LatticeGrid` from
  `@ember-lattice/ember` 1.0.0 (from npm). Each column gives a value, and optionally a format, a
  cell component, the mono font, an alignment and a minimum width. Each column sorts on a header
  click (`rowSortingFeature`, `sortFn_basic`), on the value: a number column sorts as a number.
  The flex columns fill the card, and on a phone the grid scrolls across.
- The grid is as high as its rows, up to 12 rows (15 for logs, traces, replays, issues and
  events). A longer list scrolls in the grid, and Lattice puts only the rows in view in the DOM.
  Lattice has no auto-height mode, so `<DataGrid>` sets the height from the row count.
- The 15 tables in the 12 files of the phase are Lattice grids. The Level column of a log shows
  `severityText` and sorts on `severityNumber`.
- `@ember-lattice/theme/lattice.css` loads after the Joinery CSS. `app.css` sets the Lattice
  tokens (header, background, hover, padding) to the card colours, in light and dark.
- Tests: `DataGridHarness` extends `GridHarness` of `@ember-lattice/test-support`. The old
  `TableHarness` is gone, and the acceptance tests keep their expectations. New tests: the logs
  grid virtualizes 100 rows and sorts, the traces grid sorts by duration as a number, and the
  experiments grid links to each experiment, each with an axe audit. The Jig story "Data grid"
  shows 500 rows, and the issue list and AI model stories sort a column.
- The trace waterfall stays a waterfall. It is a list of spans with an indent and a bar for the
  time of each span. A grid row has no place for the bar across the trace time.
- Not moved: the flag list, the audit log, the Audience page and the Segments page. They use the
  Joinery `<Table>` component, not a plain `<table>`, so the grep of this phase does not find
  them. Their cells wrap long text, and about 50 checks in their acceptance tests use
  `assert.dom` on row attributes (`data-test-flag`, `data-test-entry`), which a virtual grid
  does not have. Move them in a later phase, with harness calls in place of those checks.
- No Lattice bug blocked a grid.

### Phase 31c: Replay Inspector

The replay page becomes a session inspector: a fitted player with a timeline, speed and skip
inactivity, and six tabs (Activity, Console, Network, Errors, Elements, Info) that follow the
playhead. The replay and the trace viewer link to each other at the span. Joe approved the PRD on
2026-12-04: [docs/prd/2026-12-04-replay-inspector/index.html](docs/prd/2026-12-04-replay-inspector/index.html).
The PRD is the source of truth for this phase: its requirements (FR-1 to FR-16, NFR-1 to NFR-6),
its acceptance criteria (the first tests), its decisions (DEC-1 to DEC-8) and its work items
(WI-1 to WI-11). Open its mock-ups in `docs/prd/2026-12-04-replay-inspector/ui/` for the layout.

- A remote session does this phase. The first base is `docs/joe/replay-inspector-prd`, which is
  stacked on `feature/joe/observe-31b-lattice`.
- Each work item is one draft PR, stacked in this order: WI-1, WI-2, WI-4, WI-3, WI-5, WI-6,
  WI-7, WI-8, WI-9, WI-11, WI-10. Branch names: `feature/joe/observe-31c-wi<N>-<slug>` (for
  example `feature/joe/observe-31c-wi1-capture-spec`). The PR title starts with `[WI-N]`.
- Read the PRD sections of each work item before you write code: the requirements in its
  `data-reqs`, the decision cards, the data model and API cards, and the edge case table.
- Read the API of `@rrweb/record`, `@rrweb/replay` and `@rrweb/rrweb-plugin-console-record`
  2.3.1 in their typings and docs. The Replayer has no `goto`: seek with `play(t)` or `pause(t)`.
  Do not add `rrweb-player`.
- Use the Lattice grids of Phase 31b (`DataGrid`, `DataGridHarness`) for the Activity, Console,
  Network and Replays lists. Do not build a second grid.
- Console capture is on by default for log, info, warn and error. Network headers and bodies are
  off until an admin allow-lists a URL (DEC-2). The always-denied headers are in NFR-3.
- If a decision of the PRD proves wrong, choose the best fix, record it in the PRD (a changelog
  row "<owner> (agent)") and in the PR, and go on.
- After each PR opens, add a PRD changelog row ("WI-N in review: PR #N") and the PR under
  _Related_. When a WI-N starts, set the PRD status to Building. Run
  `npx @skillsaw/cli prd build` and `prd check` on the PRD after each change.
- WI-10 also makes the walkthrough of the PRD flow with real screenshots of the demo, and puts
  its link in `a.walkthrough`.
- Each PR passes the full gate of CONTRIBUTING.md and gives the pass and fail counts.

Done in `feature/joe/observe-31c-wi1-capture-spec` (WI-1, 2026-12-04):

- `spec/OBSERVE.md` 0.5 has section 5.3 (capture rules, URL patterns, denied headers, limits
  and the session sample), section 8.2 (the Benchdog replay events and the chunk summary) and
  section 8.3 (the frustration signals). `spec/vectors/observe/capture.json` has 70 cases.
- `@benchdog-ts/core` has `capture.ts`, and `ObserveRules.capture`. Only the TS core runs
  `capture.json`. The Ruby and Python cores change only `OBSERVE_VERSION`, and pass the new
  payload vector with capture rules.
- `PUT /observe/rules` refuses a denied header, a URL pattern outside the subset and an unknown
  console level, with a 422 as for the other rule errors (the PRD said 400).

Done in `feature/joe/observe-31c-wi2-rrweb-scoped` (WI-2, 2026-12-04):

- `@benchdog-ts/rum/replay` loads `@rrweb/record` 2.3.1 (an optional peer dependency), and the
  dashboard player loads `@rrweb/replay` 2.3.1. The deprecated `rrweb` 2.2.2 is gone from the
  manifests. `@rrweb/record` and `@rrweb/replay` still depend on `rrweb` 2.3.1 inside, so the
  record and the replay code are the same as before.
- No behaviour change: the replay tests and the jsdom mask test pass with no other change.

Done in `feature/joe/observe-31c-wi4-replay-store` (WI-4, 2026-12-04):

- `packages/observe/schema/006_replay_summary.sql` adds the summary columns of `bd_replays` as
  `MATERIALIZED` columns from the chunk attributes, and a bloom filter index on `SessionId`.
- `ObserveStore.replays(env, query)` filters by text, signals and the minimum duration, and gives
  the total. `replayMeta` gives the page loads of the session. `replayErrors` reads the error
  records of a replay in a time range. The memory and the ClickHouse stores pass the same
  contract. A ClickHouse test with 10,000 replays of 50 chunks finds the replays with errors in
  500 ms or less, and the query log shows no read of `Body` or `LogAttributes` (NFR-5).
- The routes: `GET /observe/replays` (`days`, `q`, `signal`, `minDurationMs`, `total`,
  `matched`), `GET /observe/replays/:id` (`meta`, `missing`, `truncated` at 20 MB) and
  `GET /observe/replays/:id/errors` (source-mapped frames and 5 lines of `sourcesContent`).
- A bad query value gives 422 `INVALID`, as for the other query routes (the PRD said 400).

Done in `feature/joe/observe-31c-wi3-sdk-capture` (WI-3, 2026-12-04):

- The RUM core has `listen(listener, detail)`: it tells the replay each request (with the
  headers and a body clone only when `detail(url)` says yes), interaction, navigation, state
  change, flag check and error. It also has `session`, `pageUrl`, `isCollector`, `replayStop`
  and attributes for `replayChunk`. The core is 7.7 kB gzip (budget 15 kB).
- `startReplay` writes the Benchdog events into the same list of events as rrweb, in order. A
  console record or a request waits for the async redaction, and a flush sends the events before
  the first one that waits. The PRD said `addCustomEvent`: the effect is the same, and the order
  stays right.
- The console plugin gets the levels and the limits of NFR-2. The replay counts the records
  itself, so it can send `console-dropped` with the count after 1,000.
- `SignalDetector` applies `frustrationSignals` of the core to the clicks, the DOM mutations, the
  scrolls, the navigations and the errors of the last 10 s. A signal event has `time`, the first
  click, so the player puts it at the right time.
- After the user takes back replay consent, the replay sends one last chunk with only the stop
  event and no person ids (`Rum.replayStop`), because the consent gate drops all other records.
- The replay entry grows by 5.7 kB gzip (budget 6 kB), measured on top of the RUM core with
  rrweb and the console plugin.

Done in `feature/joe/observe-31c-wi5-player` (WI-5, 2026-12-04):

- `ReplayIndex` (`apps/dashboard/app/replay-index.ts`) reads the events one time: the rows of
  each tab, the markers, the inactive periods, the hidden tab, the data gaps, the URL and the
  viewport at each time. `ReplayClock` is the one clock of the page: it drives the rrweb
  Replayer with `play(t)` and `pause(t)`, skips inactivity itself, and keeps the speed and the
  skip choice in the browser.
- `ReplayPlayer` (the stage, the URL bar and the keys), `ReplayTimeline` (a slider with
  `aria-valuetext` in words, markers with text names, merged above 200) and `ReplayControls`.
- The route takes `t`, `tab`, `row` and `at`. "Watch the replay" of an issue event and of a trace
  give `at`, and the page opens 5 s before it. `GET /observe/replays/:id` also gives `gaps`.
- `demo-replay.ts` has the hero session (3 page loads) and a 10-minute fixture. The NFR-1 test
  opens the 10-minute replay 20 times (first frame under 2 s at p95) and seeks to 09:00 in under
  300 ms.

Done in `feature/joe/observe-31c-wi6-inspector` (WI-6, 2026-12-04):

- `ReplayInspector` with the panels Activity, Console, Network, Errors and Info. Each list is a
  `<DataGrid>` (Lattice, virtual rows). `<DataGrid>` takes `onRowActivate` (a click, or Enter
  through `onCellActivate` of Lattice), `rowTone` (each cell gets `data-tone`; CSS marks the row),
  `followIndex` and `onUserScroll`. Lattice did not change.
- The Network detail reads the trace and its logs with the trace routes. A request older than 14
  days says "The trace is older than the trace retention (14 days)".
- The Errors tab reads `GET /observe/replays/:id/errors`, and shows the code of the top frame.
- The meta event of the SDK has `platformVersion` (client hints), so Info says "macOS 15".
- Not done: the web vitals of the page load in Info (the chunks do not carry them), and the
  Network grid on a phone scrolls across in place of hiding the Type and Waterfall columns
  (Lattice has no column visibility for a width).

Done in `feature/joe/observe-31c-wi7-elements` (WI-7, 2026-12-04):

- `ReplayElements` reads the body of the Replayer iframe (`sandbox="allow-same-origin"`, no
  scripts). `ReplayClock.frameVersion` changes at a pause or a seek, not while it plays, so the
  tree reads the DOM only then.
- The tree is a list of buttons, not `role="tree"`: a tree item with buttons in it is nested
  interactive content, and axe refuses it.
- The mask reason uses `replayMasked` of the core with the unmask list of the environment.
- rrweb adds the class `:hover` to an element: the tree does not show it.

Done in `feature/joe/observe-31c-wi8-replays-list` (WI-8, 2026-12-04):

- The Replays page groups the replays into sessions on a Lattice tree grid (`rowExpandingFeature`,
  `createExpandedRowModel`, `getSubRows`; `role="treegrid"`). The open question of the PRD has its
  answer: Lattice 1.0 has tree rows. `<DataGrid>` takes `@subRows`, and only such a grid gets the
  tree features.
- The filters are query params (`q`, `signal`, `days`, `min`) and the API filters (NFR-5).
  `ReplayList.sessions` counts the sessions of the range, for "3 of 214 sessions match".
- The existing list test keeps its meaning: it lists the replay, and its play link opens it.

Done in `feature/joe/observe-31c-wi9-capture-form` (WI-9, 2026-12-04):

- `PrivacySettings` has `consoleLevels`, `networkAllow`, `headers` and `bodies`, and
  `validatePrivacy` checks them with `captureErrors` of the core. The form saves `capture` only
  when the rules had it or it is not the default, so a save of the redaction rules alone does not
  add it.
- `ConsoleLevelsControl` and `TextRowsControl` (`components/capture-controls.gts`) are row-form
  Formwright controls; "Record bodies" uses the switch of the flag form.
- `PrivacySettings.toRules` keeps the parts of the rules that the page does not edit (the consent
  settings). Before, a save of the Privacy page dropped them.

Done in `feature/joe/observe-31c-wi11-trace-links` (WI-11, 2026-12-04):

- `ObserveStore.replayTraces` and `GET /observe/replays/:id/traces` give the traces of a replay
  that the sampler and the retention kept, so "Open trace" is off for the others, with the reason.
  The memory and the ClickHouse stores pass the same contract.
- The inspector rows link to `#/traces/<id>?span=<span id>`. The trace page has a `span` query
  param: `TraceWaterfall` selects, outlines and scrolls to that span, and a click on a span name
  selects it. A span that is not in the trace selects nothing.
- "Watch the replay" gives `at` (the start of the selected span, else the root span) and `row`
  (its span id). The replay page opens the tab of that row. Each browser span with
  `benchdog.replay.id` has "Watch at this span".

Done in `feature/joe/observe-31c-wi10-demo-walkthrough` (WI-10, 2026-12-04):

- The demo hero session `s-81c2` has three page loads. Page load 2 has console lines, a rage
  click, the failed `POST /orders` with trace `7bf92f35…4736`, and a `CardError` at 00:56.4 whose
  issue links to the replay. The demo source map gives the error its source code.
- The Replay guide page covers the capture rules, the Replays page, the replay page and its tabs,
  the links between replays and traces, and a test of the sample rule.
- The walkthrough `docs/walkthroughs/2026-12-04-replay-inspector/` has nine screenshots of the
  demo (`npx @skillsaw/cli walkthrough capture`), and the PRD links to it.

After the demo, Joe found four problems (2026-12-04): no mouse in the replay, "Open trace" links
that look the same on and off in dark mode and leave the replay, a player and an inspector of two
heights, and no Joinery shell. The PRD adds FR-17 to FR-19 and the work items WI-12 to WI-16. Each
is one draft PR, stacked on PR #90 in this order: WI-12, WI-13, WI-14, WI-15, WI-16.

Done in `feature/joe/observe-31c-wi12-joinery-shell` (WI-12, 2026-12-04):

- `@ember-joinery/*` is 1.1.0. `DashboardShell` (`components/dashboard-shell.gts`) is the Joinery
  `AppShell` with `fullscreen` and the `alt` layout: the sidebar is `shell.Sidebar` (a `nav`
  named "Main"), the outlet is in `shell.Main`, and the live banner is `shell.Header`.
- `DashboardShellHarness` (`tests/harnesses/shell.ts`) drives the shell with Joinery's
  `AppShellHarness`. The published `AppShellHarness` 1.1.0 is not a Harnessed harness (it has no
  `should` and no `read`), so the dashboard harness holds it and gives each reading as a method.
  The existing tests that read the frame did not change.

Done in `feature/joe/observe-31c-wi13-split-view` (WI-13, 2026-12-04):

- `ReplaySplit` (`components/replay-split.gts`) is a Joinery `ResizablePanelGroup` named
  `replay-split`: the player, a handle named "Resize the inspector", and the inspector (58% and
  42% at first). The browser keeps the sizes for each orientation. Below 48rem the panels stack.
- The replay page fills `Main`, and `Main` does not scroll on a desktop. The player fits the width
  and the height of its stage (`@fitHeight`). `<DataGrid @fill>` takes the free height of a flex
  column in place of `maxRows`; a resize of the grid does not turn off "Follow playback".
- The inspector is narrower than the 42rem column of before, so the Network grid scrolls across
  more often. The inspector harness scrolls a grid to its last column before it reads a row
  action. The time columns are 96 px, so the time shows in full.
- `ReplaySplitHarness` (`tests/harnesses/split.ts`) holds Joinery's `ResizableHarness`, as the
  shell harness does.

Done in `feature/joe/observe-31c-wi14-trace-panel` (WI-14, 2026-12-04):

- `ReplayTracePanel` (`components/replay-trace-panel.gts`) shows the `TraceWaterfall` of the trace
  page in a third panel of `ReplaySplit` (`@trace`), with a handle named "Resize the trace". The
  three sizes have their own storage key. `TraceWaterfall` takes `@current`, the span at the
  playhead (of the spans that cover the time, the one that starts last).
- `ReplayTracesService` has the panel state: `shown` (the key `benchdog.replay.trace`, off at
  first) and `opened` (the trace and the span). "Open trace" is now a button that opens the trace
  in the panel; it does not seek the player. "Open full page" is the link to the trace page. The
  two WI-11 tests that followed "Open trace" to the trace page now follow "Open full page".
- `DataGrid` ignores a scroll across, and any scroll in the two frames after a resize, for
  "Follow playback".

Done in `feature/joe/observe-31c-wi15-open-trace-fixes` (WI-15, 2026-12-04):

- The token `--bd-link` (green text in light, green in dark) colors an "Open trace" that is on,
  with an underline. One that is off is muted, with a crossed circle and the tooltip. The Trace
  columns are 124 px, so the off state shows in full.
- The cause of "the trace page does not select the span": the Stripe row of the hero replay
  pointed at a span that the demo trace did not have. The demo now has that span, and the traces
  of the cart, the address click, the quote and the 5 rage clicks. "Edit card" stays off. Page
  loads 1 and 3 each have an API request with a kept trace. A demo test checks each link of each
  replay. The newest demo trace is now the API trace of page load 3.
- `DataGrid` counts a scroll as the user's only within 1 s of a wheel, touch, pointer or key in
  the grid. A harness that reads a virtual grid scrolls it, and that turned "Follow playback" off
  at random. `scrollGrid` of the inspector harness sends a wheel first, as a user does.

Done in `feature/joe/observe-31c-wi16-replay-mouse` (WI-16, 2026-12-04):

- The player imports `@rrweb/replay/dist/style.css`: the cursor of the user, its click ripple and
  the trail canvas get their style. "Mouse trail" (beside "Skip inactivity") sets `mouseTail` of
  the Replayer through `ReplayClock.setTrail`; it is off at first, and the key
  `benchdog.replay.trail` keeps the choice.
- `withMousePaths` gives the demo hero replay a mouse position each 50 ms in the second before
  each click and input, through the positions that the replay has. Out of that second the mouse
  does not move, so the 30 s of inactivity stays inactive (the PRD said "between all clicks").
- Opening the trace panel moved the rows of the grid, and that turned "Follow playback" off:
  `DataGrid` ignores the scrolls that it makes itself.
- The walkthrough has 10 screenshots again, with the new layout, and the new step "See the trace
  beside the replay". `walkthrough check` and `prd check` pass.

Joe chose a grouped sidebar after the demo (2026-12-04). The PRD adds FR-20 and WI-17, stacked
on PR #96.

Done in `feature/joe/observe-31c-wi17-sidebar-groups` (WI-17, 2026-12-04):

- `DashboardShell` puts the Joinery `SidebarProvider` (`dashboard-nav`) around the `AppShell`,
  and the Joinery `Sidebar` with `@collapsible="icon"` in `shell.Sidebar`. `navGroups`
  (`app/navigation.ts`) gives the four groups by job; a group shows only the pages that the
  backend has. The environment and the user are in the sidebar footer.
- The trigger "Sidebar", ⌘B (Ctrl+B) and the rail collapse the sidebar to icons, each with a
  tooltip. The key `benchdog.sidebar` keeps the rail, and `benchdog.sidebar.groups` keeps the
  open groups (the app keeps its other choices in the browser storage, not in a cookie). On a
  phone, the bar over the page has the trigger "Menu" of the sheet.
- The label of the group of the current page is disabled, so the group stays open and the Tab
  key skips the label. The rail shows the icons of all groups and hides the labels.
- `NavCountsService` loads the counts after each transition. A new issue is an open issue with
  no status. A badge has `role="status"` and a name such as "3 pending".
- A link in a line of text now has an underline. With the new sidebar, axe found two such links
  ("Go to Segments", "Watch the replay") that had only their color (WCAG 1.4.1).
- `DashboardShellHarness` reads the sidebar with Joinery's `SidebarHarness` and
  `CollapsibleHarness`. The tests that find a link by `data-test-nav-<page>` did not change. The
  order test of WI-12 has the new order. A story clicks with the Harnessed driver: `settled()` of
  `@ember/test-helpers` in a Jig play waits for the play itself.

### Phase 31d: Distributed Traces and Code Links

The trace page becomes a distributed trace view in the style of Datadog (flame graph, waterfall,
span list, span panel), and spans, error stacks and logs link to code in both directions. The
PRD is the source of truth: [docs/prd/2026-12-05-trace-code-links/index.html](docs/prd/2026-12-05-trace-code-links/index.html)
(FR-1 to FR-19, NFR-1 to NFR-6, DEC-1 to DEC-8, WI-1 to WI-15). Joe asked on 2026-12-05 to
build it on a remote runner and to merge when it is complete. The recommended options of the
PRD open questions stand: context lines on by default with redaction, no ADR before WI-3 (record
DEC-4 in the PRD), the Code page in the OBSERVE group after Traces, and no extra code hosts.

Before the work items, two lead items (Joe, 2026-12-05):

- **L-1 Lattice 1.1.0.** Move `@ember-lattice/core`, `ember`, `test-support` and `theme` from
  1.0.0 to 1.1.0 (the latest on npm) in each package that uses them, with the lockfile.
- **L-2 The template form everywhere.** Lattice 1.1 configures a grid in its template (Lattice
  ADR 0028 "the template is the configuration", ADR 0029 "cell blocks render into anchors"):
  `<LatticeGrid @data as |g|>` with `<g.Column>` declarations and named cell blocks. Move each
  Benchdog grid from `DataColumn` objects and `data-grid.gts` to the template form. Keep the
  engine form only where the columns are generated. Each new grid of Phase 31d uses the template
  form too.

Order and branches: L-1, L-2, then WI-1 to WI-15 in PRD order, each one draft PR stacked on the
one before it, the first on `docs/joe/trace-code-links-prd`. Branch names:
`feature/joe/observe-31d-l1-lattice-1-1`, `feature/joe/observe-31d-l2-lattice-template`,
`feature/joe/observe-31d-wi<N>-<slug>`. The PR title starts with `[L-N]` or `[WI-N]`.

After WI-15:

- **Marketing site.** Update the landing page `docs/site/index.html` and the guide pages in
  `docs-app` for the trace view, the code links, the Code page, `benchdog code` and
  `benchdog releases set`, and for the Replay Inspector, with real screenshots of the demo.
  One more draft PR, `feature/joe/observe-31d-site`.
- **Merge.** Joe asked for the merge when the work is complete. This rule replaces "Do not
  merge" for Phase 31d only. When every PR of the stack from #77 to the site PR has a green CI
  and no open review comment, merge them into `main` in stack order: #77 first, then each PR
  after its base is merged (change its base to `main`, wait for CI, merge with a merge commit).
  Do not merge a PR with a red check: fix it first. Do not tag, release or publish to npm. The
  push to `main` publishes the site through `pages.yml`; check that the run passes.

Done in `feature/joe/observe-31d-l1-lattice-1-1` (L-1, 2026-12-05):

- The dashboard uses `@ember-lattice/*` 1.1.0. The packages are less than one day old, so
  `pnpm-workspace.yaml` excludes them from `minimumReleaseAge`, as it did for 1.0.0.

Done in `feature/joe/observe-31d-l2-lattice-template` (L-2, 2026-12-05):

- `<DataGrid>` renders `<LatticeGrid @data>` in the template form and yields its declarations:
  `<DataGrid @label @rows … as |g|>` with `<g.Column @id @label @value>` and `<:cell as |c|>`
  blocks (`c.data` is the row, `c.text` the formatted value). The column objects (`DataColumn`)
  and `constructTable` are gone. No Benchdog grid has generated columns, so none keeps the
  engine form. `scripts/lattice-template.test.mjs` fails on a `constructTable(` call, a
  `DataColumn` or a `<DataGrid @columns>`.
- In the template form a column sorts only with `@sortable={{true}}`. `<DataGrid>` gives the
  other defaults of the old column objects as `defaultColumn` (flex 1, min width 96, the
  `basic` sort) and `sortDescFirst: false`.
- A cell component of the dashboard gets the data row (`DataCellSignature<T>`), not the Lattice
  cell args. `LevelColumn` is a shared declaration: `<LevelColumn @g={{g}} />`.
- The tone of a replay row (`current`, `past`, `future`, `selected`, `failed`) is now
  `data-tone` on the row element, set by a modifier of `<DataGrid>`. With no `ToneCell` around
  each cell, the cells are the cell blocks of the template. The inspector harness reads the tone
  of the row; the tests did not change.
- The Network waterfall bar reads the replay length from its component. The module variable
  (a `shortcut:`) is gone.
- Found on the way: in a `.gts` template, a module constant with the name of an HTML element
  (`p`) makes `<p>` a component call. The p-value function is now `pOf`.

Done in `feature/joe/observe-31d-wi1-code-spec` (WI-1, 2026-12-05):

- `spec/OBSERVE.md` 0.6 has section 11: the code attributes and their old names (11.1), the
  in-app rule (11.2), the frame list `benchdog.frames` and the context window (11.3), the
  browser source path and the path maps (11.4), and the host links, the git remote and the
  release code from the environment (11.5). Section 6 says that backend frames use files
  relative to the project root. `spec/vectors/observe/code.json` has 65 cases.
- The PRD said "section 9". Section 9 is the list of vector files, and the code quotes the
  section numbers, so the new rules are section 11.
- The TS core (`code-links.ts`), the gem (`observe_code.rb`) and the wheel (`observe.py`) pass
  the same vectors, and each has `OBSERVE_VERSION` 0.6.

Done in `feature/joe/observe-31d-wi2-release-code` (WI-2, 2026-12-05):

- The code metadata of a release (`ReleaseCodeRecord`: the service, the repository, the commit
  and the path maps) is in the Observe config (`releases`), with the audit action
  `observe.release`, as the experiments and the alert rules are. The PRD planned a
  `ReleaseStore` with a `bd_releases` table. The config store already has the audit and both
  backends, so the table waits (a `shortcut:` in the type).
- `PUT /observe/releases/:release` (editor, reason) checks the values: an https URL, 7 to 40 hex
  digits, at most 20 path maps of 200 characters. `GET /observe/releases/:release` and
  `GET /observe/code/releases` (all releases, for the Releases page) give `codeHosts`, the
  hosts of the server option of that name.
- `benchdog releases set <release> --service … --reason …` reads `git remote get-url origin` and
  `git rev-parse HEAD` when `--repo` or `--commit` is not given, and prints one line.
- The Releases page has the section "Code links": a grid and a form. A path map is one
  `from=to` line in a text area, as the `--path-map` of the command; not a row form.
- The `vcs.*` resource attributes of the spans join the stored values in the trace route (WI-7):
  a value that an editor set wins.

Done in `feature/joe/observe-31d-wi3-node-sdk` (WI-3, 2026-12-05):

- `startBenchdogOtel` has `codeOrigin`, `logCodeOrigin`, `contextLines`, `repositoryUrl`,
  `commit` and `projectRoot`. The resource gets `vcs.repository.url.full` and
  `vcs.ref.head.revision` from the options or from `releaseCode(process.env)`.
- The `CodeOriginProcessor` puts the first in-app frame on each entry span; `traced()` and
  `runJob()` put the frame of their call on their spans. The http instrumentation starts its
  server span in `Server#emit`, where no app frame is, so `tracedRoute(handler)` gives the route
  line and the handler name to the server span of Express, Fastify and Hono (a `shortcut:`: the
  line of the `tracedRoute()` call, not the body of the handler).
- `benchdogPinoMixin()` adds the trace ids, and the caller at warn and above (`'all'` or `false`).
- Each span exception writes one error record with `benchdog.fingerprint` and `benchdog.frames`,
  at the span end (`onEnd`), so the exceptions of the instrumentations become issues too. The
  frames have redacted context lines from the disk (`contextLines: false` turns them off).
- `serverTiming()` and `honoServerTiming()` add `Server-Timing: traceparent` to HTML responses.
  The NFR-2 benchmark (`pnpm --filter @benchdog-ts/otel bench`) gives a p50 difference of about
  19 µs; its test allows 90 µs (the lowest of 3 runs), because the GitHub runners measured 72 to 83 µs. Next.js and NestJS have no hook of their own.

Done in `feature/joe/observe-31d-wi4-ruby-sdk` (WI-4, 2026-12-05):

- `Benchdog::Otel.configure` takes `code_origin:`, `log_code_origin:` (`:warn`, `:all`, `false`),
  `context_lines:`, `repository_url:`, `commit:` and `project_root:` (default `Rails.root`, else
  the current folder). The resource gets the VCS attributes from the options or from
  `Observe.release_code(ENV)`.
- The server span of a Rails action gets the code origin from
  `instance_method(action).source_location`, through `start_processing.action_controller`. The
  consumer span of `run_job` and each span of the new `traced(name) { }` get the first in-app
  caller. `log_fields(level)` and `log_tag(level)` add the caller at the levels of
  `log_code_origin`.
- An exception in `traced`, `run_job` or a controller action writes one error log record with
  `benchdog.fingerprint`, `benchdog.frames` and redacted context lines. The records go out with
  `opentelemetry-logs-sdk` and the OTLP logs exporter.
- `Benchdog::Otel::ServerTiming` adds the Server-Timing header to HTML responses. The NFR-2
  spec measures about 6 µs added at p50 for 10,000 `traced` calls.
- Ruby 3.3 gives only the method name as the label (`charge`); Ruby 3.4 gives
  `PaymentService#charge`. The ActionPack instrumentation, not "Rails", installs the Rack span.
  No Sidekiq hook: jobs use `run_job`.

Done in `feature/joe/observe-31d-wi5-python-sdk` (WI-5, 2026-12-05):

- `benchdog_otel.configure` gets `code_origin`, `log_code_origin`, `context_lines`,
  `repository_url`, `commit` and `project_root`. The resource gets the VCS attributes from
  `release_code`. The OTel minimum version is now 1.45 (the logs SDK API changed after 1.30).
- Server spans of Django views (`benchdog_otel.django.CodeOriginMiddleware`, in the wheel with
  the extra `[django]`: `benchdog-django` is the flags app and has no OTel) and Flask views
  (`benchdog_otel.flask.code_origin`), job spans and `traced()` spans get `code.*`.
- `TraceFilter` adds the caller from `pathname`, `lineno` and `funcName`, with 0 extra stack
  captures. `otel.log_handler()` exports the records with the relative path: the stock OTel
  handler writes the absolute `pathname` over it.
- An exception on a span (`traced`, `run_job`, a Django view) writes an error record with
  `exception.*`, `benchdog.fingerprint` and `benchdog.frames`, innermost first, with 5 redacted
  context lines.
- `server_timing(wsgi_app)` and `ServerTimingMiddleware` add the Server-Timing header to HTML
  responses. The NFR-2 benchmark gives about 11 µs at p50. No Celery hook: jobs use `run_job`.

Done in `feature/joe/observe-31d-wi6-rum-server-timing` (WI-6, 2026-12-05):

- The RUM core sends a page load span. A `traceparent` Server-Timing entry on the navigation
  entry gives it the server trace and parent; else it starts a new trace (FR-8).
- The replay records the document request from the navigation entry (the Resource Timing
  observer never got it). The request has the trace id and the span id of the server span, or
  `noTrace`. `OBSERVE.md` 8.2, `capture.json` and the core type have the field.
- An interaction span gets the `code.*` origin of its handler (FR-12). The handler frame comes
  from one stack capture when the handler starts the first child span, because the capture
  listener of the RUM core runs before the handler. `codeOrigin: false` turns it off.
- `createRum` is 8,108 bytes gzip: +427 on the WI-1 base of 7,681. `size.test.ts` checks the
  limit of +600 (NFR-2).

Done in `feature/joe/observe-31d-wi7-code-store` (WI-7, 2026-12-05):

- Schema 007 adds the materialized columns `CodeFile`, `CodeLine` and `CodeFunction` to
  `otel_traces` and `otel_logs`: the new OTel names first, then the old names. An exception
  record with no `code.*` gets the first in-app frame of `benchdog.frames`. Each table has a bloom
  filter index and an n-gram index on `CodeFile` (the n-gram index serves the suffix match).
- `ObserveStore` has `codeFiles`, `codeLines` and `traceFacets`, and `LogQuery` takes `spanId`,
  `codeFile` and `codeLine`. The memory store and ClickHouse pass the same contract.
- `GET /observe/code` gives the files, or the lines of one file, for 1, 7 or 14 days (or `from`
  and `to`). `GET /observe/traces/:id` adds `releases` (stored values win, field by field, over
  the `vcs.*` resource attributes), `codeHosts` and `truncated` (20,000 spans), and maps the code
  origin of browser spans with the source maps.
- Each issue event adds `frames`, `releaseCode` and `causes` (the exceptions of other services in
  the same trace, 1 hour around the event). `release` stays the release name.
- `pnpm --filter @benchdog-ts/observe load:code` measures NFR-5: at 50 million spans, the code of
  one file is 521 ms at p95. The list of all files is 1.5 s at p95 (`shortcut:`: the rollup table
  of DEC-7).

Done in `feature/joe/observe-31d-wi8-trace-shell` (WI-8, 2026-12-05):

- `TraceModel` (`app/trace-model.ts`, pure, with unit tests) builds the span tree, the depths, the
  self times, the exec time of each service, the span groups, the hops and the clock skew. An
  external call with no server child gets the host of its URL as its service (`api.stripe.com`).
- The trace page uses the full width. `TraceHeader` shows the request of the trace (the first
  server or client span: a browser trace starts with a click), its service and status, the time,
  the counts, the start, the release with its commit link, the trace id, the replay and the
  person. `ServiceLegend` shows the exec time of each service; `serviceColor` hashes a service
  name into 8 tokens (`--bd-svc-0` to `--bd-svc-7`).
- `SpanPanel` shows the selected span (else the root span) with the tabs Overview, Attributes,
  Errors and Logs. The Overview shows only the sections with content. Below 64rem the panel goes
  under the view.
- `app/demo-trace.ts` is the 15-span trace of the PRD; the tests, the stories and later the demo
  use it. The heading of the trace page is now the request of the trace, not "Trace": three old
  tests changed that expectation.

Done in `feature/joe/observe-31d-wi9-flame-graph` (WI-9, 2026-12-05):

- `FlameGraph` is the default view (DEC-1; the view of the last visit stays in
  `benchdog.trace.view`). Each span is a button at its time (DEC-8), in rows by depth, with its
  name and duration when they fit. A canvas minimap shows the zoom window. A double click, a drag
  on the axis, Ctrl and the wheel, `+` and `-` zoom; Escape resets; the window is `from` and `to`
  in the URL.
- The arrow keys move to the parent, the first child and the siblings, Enter selects. The name of
  a bar is its text with hidden parts ("SELECT products, shop-api, 9 ms"), not an `aria-label`,
  so the name contains the visible text (WCAG 2.5.3).
- Bars under 1 pixel next to each other merge into one bar "N small spans" that zooms in.
- "Find a span" (`matchSpans`: text, `service:`, `status:`, `duration:`), "Errors only" and
  "Critical path" dim the other spans. The critical path is the longest child at each level: the
  PRD said "the child that ends last", but then a short span at the end (an audit insert, a job
  send) hides the slow call.
- A 2,000-span trace renders in about 130 to 300 ms in the development build of the test run
  (NFR-1). The minimap draws after the render.
- The old tests that use the waterfall of the trace page switch to it through the harness.

Done in `feature/joe/observe-31d-wi10-waterfall-list` (WI-10, 2026-12-05):

- `TraceWaterfall` now builds its rows from `TraceModel`: the service colour, an error mark, the
  service of an external call, a collapse control ("3 hidden"), "Collapse all" and "Expand all",
  a time axis, and the outline of the critical path. Above 200 rows only the rows in view are in
  the DOM (NFR-1). The replay panel and the Network tab use the same component.
- `SpanList` is a Lattice grid in the template form: one row for each service and span name,
  with the count, the mean, the exec time and its percent, and an error count badge. A click
  selects the slowest span of the row.

Done in `feature/joe/observe-31d-wi11-code-link-stack` (WI-11, 2026-12-05):

- `codeLink` (`app/code-links.ts`) builds a code link in the browser: the path maps of the
  service, the host link at the commit (GitHub and Gitea, GitLab, Bitbucket, and the hosts of
  `codeHosts`), and the editor link of the viewer. A library file gets no host link; a release
  with no repository gets a hint. `CodeLink` shows it; `CodeSettingsService` keeps the editor and
  the folder in the keys of the code references page (`benchdog.editor`, `benchdog.root`).
- `StackView` shows the frames as rows with "In app", "All frames" and "Raw". Library frames
  between app frames are one row ("9 frames in node_modules (ember-source, …)"). The first in-app
  frame shows its context lines. The backend causes of the same trace follow under "Caused by a
  backend error in the same trace".
- The issue page has the stack view and the Code links box (repository, commit, path maps,
  editor and folder). The span panel links the code origin, and its Errors tab has the stack
  view. Each cause of an issue event now has its own `release` and `releaseCode`, and the issue
  response has `codeHosts`.
- The replay Errors tab keeps its frame list and the code of the top frame (FR-9 of the Replay
  Inspector), with a link to the issue page, which has the stack view.

Done in `feature/joe/observe-31d-wi12-log-detail` (WI-12, 2026-12-05):

- The logs grid has a Code column with the code link of each record (`releaseCodeOf`: the stored
  release code, else the `vcs.*` resource attributes). A click on a row opens `LogDetail`: the
  body, the level, the service, the release, "Written by" with the code origin, the span (named
  from its trace) and the trace, "Watch the replay at this log" when the record has a replay,
  and all attributes.
- The search reads `trace:<id>`, `span:<id>` and `code:<file>[:<line>]` (`parseLogSearch`), and
  the rest is the text. An error record with no body shows its exception.

Done in `feature/joe/observe-31d-wi13-code-page` (WI-13, 2026-12-05):

- The Code page (`#/code`, in the OBSERVE group after Traces) lists the files with telemetry
  (the most errors first), and the lines of a file with their spans and p95, errors and logs by
  level. A selected line shows its issue, its newest trace and replay, its code link, and the
  context lines of its newest error. The range is 1, 7 or 14 days. The page shows the command
  that gives the same data.
- `benchdog code <file>[:<line>] --api <url> [--env] [--days] [--json]` prints the telemetry
  and the link of the Code page. An absolute path becomes relative to the git root; a path
  outside it gives exit code 2. No telemetry prints the text of the page and exit code 0.
- The sidebar has "Code" between Traces and Logs: four tests of the sidebar order changed.

Done in `feature/joe/observe-31d-wi14-traces-list` (WI-14, 2026-12-05):

- `GET /observe/traces` takes `release` and `maxDurationMs`, and gives the facets of the same
  search with the traces. Each trace has its service count and, for each service, the sum of the
  durations of its spans. That sum is not the exec time: a child span that overlaps its parent
  counts twice. The exec time needs the span tree of each trace, and the list does not load it.
- `release` matches a trace when one of its spans has that release. `maxDurationMs` compares
  with the duration of the whole trace; `minDurationMs` still compares with one span.
- The traces list has one search field (`parseTraceSearch`), range buttons (1 h, 24 h, 7 d),
  facets with counts, a histogram of 20 bins with p50, p95 and p99 (a drag sets
  `duration:<from>..<to>`), and a grid with the start, the root span, the root service, the
  duration, the span and service counts, and a bar of the time by service.
- The search takes `status:error` only: the store has no filter for traces with no error, so the
  "Ok" facet shows its count with no checkbox.

Done in `feature/joe/observe-31d-wi15-replay-trace-demo` (WI-15, 2026-12-05):

- The trace beside the replay follows the selection (FR-9): the trace that "Open trace" chose,
  else the trace of the selected row, else the newest kept trace that started before the
  playhead. It shows the flame graph (or the waterfall) and a compact span panel. A row
  selection clears the choice of "Open trace".
- The Network tab shows "No trace: the server sent no Server-Timing" for a document with
  `noTrace` (FR-8).
- The demo: the failed order trace has 16 spans in 5 services and the Stripe API, with code
  origins; the backend error has its frames with context lines; two log records have a code
  origin; each service and release has its code links (repository, commit, path maps).
- The walkthrough `docs/walkthroughs/2026-12-05-trace-code-links/` has nine screenshots of the
  demo (`npx @skillsaw/cli walkthrough capture`), and the PRD links to it.

Done in `feature/joe/observe-31d-site` (the site of Phase 31d, 2026-12-05):

- The landing page has "From an error to its line of code", with three screenshots of the demo:
  the flame graph, the stack of an issue with its backend cause, and the Code page.
- The guide has the page "Code links" (the code origin, the code links of a release and
  `benchdog releases set`, the stack of an error, the Code page and `benchdog code`). "Traces and
  Logs" has the traces list, the trace page and its views, and the log detail. "Replay" has the
  trace panel that follows the selection, and the "No trace" text. Each has screenshots of the
  demo.

### Phase 32: IAB TCF v2.2

- Only after Joe registers Benchdog as a CMP with IAB Europe (see Risks).

### Phase 33: Observe 1.0

- Freeze `spec/OBSERVE.md`, the event schema format and the query API.

## Remote execution

A remote Claude Code session (cloud) does Phases 20 to 31. Phase 19 is done (PR #35). Phase 32
waits for Joe's IAB registration, and Phase 33 waits for Joe. The session has no access to Joe's
machine, so all context is in the repo. The Phase 20 research is in
[BENCHDOG_OBSERVE_RESEARCH.md](BENCHDOG_OBSERVE_RESEARCH.md).

**Before the launch (local, one time)**

1. Push `feature/joe/observe-spec` (PR #35). The Observe stack starts on it.
2. In the cloud environment for `joegaudet/benchdog`, give push access to the repo.
3. Make sure that the cloud image has Node 22.12+, pnpm, Ruby 3.3+, Python 3.11+ and Docker (for
   ClickHouse and the OTel Collector). If Docker is not there, the session runs the container
   tests only in GitHub Actions and says so in each PR.

**Rules for the remote session**

- Read `AGENTS.md`, `CONTRIBUTING.md`, the Observe decisions in `docs/prd/2026-12-01-benchdog-plan/index.html`, this file and
  `BENCHDOG_OBSERVE_RESEARCH.md` first. Then read the code that the phase touches, and reuse its
  patterns, helpers and names.
- The token push command in `AGENTS.md` is for Joe's machine only. In the cloud, push with the
  GitHub access of the session.
- One phase is one draft PR, stacked on the PR before it. The first base is
  `feature/joe/observe-spec`. Branch names: `feature/joe/observe-<N>-<slug>` (for example
  `feature/joe/observe-20-ingest`).
- Test first: write the test, see it fail, then implement.
- Follow "Rules for every phase" and "Forms" in this file. Every new package and component has a
  Harnessed harness. Every new TS and Ember test uses `@harnessed-ts/should` matchers. Examples:
  `packages/ember/src/toolbar.harness.ts`, `test-apps/ember/tests/pages.ts`, and the
  `ObserveCoreHarness` from Phase 19.
- Services (ClickHouse, the Collector) run in Docker. Tests that need them also run in CI: add the
  service to `.github/workflows/ci.yml`, the same way as Postgres and Redis.
- Run the full gate from `CONTRIBUTING.md` before each push. Put the pass and fail counts in the
  PR body. Spec vector tools need Python 3.11+.
- No suppression: no `@ts-ignore`, `eslint-disable`, `# type: ignore`, skipped tests or widened
  types.
- Make the smallest complete change. A known limit gets a comment
  `shortcut: <limit>, <when to upgrade>`.
- Commit with explicit paths. Never `git add .` and never `--no-verify`. End each commit message
  with the `Co-Authored-By` line for the model of the session.
- Add a "Done in `<branch>`" note under each phase, and a changeset for each changed published
  package.
- Do not merge, tag or publish. If a decision proves wrong, choose the best fix, and record it
  under the phase and in the PR. Do not stop to ask.
- Open items from Phase 19 that later phases must close: store the redaction and mask rules
  with audit and a dashboard form (Phase 20 or 21, now from config with a `shortcut:`), the
  Consent Mode mapping (22), the check of custom patterns in the form (21), a size limit for the
  exposure `seen` set (24), and custom fingerprints (27).
- Write all text in ASD-STE100 Simplified Technical English.
- At the end, report the PR list and the one release command from the `oss-release` skill:
  `cd <repo> && bash ~/.claude/skills/oss-release/release.sh --merge <branch>`.

**Launch brief** (paste into the remote session)

> In `joegaudet/benchdog`, check out `feature/joe/observe-spec`. Read `CLAUDE.md`,
> `CONTRIBUTING.md`, `docs/prd/2026-12-01-benchdog-plan/index.html`, `BENCHDOG_OBSERVE_PLAN.md` and
> `BENCHDOG_OBSERVE_RESEARCH.md`. Do Phases 20 to 31 of `BENCHDOG_OBSERVE_PLAN.md` in order, with
> no check-ins. Follow its "Rules for the remote session". Each phase is one stacked draft PR.
> When all phases are done, reply with the PR list and the release command.

**Launch brief for Phase 31c** (paste into the remote session)

> In `joegaudet/benchdog`, check out `docs/joe/replay-inspector-prd`. Read `CLAUDE.md`,
> `CONTRIBUTING.md`, `BENCHDOG_OBSERVE_PLAN.md` (Phase 31c and "Rules for the remote session") and
> the PRD `docs/prd/2026-12-04-replay-inspector/index.html`. Do the work items WI-1 to WI-11 of the
> PRD in the order of Phase 31c, with no check-ins. Each work item is one stacked draft PR. When
> all are done, reply with the PR list and the release command.

## Risks and open items

- **TCF registration.** A valid TC string needs a CMP that IAB Europe registered. That is an
  outward step with a fee and an audit. Joe does it. Until then, Benchdog does not ship TCF.
- **Collector rule updates.** The Collector does not reload processor config by itself. The plan
  is an OpAMP supervisor that applies the new config when a rule changes. If that is too heavy
  for self-host, the fallback is a restart and SDK-side redaction only in the meantime.
- **15 kB budget.** OTLP JSON is large. If the core goes over, cut the encoder first, then move
  vitals to a lazy chunk.
- **rrweb and masking.** rrweb masks by CSS class and selector. The Harnessed unmask list must
  compile to rrweb options. Test it with vectors in the replay phase.
- **ClickHouse upkeep.** Self-host users run ClickHouse. The guide must cover backups, TTL and
  disk use.
- **Scope.** This is as large as the flag plan. Each phase must ship on its own. The phases after
  Phase 23 can move if the analytics slice needs more work.
