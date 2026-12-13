---
'@benchdog-ts/migrate': minor
'@benchdog-ts/migrate-mcp': minor
---

New package `@benchdog-ts/migrate-mcp`: a stdio MCP server (`benchdog-migrate-mcp`) for the
coding agent. Its tools are `inspect_schema`, `statistics`, `lint`, `explain`, `propose_plan`,
`compile` and `shadow_apply`. It reads the database of the app as read-only, it gives no value
of a row, and it writes only to the shadow database. No tool changes a phase.

`@benchdog-ts/migrate/compiler` has the explainer: `explainStatement` and `explainMigration`
give a typed record for each statement, with the locks, the table rewrite, the way back, the
risk for the data, the N-1 compatibility and the findings. Each field names its source: a rule
of the explainer, a lint rule or a trace.
