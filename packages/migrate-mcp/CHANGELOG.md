# @benchdog-ts/migrate-mcp

## 0.10.1

### Patch Changes

- Updated dependencies [bb3bb4d]
  - @benchdog-ts/migrate@0.10.1
  - @benchdog-ts/cli@0.10.1

## 0.10.0

### Patch Changes

- Updated dependencies [7b6a1cf]
- Updated dependencies [62924a3]
- Updated dependencies [9566e0b]
- Updated dependencies [9352c9b]
  - @benchdog-ts/cli@0.10.0
  - @benchdog-ts/migrate@0.10.0

## 0.9.0

### Minor Changes

- 2170644: New package `@benchdog-ts/migrate-mcp`: a stdio MCP server (`benchdog-migrate-mcp`) for the
  coding agent. Its tools are `inspect_schema`, `statistics`, `lint`, `explain`, `propose_plan`,
  `compile` and `shadow_apply`. It reads the database of the app as read-only, it gives no value
  of a row, and it writes only to the shadow database. No tool changes a phase.

  `@benchdog-ts/migrate/compiler` has the explainer: `explainStatement` and `explainMigration`
  give a typed record for each statement, with the locks, the table rewrite, the way back, the
  risk for the data, the N-1 compatibility and the findings. Each field names its source: a rule
  of the explainer, a lint rule or a trace.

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
  - @benchdog-ts/cli@0.9.0
