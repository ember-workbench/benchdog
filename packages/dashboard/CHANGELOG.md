# @benchdog-ts/dashboard

## 0.10.1

### Patch Changes

- 488bdfa: The tenant field of a grant and the minimum duration of the replays have one label each, not two.

## 0.10.0

### Minor Changes

- 066a439: The list of flags has one Serving column in place of State and Rollout: a peg that is as high as the share, and plain words ("25% of actors", "2 actors, staff, 1 expression", "Nobody, killed"). A flag that a rule targets does not look dead. The filters All and Targeted are new, so the counts add up. The owner is under the key. The tags and the last use are in the inspector, which shows the peg in its bench. A flag that serves its new variation to all other actors counts as "On".
- b5757a2: The page of a flag has one control for who gets the flag: Off, Targeted or Everyone. It replaces the switch in the header, "On for everyone" and the Kill switch button. Off is the kill switch: it asks for a reason, writes the reason in the audit log and does not wait for the save. In a protected environment, "Send for approval" asks a second person in place of the kill switch. The control says who gets the flag in plain words, and the page has two lines of tabs on a phone.
- be8a660: The dashboard fits a phone. Each list shows two lines for each row in place of the desktop columns. The page has one bar with the menu button, the title and the actions. The time range of Traces, Replays and Code has a row of its own, and nothing hides under the search. Each control in a list is 44 px high or more. A tap on a row opens its inspector as a sheet: before, the sheet stayed closed on a phone. The keyboard hints do not show when the pointer is a finger. The charts by hour are grey, and only the errors in them are red.
- 5bb12dc: Each page has one toolbar of 52 px with a title of 16 px. Health, Migrations, the page of a migration and the page of a trace have it too. Each label is 12 px in sentence case: the heads of the tables, the groups of the sidebar and the heads in a panel. The sidebar shows its counts as plain numbers, and a closed group shows the number of its pages. The keys of a page are a sentence: "J and K move, Enter opens, Esc closes".

### Patch Changes

- 7fedcd8: The dashboard runs on Ember 7.4, Joinery 2.6, Lattice 1.7 and Formwright 4.4. Its pages look the same.
- 36bb745: On the flag page, a reason, a notice or a check result does not go to another flag or another environment. A new variation key that starts with the key of the off value does not take the off value. The keys of rules and variations are saved with no space around them.
- dd299b7: The Approvals page shows the diff of a new flag or segment with the name `constructor`. It gave an error before.
- e2fddd3: On the Users page of Access, a decision, an error of Explain and a late error of a load show only for their own user. An older answer of Explain does not replace a newer one. On the Experiments page, a typed reason does not go to another experiment.
- 294e3eb: A copied link of a replay opens the replay. Before, the link had `##` in it and opened the Flags page. On a phone, a tap on the brand closes the menu.
- d649c06: After "Next" on a replay, the rows open the traces of the new replay. The Trace tab of a request shows only the trace of that request, and says when the trace did not load. A click loads it again. "Pick an element" ends when another tab opens. A click on a frame of a stack does not close the code of the backend cause. The flame graph always has one bar in the tab order. The form of a migration does not go to another migration.
- 9a790cf: An open issue has a red dot, a regressed issue an amber dot, and a resolved or an ignored issue a grey ring. Green stays with "on". The message of a log and the name of a trace have the colour of the text, and only the levels ERROR and WARN have a colour. A duration of 1,000 ms or more shows in seconds on each page. The effect of an experiment has its unit: "per actor", or "points" for a conversion metric. 8 px are between the dot of a service and its name.

## 0.9.0

### Minor Changes

- abd5ed6: Add the Migrations pages. The list shows each data migration with its phase, its status, the
  percent of the reads on the new side and the backfill. The detail page shows the gates of the
  next phase, the jobs, the checks, the facts and the audit trail. A person can advance, ramp the
  reads, pause, go back, ask for an approval and approve the request of a different person.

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
- 0d6fc57: The dashboard becomes a console workspace. A list page shows the selected row in an inspector
  beside the list, and the URL keeps the selection (`?sel=`). Esc closes the inspector, J and K
  move, and Enter opens the full page. Cmd+K or Ctrl+K opens a command menu of the pages, the flags
  and the issues. F6 moves the focus between the panes. The Issues page is the first page.

## 0.7.0

### Minor Changes

- b473018: Each column of a dashboard grid resizes. Drag the edge of its header, or focus the edge and press
  the left or right arrow key. A double click on the edge fits the column to its content.

## 0.6.0

### Minor Changes

- a08a1b8: The admin API checks its routes with the dashboard permissions (ADR 0105), and with Authz when
  the host gives `authz`. The `roleFor` shim stays. The dashboard gets the Access pages: Users,
  Roles, Grants and Explain.
- 08a3493: Add alerts. The Observe config keeps alert rules (conditions: a new issue, a regressed issue,
  errors, p95 latency, a p75 web vital, a harmful experiment guardrail), channels (Slack, email,
  webhook with a signing key) and the signals that fire. `POST /observe/alerts/check` (cron)
  sends each new signal once to the channels of the rule, and audits it as `benchdog:alerts`.
  The admin API serves `GET /observe/alerts`, `PUT /observe/alerts/rules/:id`,
  `PUT /observe/alerts/channels/:id` and `POST /observe/alerts/test`, and takes `sendEmail` and
  `alertFetch`. Viewers see masked channel targets. The Observe stores have `alertMetric`, and the
  core has `signWebhook`. The dashboard has the alerts page, the rule form with condition rows and
  the channel form with a test send.
- 46ec4f2: Code links: each frame, span origin and log origin links to its line at the commit of its
  release, and to the editor of the viewer. The issue page and the span panel show the stack view
  ("In app", "All frames", "Raw") and the backend causes of the same trace. Each cause of an issue
  event has its own release and release code, and the issue response has the code hosts.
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
- a4200c8: Add experiments (Observe spec 0.4). `@benchdog-ts/stats` is new: the mSPRT with always-valid
  p-values and intervals, CUPED and the sample ratio check. The core logs exposures with
  `createExposureLogger`, and `createBenchdog` and `createClient` take `onEvaluation`. The Observe
  config keeps experiments. The admin API serves `GET /observe/experiments`,
  `PUT /observe/experiments/:key`, `GET /observe/experiments/:key/results` and
  `POST /observe/experiments/check`, which stops an experiment when a guardrail is harmful. The
  Observe stores have `experimentUnits`. The dashboard has the experiment form, the metric builder
  and the results page.
- 61e0995: The trace page opens a flame graph: one row for each depth, each span a bar in its service colour,
  with a minimap, zoom (double click, drag, Ctrl and the wheel, + and -), keys, "Find a span",
  "Errors only" and "Critical path". Bars under 1 pixel merge into one bar.
- de7a822: The dashboard uses the Joinery `AppShell` (`@ember-joinery/ember` 1.1.0), fullscreen: the
  sidebar has the navigation, the environment and the user, and only the main area scrolls. A
  protected or production environment shows its banner in the shell header.
- fb4fd49: Each data table of the Observe pages is a Lattice grid (`@ember-lattice/ember` 1.0) on the
  Joinery tokens: logs, traces, a trace, replays, releases, alerts, experiments, issues, an issue
  event, experiment results, the event summary and the AI models. A click on a column header sorts
  the column. A long list scrolls in the grid, and the grid puts only the rows in view in the DOM.
- b2235ec: The logs page has a Code column with the code link of each record, and a click on a record
  opens its detail: written by, the span, the trace, the replay and the attributes. The search
  takes `trace:<id>`, `span:<id>` and `code:<file>[:<line>]`.
- 4bd67f8: Keep the code metadata of each release: the repository, the commit and the path maps of each
  service. The Observe config has `releases`, and each change is audited as `observe.release`. The
  admin API serves `GET` and `PUT /observe/releases/:release` and `GET /observe/code/releases`,
  and takes `codeHosts` (more code hosts, with their link kind). `benchdog releases set` sets the
  code metadata from CI, and reads the remote and the commit from git. The Releases page lists the
  code links and has a form to set them.
- 2607942: The replay shows the mouse of the user: the player loads the cursor, click ripple and trail
  styles of `@rrweb/replay`, and "Mouse trail" (beside "Skip inactivity", off at first, kept in the
  browser) draws the path of the mouse. The demo replay moves the mouse at 20 Hz before each click
  and input. Opening the trace panel does not turn "Follow playback" off.
- 1fd45d6: The replay page is one split view: the player, a resizable handle and the inspector, with the
  same height, in a Joinery `ResizablePanelGroup`. The page fills the main area, and the inspector
  grids scroll in their panel. The handle moves with the keyboard, the browser keeps the sizes,
  and the panels stack on a phone. The stage fits the width and the height of its panel.
- 34464e1: The trace beside the replay follows the selection: the trace of the selected row, else the
  newest kept trace before the playhead, as a flame graph (or a waterfall) with a compact span
  panel. The Network tab says why a document has no trace. The demo has code origins, the code
  links of each release, and a failed order trace of 16 spans in 5 services and the Stripe API.
- e0d4f1a: Add session replay. `@benchdog-ts/rum/replay` has `startReplay`, which loads rrweb only with
  replay consent and a sample hit, masks all text and inputs except the unmask list (Observe spec
  section 5), and sends the chunks through the RUM core. The spans and errors of the page carry
  `benchdog.replay.id`. The Collector config sends the chunks to `bd_replays` (schema 005, 30
  days), and the Observe stores have `replays` and `replayChunks`; a GDPR delete removes the
  replays too. The admin API serves `GET /observe/replays` and `GET /observe/replays/:id`. The
  dashboard has the replays page and the player, and links an issue event and a trace to its
  replay. The privacy form refuses an unmask selector outside the subset (`isUnmaskSelector`).
- c29d844: The sidebar of the dashboard is the Joinery `Sidebar`, with four groups by job: RELEASE (Flags,
  Segments, Audience, Approvals), PRODUCT (Events, Experiments), OBSERVE (Issues, Replays, Traces,
  Logs, Alerts) and TRUST (Privacy, Consent, Data requests, Audit log). The trigger and ⌘B (Ctrl+B)
  collapse it to an icon rail with tooltips. A group label opens and closes its group. The browser
  keeps the rail and the open groups, and the group of the current page is always open. On a phone
  the sidebar is a sheet. Approvals shows the count of pending approvals, and Issues the count of
  new issues, for the current environment.
- 59e1240: The trace beside the replay. "Open trace" on an inspector row opens the trace in a third
  resizable panel, at the span of the row, and the replay stays. The span at the playhead has a
  highlight, and a click on a span seeks the replay to its start. "Open full page" opens the trace
  page at the span. "Show trace" in the inspector shows or hides the panel: it is off at first, and
  the browser keeps the choice. A narrow trace waterfall puts each bar under its name.
- 144ea79: The trace page uses the full width, with a header (the request of the trace, its status, time,
  counts, release and commit), a legend of the exec time of each service, and a span panel with
  the tabs Overview, Attributes, Errors and Logs. Each service keeps one colour on all pages.
- 6a8b743: The traces list has one search field (`service:`, `status:error`, `duration:`, `release:`,
  `name:` and text), range buttons, facets with counts, a duration histogram with p50, p95 and p99
  (a drag sets the duration filter), and a grid with the service count and the time by service.
- 3d00e32: Add trace search, log search and AI spans. The Observe stores have `searchTraces` (by span
  name, service, errors and duration) and `aiUsage` (the AI spans for each provider and model:
  calls, errors, tokens, cost and mean latency). The admin API serves `GET /observe/traces` and
  `GET /observe/ai`. `@benchdog-ts/otel` has `traceModelCall`, which makes a client span with the
  OTel GenAI conventions and the cost; the messages are opt-in, and the exporter redacts them.
  The dashboard has the traces page (search and AI models), the trace page (a waterfall with the
  model, tokens and cost of each AI span, and the logs of the trace) and the logs page, with a
  link from each log to its trace.
- 0854476: The trace waterfall has service colours, an error mark, collapse controls, a time axis, the
  critical path and virtual rows above 200 rows. The trace page has a span list: one row for each
  service and span name, with the exec time.
- 3cf7121: The Privacy page edits the capture rules of session replay (Replay Inspector, WI-9): the console
  levels as check boxes, the network allow list and the header list as rows, and "Record bodies".
  The form checks them as the server does: "Authorization is never recorded", and a URL pattern
  outside the subset of OBSERVE.md section 5.3. The save needs a reason and writes an audit entry.
  The form also keeps the consent settings of the rules.
- 192a178: The replay inspector has the Elements tab (Replay Inspector, WI-7): the DOM tree of the replayed
  page at the playhead, read again when the player pauses. "Pick an element" selects an element
  with a click in the stage, and a hover on a node outlines its element. The selected element shows
  its Harnessed selector, if its text is shown or masked and why (the unmask list,
  `data-benchdog-unmask`, a password or card field, or the default), its size and position, and its
  clicks in the replay.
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
- b33abdd: The Replays page lists sessions (Replay Inspector, WI-8): one row for each session with Play,
  Person, Entry URL, Start, Duration, Pages, Signals and Device, and a session of more than one
  page load opens to show each page load (a Lattice tree grid). The filters are a text search, the
  signal chips (All, With errors, Failed requests, Rage clicks, Dead clicks), the time range (24
  hours, 7 days, 30 days) and a minimum duration, in the URL; the API filters with the summary
  columns. `ReplayList` and `GET /observe/replays` give `sessions`, the sessions of the range.
  `<DataGrid>` takes `@subRows` for a tree.
- cff4c8f: The replay page has a new player (Replay Inspector, WI-5): a stage that fits the card at the
  aspect of the recorded viewport, with the URL bar; a timeline with markers for navigations,
  clicks, failed requests, errors and frustration signals, and shades for no activity, a hidden
  tab and missing data; the controls (back and forward 5 s, play, next signal, the time, speeds
  from 0.5× to 8×, skip inactivity, the keys and full screen); the keys of the player; and the
  facts of the replay with the page loads of its session. The page takes `t`, `tab`, `row` and
  `at` in its URL, and "Watch the replay" opens it 5 s before the error or the trace.
  `GET /observe/replays/:id` also gives `gaps`, the time spans with no data.
- 40f0a51: The replay and the trace viewer link to each other at the span (Replay Inspector, WI-11). Each
  inspector row with a trace id (a request in Network and Activity, a click or submit in Activity,
  an error in Errors) has "Open trace", which opens the trace page with `?span=`; the trace page
  selects, scrolls to and outlines that span. "Open trace" is off, with the reason in its tooltip,
  when the backend did not keep the trace. On the trace page, "Watch the replay" opens the replay
  5 s before the selected span (else the root span) with its row selected, and each browser span
  of a replay has "Watch at this span". The stores have `replayTraces`, and the API serves
  `GET /observe/replays/:id/traces`, the kept traces of a replay.
- 819359d: Add guarded rollouts. `MemoryMetricStore` and `KyselyMetricStore` keep metric samples and guards.
  The admin API adds `POST /metrics`, the guard routes and `POST /cron/rollouts`. A guard halts a
  rollout or rolls it back one step. The cron route writes `rollout.completed` after 24 hours at
  100% with no halt. The dashboard adds the Health page.

### Patch Changes

- ee78ba6: The homepage and the docs links are now on https://ember-workbench.dev/.
- bb26bb8: Use Lattice 1.1.0 (`@ember-lattice/core`, `ember`, `test-support` and `theme`).
- 4719203: Each dashboard grid uses the template form of Lattice 1.1: `<DataGrid … as |g|>` with
  `<g.Column>` declarations and cell blocks, in place of column objects. The tone of a replay row
  (at the playhead, after it, selected, failed) is now on the row element (`data-tone`).
- c6e3203: "Open trace" that is on has the accent color (`--bd-link`) and an underline in the light and the
  dark theme; one that is off has the muted color, a crossed circle and its tooltip. Each replay of
  the demo has kept traces, and each of its links selects its span; the hero replay keeps one off
  link. "Follow playback" turns off only for a scroll that follows user input in the grid.
- 9bb11a7: The demo has a full replay session for the Replay Inspector (WI-10): three page loads, console
  lines, a rage click, a failed request with its trace, and a card error with its issue and source
  code. The inspector panels fit the demo at 1440 px.
- 0dec570: Move from the deprecated `rrweb` package to `@rrweb/record` 2.3.1 (the peer dependency of
  `@benchdog-ts/rum/replay`) and `@rrweb/replay` 2.3.1 (the dashboard player). Install
  `@rrweb/record` in place of `rrweb`. The masks and the events do not change.

## 0.5.0

No changes in this release.

## 0.4.0

### Minor Changes

- 8788bdf: A segment can be an actor list. The Segments page has a toggle for the kind of a segment: conditions, or a list of actors that you edit as chips, with the actor lookup of the host. The dashboard stores an actor list as an expression on `flipper_id`, so each core evaluates it with no change. The Audience page has a card for the actor lists, with the count of actors and the flags that use each one, and a button for a new list. The acceptance tests run an axe audit on each page.

## 0.3.0

### Minor Changes

- e7a2ab9: The flag page has a new form, and the dashboard has an Audience page. Actors are chips that show the type, the id and the name, with a search through the actor lookup of the host. Groups are check boxes from the list that the app registers. The rollout has sliders, and one save bar shows the count of changes. A side column says who gets the flag now, and checks one actor. The expression builder shows each condition as one row with the same columns, one "Add" menu, the expression in plain words, and a Builder and JSON toggle. Rules are compact rows that open for an edit. The Audience page lists the groups and the actor types. A backend with no audience API gets actor ids and group names as text.

## 0.2.0

### Minor Changes

- 7dc0ed3: Code references: `benchdog refs --json` and `--path`, the admin API `references` option and `GET /references`, and a Code references card on the dashboard flag page with links that open each reference in an editor.
- 7dc0ed3: A rule editor for the expression gate, the targeting rules and the segments, with nested Match all / Match any groups and a JSON fallback. A new Segments page lists, creates, edits and deletes segments. The demo no longer resets its store after each save.

## 0.1.0

### Minor Changes

- ef2e4d9: The first release of Benchdog for TypeScript: the core evaluator and audit chain, the admin API and dashboard, the Prisma store, the Redis cache, the Express, Hono, Fastify, Next.js, Remix and NestJS hosts, the Ember addon, the browser client, React, Vue and Svelte, and the OpenFeature providers.
