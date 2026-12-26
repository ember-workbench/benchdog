# Traces and Logs

## Search the traces

The Traces page has one search field. Type the fields and text:

| Field            | Example                                                | Finds                                                  |
| ---------------- | ------------------------------------------------------ | ------------------------------------------------------ |
| `service:`       | `service:shop-api`                                     | the traces with a span of the service                  |
| `status:error`   | `status:error`                                         | the traces with an error span                          |
| `duration:`      | `duration:>500ms`, `duration:<2s`, `duration:1s..2.5s` | a span of 500 ms or more; a trace of 2 s or less; both |
| `release:`       | `release:1.2`                                          | the traces with a span of the release                  |
| `name:` and text | `checkout`                                             | the traces with a span name that has the text          |

The range buttons select 1 h, 24 h or 7 d. "Facets" opens the counts of the traces of each service,
status and release for the same search. Check a facet to add it to the search. For 24 h and
7 d, a chart shows the traces of each hour, with the errors in red. The histogram shows the durations of the traces with
p50, p95 and p99. Drag on it to set `duration:<from>..<to>`.

The grid shows the start, the root service, the root span, the duration, the span and service
counts, and a bar of the time of each service. `GET /observe/traces` gives the same traces and the
facets.

![The Traces page: the search field, the chart by hour, the histogram and the grid](images/traces-list.png)

## The trace page

The header shows the name of the request, its status and error count, the total time, the span and
service counts, the release, the trace id and "Watch the replay". The legend shows the exec time
of each service. Each service has the same colour on each page.

The trace page has three views. The View switch in the top bar selects one. The browser keeps the
view of your last visit, and the `view` param of the URL (`waterfall`, `flame` or `list`) opens a
view.

- **Waterfall** (the default): each child under its parent, with a time axis. Collapse a span, or
  use "Collapse all" and "Expand all". Above 200 spans, only the rows in view are in the page.
- **Flame graph**: one row for each depth, and each span at its time. A double click on a span
  zooms to it; a drag on the axis, Ctrl and the wheel, `+` and `-` zoom too. Escape resets. The
  zoom is in the URL (`from` and `to`).
- **Span list**: one row for each service and span name, with the count, the mean and the exec
  time.

![The flame graph of the failed order trace: 16 spans in 6 services, with PaymentService.charge selected](images/trace-flame.png)

"Find a span" takes text, `service:`, `status:error` and `duration:>100ms`. The other spans dim.
"Errors only" keeps the error spans and their parents. "Critical path" outlines the longest
path. In the flame graph, the arrow keys move to the parent, the children and the siblings, and
Enter selects.

The span panel shows the selected span: its service, kind, duration, self time and status, its
code origin with a link to the line of code, its exception with the stack, its logs and its
attributes. See [Code links](code-links.md).

![The waterfall of the same trace](images/trace-waterfall.png)

## Search the logs

The Logs page finds the log records by text in any letter case. It also reads the fields
`trace:<id>`, `span:<id>` and `code:<file>[:<line>]`. A log with a trace id links to its trace.
Put a word of 4 or more characters in the text. Use only the letters A to Z and the digits 0 to
9 in the word. The index of the log body then finds the records fast. A text with no such word
reads all the records of the range.
Add the trace ids to your logs with `traceFields` (Node), `log_tag` (Ruby) or `TraceFilter`
(Python).

The Code column links each record to the line of code that wrote it. A click on a record opens its
detail: the body, the level, the service, the release, "Written by" with the code origin, the span
and the trace, and the attributes.

![The Logs page with the detail of "Card declined for order 10481"](images/log-detail.png)

## AI spans

A model call is a span with the OTel GenAI conventions. `traceModelCall` from
`@benchdog-ts/otel` makes one. Marquetry calls it, and any model client can.

```ts
import { traceModelCall } from '@benchdog-ts/otel'

const answer = await traceModelCall(
  { provider: 'anthropic', model: 'claude-sonnet-5-5', input: messages },
  () => client.messages.create({ model: 'claude-sonnet-5-5', messages, max_tokens: 1024 }),
  r => ({
    responseModel: r.model,
    inputTokens: r.usage.input_tokens,
    outputTokens: r.usage.output_tokens,
    output: r.content,
  }),
  { prices: { 'claude-sonnet-5-5': { input: 3, output: 15 } } },
)
```

- The span has the provider, the model, the tokens, the finish reasons and
  `benchdog.gen_ai.cost_usd` (from your prices, in USD for 1M tokens).
- The messages go in the span only with `captureContent: true`. The exporter then redacts them
  with the Observe rules.
- The Traces page sums the AI spans for each model: calls, errors, tokens, cost and latency. The
  waterfall shows the model, the tokens and the cost of each AI span.
