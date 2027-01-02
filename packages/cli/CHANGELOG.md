# @benchdog-ts/cli

## 0.10.1

### Patch Changes

- Updated dependencies [488bdfa]
- Updated dependencies [bb3bb4d]
  - @benchdog-ts/core@0.10.1
  - @benchdog-ts/migrate@0.10.1
  - @benchdog-ts/observe@0.10.1

## 0.10.0

### Minor Changes

- 9352c9b: Add OpenSearch as an extra sink for the log records. `collectorConfig` takes an `opensearch`
  option, and `benchdog collector-config` takes `--opensearch`, `--opensearch-index` and
  `--opensearch-auth`. ClickHouse stays the store of the dashboard.

### Patch Changes

- 7b6a1cf: An error and an unknown command exit with 2 and one line on stderr. The exit code 1 is now only the answer of a check: a broken audit chain, an unused flag, a lint finding or an API error of `benchdog code`. `events codegen` escapes the event names and the descriptions, and refuses two events that have one class name. `audit-verify` encodes the name of the environment.
- 62924a3: `benchdog collector-config --cors <origin>` now allows the `content-type` header. The RUM SDK sends
  `content-type: application/json`, so before this change the browser blocked each RUM record that
  went to a Collector on another origin. Write the Collector config again and deploy it.
- Updated dependencies [62924a3]
- Updated dependencies [ddc0ec4]
- Updated dependencies [9566e0b]
- Updated dependencies [be88a85]
- Updated dependencies [9352c9b]
  - @benchdog-ts/observe@0.10.0
  - @benchdog-ts/core@0.10.0
  - @benchdog-ts/migrate@0.10.0

## 0.9.0

### Minor Changes

- 6521364: Add the Migrate compiler (`@benchdog-ts/migrate/compiler`) and the commands
  `benchdog migrate init`, `benchdog migrate compile` and `benchdog migrate check`. The compiler
  checks a plan, parses its expressions with a closed grammar, and writes the Rails migrations,
  the manifest and the cleanup checklist of a same-table plan on PostgreSQL.
- ea213c3: The Migrate compiler writes Django migrations: the expand and the contract migration of a
  same-table plan, with the ledger guard. `benchdog migrate compile` reads the migrations of the
  Django app and takes the next number. Add `benchdog migrate lint`: a data change in the
  migration chain is an error, a schema change with a data change in one migration is an error,
  and a removal or a rename that is not a post-deploy migration is an error. It checks that
  strong_migrations (Rails) or django-migration-linter (Django) is in the app.
- a15c129: The Migrate compiler writes migrations for the migrators `sql`, `prisma`, `drizzle`, `kysely`
  and `alembic`. The contract migration starts with a SQL form of the ledger guard. `benchdog
migrate init` writes the ledger tables as SQL for PostgreSQL, MySQL or SQLite. New options:
  `--store`, `--migrations-dir` and `--head`.

### Patch Changes

- Updated dependencies [6521364]
- Updated dependencies [ed17310]
- Updated dependencies [baa7e4a]
- Updated dependencies [ea213c3]
- Updated dependencies [8237a36]
- Updated dependencies [2170644]
- Updated dependencies [5f30af2]
- Updated dependencies [a15c129]
  - @benchdog-ts/migrate@0.9.0
  - @benchdog-ts/core@0.9.0
  - @benchdog-ts/observe@0.9.0

## 0.8.0

### Minor Changes

- 01af7c6: Add `benchdog deploy railway`: it prints a Railyard spec for ClickHouse and the OTel Collector on
  Railway. Add `benchdog migrate --url`: it applies the Observe schema and the retention over the
  ClickHouse HTTP interface, or prints them with `--sql` for `clickhouse-client` in a private network.
  ClickHouse is private by default (`--public-clickhouse` adds a public domain), and `--repo` sets
  the repository of the Collector. The guide has a new page, "Deploy on Railway".

### Patch Changes

- Updated dependencies [8e73103]
- Updated dependencies [1922838]
- Updated dependencies [4b1d738]
- Updated dependencies [7e11daf]
- Updated dependencies [cebeb9a]
- Updated dependencies [9ceea7c]
- Updated dependencies [fc87774]
  - @benchdog-ts/core@0.8.0
  - @benchdog-ts/observe@0.8.0

## 0.7.0

### Patch Changes

- @benchdog-ts/core@0.7.0
  - @benchdog-ts/observe@0.7.0

## 0.6.0

### Minor Changes

- 2570c22: The Code page lists the files and the lines with telemetry: spans and p95, errors and logs. A
  selected line shows its issue, its newest trace and replay, its code link and the context lines
  of its newest error. `benchdog code <file>[:<line>]` prints the same data in a terminal.
- 6f6f262: Add consent and identity (Observe spec 0.3). The core has `initialConsent` and `consentMode`
  (Google Consent Mode v2), and `createTracker` drops events with no analytics consent. The client
  has `createConsent`: the headless consent service with the cookieless mode, GPC, Consent Mode and
  `identify()`. `@benchdog-ts/ember/consent` has `<BenchdogConsentBanner>` and
  `<BenchdogConsentPreferences>` (Joinery), and the `benchdog-consent` service. React and Vue have
  `useConsent`, and Svelte has `consentState`. The admin API takes `privacy` and serves
  `POST /observe/consent`, `POST /observe/identify`, and the export and delete routes
  `/observe/subjects/{subject}`. The Observe stores keep the consent log and the aliases. The
  dashboard has the Consent page and the Data requests page.
- 1ade7f3: Add errors. The Observe stores group the error records into issues by `benchdog.fingerprint`
  (`issues`, `issueEvents`) and keep the source maps of each release (`SourceMapStore`). The
  Observe config keeps the state of each issue (open, resolved in a release, ignored), and
  `issueState` says when a resolved issue regresses. The admin API serves `GET /observe/issues`,
  `GET /observe/issues/:fingerprint` (the events, with the source maps applied to the stack),
  `PUT /observe/issues/:fingerprint`, `GET /observe/releases` and
  `PUT /observe/releases/:release/sourcemaps`. The CLI has `benchdog sourcemaps upload`. The
  dashboard has the issue list, the issue page (stack, breadcrumbs, trace and logs of each event)
  and the releases page with the source map form.
- 9a55981: Add typed events (Observe spec 0.2). The core has `eventRecord` (OBSERVE.md section 8),
  `createTracker` with `track()`, `otlpHttpSender`, `checkPattern`, and the Observe config store
  (`MemoryObserveConfigStore`). `createAdminApi` takes `observeConfig` and serves
  `GET /observe/config`, `GET /observe/config/audit`, `PUT /observe/rules`,
  `PUT /observe/events-schema` and `GET /observe/events/rejects`. `GET /client` serves the stored
  rules. The Collector config checks events against the events file and sends the rejects to
  `bd_event_rejects`. `ClickHouseObserveConfigStore` keeps the config in ClickHouse. The CLI has
  `benchdog events codegen` (TypeScript, Ruby and Python) and `collector-config --config`. The
  dashboard has an Events page, the events file form and the Privacy form for the redaction rules.
  The admin API validators now load their run-time helpers in the same way in Node and in bundlers.
- c114dcb: Add the Observe ingest base. `@benchdog-ts/observe` is new: the ClickHouse schema (`otel_*` and
  `bd_events`), `ClickHouseObserveStore`, `MemoryObserveStore`, `migrate()` with retention, and the
  OTel Collector config compiler (`collectorConfig`, `collectorYaml`). The core has the
  `ObserveStore` types and exports `DETECTORS`. `createAdminApi` takes `observe` and serves
  `GET /observe/events`, `GET /observe/traces/{traceId}` and `GET /observe/logs`, and
  `GET /capabilities` has `observe`. The CLI has `benchdog collector-config`.
- 4bd67f8: Keep the code metadata of each release: the repository, the commit and the path maps of each
  service. The Observe config has `releases`, and each change is audited as `observe.release`. The
  admin API serves `GET` and `PUT /observe/releases/:release` and `GET /observe/code/releases`,
  and takes `codeHosts` (more code hosts, with their link kind). `benchdog releases set` sets the
  code metadata from CI, and reads the remote and the commit from git. The Releases page lists the
  code links and has a form to set them.

### Patch Changes

- ee78ba6: The homepage and the docs links are now on https://ember-workbench.dev/.
- Updated dependencies [ee78ba6]
- Updated dependencies [08a3493]
- Updated dependencies [a701e36]
- Updated dependencies [722e9a1]
- Updated dependencies [6f6f262]
- Updated dependencies [1ade7f3]
- Updated dependencies [9a55981]
- Updated dependencies [a4200c8]
- Updated dependencies [c114dcb]
- Updated dependencies [4bd67f8]
- Updated dependencies [e0d4f1a]
- Updated dependencies [cb5396b]
- Updated dependencies [4c938cb]
- Updated dependencies [288a2f7]
- Updated dependencies [6a8b743]
- Updated dependencies [3d00e32]
- Updated dependencies [565b1ac]
- Updated dependencies [16144b6]
- Updated dependencies [b33abdd]
- Updated dependencies [93c15c8]
- Updated dependencies [ffea34f]
- Updated dependencies [40f0a51]
- Updated dependencies [4039f6a]
- Updated dependencies [819359d]
  - @benchdog-ts/core@0.6.0
  - @benchdog-ts/observe@0.6.0

## 0.5.0

No changes in this release.

## 0.4.0

No changes in this release.

## 0.3.0

No changes in this release.

## 0.2.0

### Minor Changes

- 7dc0ed3: Code references: `benchdog refs --json` and `--path`, the admin API `references` option and `GET /references`, and a Code references card on the dashboard flag page with links that open each reference in an editor.

## 0.1.0

### Minor Changes

- ef2e4d9: The first release of Benchdog for TypeScript: the core evaluator and audit chain, the admin API and dashboard, the Prisma store, the Redis cache, the Express, Hono, Fastify, Next.js, Remix and NestJS hosts, the Ember addon, the browser client, React, Vue and Svelte, and the OpenFeature providers.
