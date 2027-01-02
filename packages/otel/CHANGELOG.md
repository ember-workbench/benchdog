# @benchdog-ts/otel

## 0.10.1

### Patch Changes

- Updated dependencies [488bdfa]
  - @benchdog-ts/core@0.10.1

## 0.10.0

### Patch Changes

- 2093b26: Telemetry does not stop the app or lose data in these cases: a stack with a `file:` URL that is no local path, an exporter that throws, a Collector that does not answer at the flush or the shutdown, model messages with no JSON, and a Hono response from `fetch()`, also when it has its own `Server-Timing` header. The frames of an issue start after the message of the error, so text in the message is not read as a frame, and its file is not read for the context lines. When the message is not in the stack, because it changed after the first read of the stack, the issue gets its frames, but no context lines.
- Updated dependencies [ddc0ec4]
  - @benchdog-ts/core@0.10.0

## 0.9.0

### Patch Changes

- @benchdog-ts/core@0.9.0

## 0.8.0

### Patch Changes

- Updated dependencies [8e73103]
- Updated dependencies [1922838]
- Updated dependencies [4b1d738]
- Updated dependencies [7e11daf]
- Updated dependencies [cebeb9a]
- Updated dependencies [9ceea7c]
- Updated dependencies [fc87774]
  - @benchdog-ts/core@0.8.0

## 0.7.0

### Patch Changes

- @benchdog-ts/core@0.7.0

## 0.6.0

### Minor Changes

- 2072716: Add `@benchdog-ts/otel`, a thin Benchdog layer on the OpenTelemetry JS SDK for Node. It has
  OTLP/HTTP export with redaction, flag checks on spans (`flagChecked`), trace ids for log lines
  (`traceFields`), CORS headers, the incoming trace context, and job context (`enqueueJob`,
  `runJob`).
- 2ee0675: Add the code origin, the log caller, backend issues and `Server-Timing` (OBSERVE.md 0.6,
  section 11).

  - Entry spans, job spans and the spans of the new `traced(name, fn)` get `code.function.name`,
    `code.file.path`, `code.line.number` and `code.column.number`. The paths are relative to
    `projectRoot`. `tracedRoute(handler)` gives the route of an Express, Fastify or Hono handler to
    the server span. Set `codeOrigin: false` to turn this off.
  - `benchdogPinoMixin()` gives pino the trace ids and, at warn and above, the code origin of the
    caller. Set `logCodeOrigin: 'all'` for all levels, or `false` for none.
  - A span exception writes an error record with `benchdog.fingerprint` and `benchdog.frames`. The
    admin API groups these records into issues. The frames have 5 redacted context lines from the
    file on disk. Set `contextLines: false` to send no source text.
  - The resource has `vcs.repository.url.full` and `vcs.ref.head.revision`, from the options
    `repositoryUrl` and `commit` or from the environment.
  - `serverTiming()` (Express, Connect, Fastify) and `honoServerTiming()` add
    `Server-Timing: traceparent` to HTML responses.

  The code origin and the context lines are on by default. To go back, set `codeOrigin: false` and
  `contextLines: false`.

- 3d00e32: Add trace search, log search and AI spans. The Observe stores have `searchTraces` (by span
  name, service, errors and duration) and `aiUsage` (the AI spans for each provider and model:
  calls, errors, tokens, cost and mean latency). The admin API serves `GET /observe/traces` and
  `GET /observe/ai`. `@benchdog-ts/otel` has `traceModelCall`, which makes a client span with the
  OTel GenAI conventions and the cost; the messages are opt-in, and the exporter redacts them.
  The dashboard has the traces page (search and AI models), the trace page (a waterfall with the
  model, tokens and cost of each AI span, and the logs of the trace) and the logs page, with a
  link from each log to its trace.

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
