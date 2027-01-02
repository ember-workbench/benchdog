# @benchdog-ts/core

## 0.10.1

### Patch Changes

- 488bdfa: The long functions of the replay summary, the frustration signals, the event check, the evaluator and the guards are now small named functions. No result changes.

## 0.10.0

### Patch Changes

- ddc0ec4: A flag, a segment, a group, an attribute or an expression function with a name of `Object.prototype` (`constructor`) is not there when nobody made it: the evaluator gave a wrong value and the memory store refused the write. A failed flush of the usage counts keeps the counts for the next flush. The scheduler goes on to the next environment when one fails. A sink that throws at once does not fail the write. An exposure that is not sent does not leave an unhandled rejection.

## 0.9.0

No changes in this release.

## 0.8.0

### Minor Changes

- 8e73103: `GET /observe/events?users=true` adds `users`: the distinct identities of each event name, or
  `null` for a name with no identity. The range must then be 7 days or less. `ObserveStore` gets
  `eventUsers`: a host with its own store must add it. The Events page shows a Users column.
- 1922838: `GET /observe/exposures` gives the exposures (`feature_flag.evaluation` events) of each flag by
  hour, for a range of 7 days or less. `ObserveStore` gets `exposureCounts`: a host with its own
  store must add it. The Flags page shows "Exposures 24 h", and the flag inspector and the flag page
  get a Usage tab with a chart by hour and a marker for each change. With no Observe store, the
  page has no column and no tab.
- 4b1d738: OBSERVE.md 0.7: the RUM SDK adds `user_agent.name` and `user_agent.version` (the browser name and
  major version, from the new `browserAttributes`) to each error record. It sends no raw user agent.
  `ObserveStore` gets `issueBrowsers`: a host with its own store must add it.
  `GET /observe/issues/:fingerprint` gives `browsers` on the issue (the 10 browsers with the most
  records) and `browser` on each event. The issue page shows a Browser column and the browser
  shares. A record from before 0.7 shows —.
- 7e11daf: `IssueGroup` gets `users`: the distinct identities of the error records, or `null` when no record
  has one. `ObserveStore` gets `issueHours`: a host with its own store must add both.
  `GET /observe/issues?hours=24` adds the error records of each issue by hour, and each event of
  `GET /observe/issues/:fingerprint` gets `userId`. The Issues page shows a Users column and an
  "Events · 24 h" sparkline, and the issue page shows the users and the user of each event.
- cebeb9a: `GET /observe/subjects/:subject` writes an `observe.subject.export` entry to the Observe audit log,
  with the optional `reason`. `GET /observe/config/audit` gives the `observe.subject.*` entries to
  the admin role only: a viewer and an editor no longer get the deletion entries. The Data requests
  page lists each export and deletion, and the export form gets a Reason field.
- 9ceea7c: `TraceFacets` gets `hours`: the traces of the search by hour, with the traces that have an error
  span. It is empty for a range of more than 7 days. A host with its own `ObserveStore` must add it.
  The Traces page shows a chart by hour above the duration histogram for the 24 h and 7 d ranges.
- fc87774: Approval history. `Approval` gets an optional `decidedAt`, and a decision sets it.
  `GET /environments/:env/approvals` takes `state` (`pending`, `applied`, `rejected` or `decided`).
  A decided state gives the newest 200 decisions first. Any other value gives 422. The dashboard
  Approvals page gets the Approved and Rejected chips. A host with its own `ApprovalStore` must keep
  `decidedAt`.

## 0.7.0

No changes in this release.

## 0.6.0

### Minor Changes

- 08a3493: Add alerts. The Observe config keeps alert rules (conditions: a new issue, a regressed issue,
  errors, p95 latency, a p75 web vital, a harmful experiment guardrail), channels (Slack, email,
  webhook with a signing key) and the signals that fire. `POST /observe/alerts/check` (cron)
  sends each new signal once to the channels of the rule, and audits it as `benchdog:alerts`.
  The admin API serves `GET /observe/alerts`, `PUT /observe/alerts/rules/:id`,
  `PUT /observe/alerts/channels/:id` and `POST /observe/alerts/test`, and takes `sendEmail` and
  `alertFetch`. Viewers see masked channel targets. The Observe stores have `alertMetric`, and the
  core has `signWebhook`. The dashboard has the alerts page, the rule form with condition rows and
  the channel form with a test send.
- a701e36: Follow `spec/OBSERVE.md` 0.6: section 11, code origin and code links. The core exports
  `codeOrigin`, `inApp`, `frameList`, `contextWindow`, `sourcePath`, `mapPath`, `codeHost`,
  `hostLink`, `httpsRemote` and `releaseCode`, and `OBSERVE_VERSION` is `0.6`.
- 722e9a1: Find telemetry by code. Schema 007 adds the columns `CodeFile`, `CodeLine` and `CodeFunction` to
  spans and log records, with a skip index on the file. An exception record with no `code.*`
  attributes gets the first in-app frame of `benchdog.frames`. The Observe stores have
  `codeFiles`, `codeLines` and `traceFacets`, and the log search takes `spanId`, `codeFile` and
  `codeLine`. The admin API serves `GET /observe/code`. `GET /observe/traces/:id` adds the code
  metadata of each release, `codeHosts` and `truncated` (more than 20,000 spans), and maps the code
  origin of browser spans with the source maps. Each event of `GET /observe/issues/:fingerprint`
  adds `frames`, `releaseCode` and `causes` (the exceptions of other services in the same trace).
  The core has `readFrames` and `recordCode`. Run `pnpm --filter @benchdog-ts/observe load:code`
  for the load test of the Code page.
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
- a4200c8: Add experiments (Observe spec 0.4). `@benchdog-ts/stats` is new: the mSPRT with always-valid
  p-values and intervals, CUPED and the sample ratio check. The core logs exposures with
  `createExposureLogger`, and `createBenchdog` and `createClient` take `onEvaluation`. The Observe
  config keeps experiments. The admin API serves `GET /observe/experiments`,
  `PUT /observe/experiments/:key`, `GET /observe/experiments/:key/results` and
  `POST /observe/experiments/check`, which stops an experiment when a guardrail is harmful. The
  Observe stores have `experimentUnits`. The dashboard has the experiment form, the metric builder
  and the results page.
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
- e0d4f1a: Add session replay. `@benchdog-ts/rum/replay` has `startReplay`, which loads rrweb only with
  replay consent and a sample hit, masks all text and inputs except the unmask list (Observe spec
  section 5), and sends the chunks through the RUM core. The spans and errors of the page carry
  `benchdog.replay.id`. The Collector config sends the chunks to `bd_replays` (schema 005, 30
  days), and the Observe stores have `replays` and `replayChunks`; a GDPR delete removes the
  replays too. The admin API serves `GET /observe/replays` and `GET /observe/replays/:id`. The
  dashboard has the replays page and the player, and links an issue event and a trace to its
  replay. The privacy form refuses an unmask selector outside the subset (`isUnmaskSelector`).
- cb5396b: The RUM core sends a page load span. When the navigation entry of the document has a
  `traceparent` Server-Timing entry, the span gets that trace and the server span is its parent.
  Else the span starts a new trace. The replay records the document request with the trace id and
  the span id of the server span, or with `noTrace` (`the server sent no Server-Timing`). The
  `request` event type of `@benchdog-ts/core` gets the optional `noTrace` field. An interaction
  span gets the code origin of its handler (`code.function.name`, `code.file.path`,
  `code.line.number`, `code.column.number`) when the handler starts the first child span. Set
  `codeOrigin: false` to turn it off. The RUM core exports `serverTrace`.
- 4c938cb: Add `@benchdog-ts/rum`, the browser core of Benchdog Observe (about 7 kB gzip): page views,
  errors with fingerprints and breadcrumbs, web vitals, fetch and XHR spans, interaction spans
  named by Harnessed selectors, `traceparent` for the page origin and an allowlist, and `track()`,
  with consent and redaction. `createExposureLogger` takes `maxKeys` (default 1000).
- 288a2f7: Add the Observe rules of `spec/OBSERVE.md` 0.1 to the core: `validateEvent`, `shouldExpose`,
  `consentDecision`, `redact`, `replayMasked`, `fingerprintText` and `fingerprint`. The client
  payload has an optional `rules` field. `createAdminApi` takes `observeRules` and serves them in
  `GET /client`.
- 6a8b743: Add the data of the traces list (FR-10 of the code links PRD). `TraceQuery` takes `release`
  (the traces with a span of that `service.version`) and `maxDurationNs` (the traces of that
  duration or shorter). `searchTraces` and `traceFacets` of the memory and ClickHouse stores use
  both filters. Each `TraceSummary` adds `serviceCount` and `services`: for each service, the sum
  of the durations of its spans in ms. `GET /observe/traces` takes `release` and `maxDurationMs`,
  and adds `facets`, the facets of the same search with no limit, to its response.
- 3d00e32: Add trace search, log search and AI spans. The Observe stores have `searchTraces` (by span
  name, service, errors and duration) and `aiUsage` (the AI spans for each provider and model:
  calls, errors, tokens, cost and mean latency). The admin API serves `GET /observe/traces` and
  `GET /observe/ai`. `@benchdog-ts/otel` has `traceModelCall`, which makes a client span with the
  OTel GenAI conventions and the cost; the messages are opt-in, and the exporter redacts them.
  The dashboard has the traces page (search and AI models), the trace page (a waterfall with the
  model, tokens and cost of each AI span, and the logs of the trace) and the logs page, with a
  link from each log to its trace.
- 565b1ac: Add the capture rules of session replay (OBSERVE.md 0.5, sections 5.3, 8.2 and 8.3). The
  Observe rules get `capture`: the console levels, the network allow list, the header list and
  `bodies`. The core has the pure capture functions (`captureRules`, `networkAllowed`,
  `captureHeaders`, `cutText`, `replaySampled`, `replayChunkSummary`, `frustrationSignals` and
  `captureErrors`) and the Benchdog replay event types. `PUT /observe/rules` refuses a denied
  header, a URL pattern outside the subset and an unknown console level.
- b33abdd: The Replays page lists sessions (Replay Inspector, WI-8): one row for each session with Play,
  Person, Entry URL, Start, Duration, Pages, Signals and Device, and a session of more than one
  page load opens to show each page load (a Lattice tree grid). The filters are a text search, the
  signal chips (All, With errors, Failed requests, Rage clicks, Dead clicks), the time range (24
  hours, 7 days, 30 days) and a minimum duration, in the URL; the API filters with the summary
  columns. `ReplayList` and `GET /observe/replays` give `sessions`, the sessions of the range.
  `<DataGrid>` takes `@subRows` for a tree.
- ffea34f: Add the replay summary, metadata and errors. Schema 006 adds the summary columns of
  `bd_replays` (session, page load, entry URL, user agent, release and the counts of section 8.2),
  as `MATERIALIZED` columns, so an older chunk has 0 and empty values. `ObserveStore.replays` now
  takes a `ReplayQuery` (`q`, `signals`, `minDurationMs`) and gives `{ replays, total }`, and the
  stores have `replayMeta` and `replayErrors`. `GET /observe/replays` takes `days`, `q`, `signal`
  and `minDurationMs`, and gives `total` and `matched`. `GET /observe/replays/:id` gives `meta`,
  `missing` and `truncated` (20 MB). `GET /observe/replays/:id/errors` gives the errors of a replay
  with the source-mapped frames and 5 lines of code from `sourcesContent`. The core has
  `userAgentInfo` and `deviceName`.
- 40f0a51: The replay and the trace viewer link to each other at the span (Replay Inspector, WI-11). Each
  inspector row with a trace id (a request in Network and Activity, a click or submit in Activity,
  an error in Errors) has "Open trace", which opens the trace page with `?span=`; the trace page
  selects, scrolls to and outlines that span. "Open trace" is off, with the reason in its tooltip,
  when the backend did not keep the trace. On the trace page, "Watch the replay" opens the replay
  5 s before the selected span (else the root span) with its row selected, and each browser span
  of a replay has "Watch at this span". The stores have `replayTraces`, and the API serves
  `GET /observe/replays/:id/traces`, the kept traces of a replay.
- 4039f6a: Add the audit actions `rollout.step`, `rollout.halted` and `rollout.completed`. Add `exposure()`,
  the share of the actors that get a flag, and `writeRolloutStep()`.
- 819359d: Add guarded rollouts. `MemoryMetricStore` and `KyselyMetricStore` keep metric samples and guards.
  The admin API adds `POST /metrics`, the guard routes and `POST /cron/rollouts`. A guard halts a
  rollout or rolls it back one step. The cron route writes `rollout.completed` after 24 hours at
  100% with no halt. The dashboard adds the Health page.

### Patch Changes

- ee78ba6: The homepage and the docs links are now on https://ember-workbench.dev/.
- 16144b6: The replay page has the inspector (Replay Inspector, WI-6): the tabs Activity, Console, Network,
  Errors and Info, with counts, at the side of the player (under it below 64rem). Each list is a
  Lattice grid with virtual rows: a row click or Enter seeks the player, the row at the playhead
  is marked, the rows after it are grey, and "Follow playback" scrolls the list until the user
  scrolls it. Console has level filters and a JSON tree to depth 4. Network has type chips, a
  filter with `status:`, `method:` and `domain:`, and the detail tabs Headers, Payload, Response,
  Timing and Trace (the backend spans, logs and flag checks of the request). Errors shows the
  stack with the source maps of the release and 5 lines of code. Info shows the person, the
  session, the browser and OS, the release and the flags with their experiments. `<DataGrid>`
  takes `onRowActivate`, `rowTone`, `followIndex` and `onUserScroll`. The replay meta event has
  `platformVersion` from the client hints, because the user agent freezes the macOS version.
- 93c15c8: The replay entry records the data of the Replay Inspector into the replay chunks, as Benchdog
  events (OBSERVE.md section 8.2): the console (with `@rrweb/rrweb-plugin-console-record` 2.3.1,
  a new optional peer dependency), a summary of each fetch and XHR request with its trace ids,
  the other resources from Resource Timing, the navigations, the Switchyard state changes, the
  flag checks, the errors, the rage, dead and error clicks (`SignalDetector`), the visibility of
  the tab, and a stop event when the user takes back replay consent. `startReplay` takes
  `capture` (the capture rules: headers and bodies only for an allowed URL, never a denied
  header), `sampleBy` (`session`, the new default, or `page`) and `signals`. Each chunk has the
  summary attributes, the page load number and, on the first chunk, the URL and the user agent.
  The RUM core has `listen`, `session`, `pageUrl`, `isCollector`, `replayStop` and the chunk
  attributes. The sample is now for each session: a team that wants the old way sets
  `sampleBy: 'page'`.

## 0.5.0

No changes in this release.

## 0.4.0

No changes in this release.

## 0.3.0

No changes in this release.

## 0.2.0

No changes in this release.

## 0.1.0

### Minor Changes

- ef2e4d9: The first release of Benchdog for TypeScript: the core evaluator and audit chain, the admin API and dashboard, the Prisma store, the Redis cache, the Express, Hono, Fastify, Next.js, Remix and NestJS hosts, the Ember addon, the browser client, React, Vue and Svelte, and the OpenFeature providers.
