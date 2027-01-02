# @benchdog-ts/rum

## 0.10.1

### Patch Changes

- Updated dependencies [488bdfa]
  - @benchdog-ts/core@0.10.1
  - @benchdog-ts/client@0.10.1

## 0.10.0

### Patch Changes

- 0b0fff9: The RUM core sends a body of 64 KiB or more, for example the first chunk of a replay of a large page. It does not report errors with no end on an `http:` page, where `crypto.subtle` does not exist. `fetch` rejects for a bad URL or header, and does not throw. A relative URL has the path that the browser requests in a page. An XHR that sends two times ends each span one time. The replay sends the events that wait for the redaction after `stop()`, and waits 5 s or less for a response body.
- Updated dependencies [ddc0ec4]
  - @benchdog-ts/core@0.10.0
  - @benchdog-ts/client@0.10.0

## 0.9.0

### Patch Changes

- @benchdog-ts/client@0.9.0
  - @benchdog-ts/core@0.9.0

## 0.8.0

### Minor Changes

- 4b1d738: OBSERVE.md 0.7: the RUM SDK adds `user_agent.name` and `user_agent.version` (the browser name and
  major version, from the new `browserAttributes`) to each error record. It sends no raw user agent.
  `ObserveStore` gets `issueBrowsers`: a host with its own store must add it.
  `GET /observe/issues/:fingerprint` gives `browsers` on the issue (the 10 browsers with the most
  records) and `browser` on each event. The issue page shows a Browser column and the browser
  shares. A record from before 0.7 shows —.

### Patch Changes

- Updated dependencies [8e73103]
- Updated dependencies [1922838]
- Updated dependencies [4b1d738]
- Updated dependencies [7e11daf]
- Updated dependencies [cebeb9a]
- Updated dependencies [9ceea7c]
- Updated dependencies [fc87774]
  - @benchdog-ts/core@0.8.0
  - @benchdog-ts/client@0.8.0

## 0.7.0

### Patch Changes

- @benchdog-ts/client@0.7.0
  - @benchdog-ts/core@0.7.0

## 0.6.0

### Minor Changes

- 078246a: Add front-end tracing. RUM has `route()`, `flagChecked()` and `watchMachine()` (Switchyard state
  changes as breadcrumbs). Ember has `instrumentRum(owner, rum)`, with route spans and flag checks
  on the active span, and the `benchdog` service has `onEvaluation()`. React has `useRumRoute`,
  Vue has `instrumentRouter`, and Svelte has `routeSpans`.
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
- 0dec570: Move from the deprecated `rrweb` package to `@rrweb/record` 2.3.1 (the peer dependency of
  `@benchdog-ts/rum/replay`) and `@rrweb/replay` 2.3.1 (the dashboard player). Install
  `@rrweb/record` in place of `rrweb`. The masks and the events do not change.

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
  - @benchdog-ts/client@0.6.0
  - @benchdog-ts/core@0.6.0
