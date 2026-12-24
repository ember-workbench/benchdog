---
'@benchdog-ts/otel': patch
---

Telemetry does not stop the app or lose data in these cases: a stack with a `file:` URL that is no local path, an exporter that throws, a Collector that does not answer at the flush or the shutdown, model messages with no JSON, and a Hono response from `fetch()`. The frames of an issue do not come from the message of the error, so a message cannot name a file for the context lines.
