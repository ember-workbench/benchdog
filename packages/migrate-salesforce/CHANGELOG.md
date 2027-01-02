# @benchdog-ts/migrate-salesforce

## 0.10.1

### Patch Changes

- @benchdog-ts/migrate-node@0.10.1

## 0.10.0

### Patch Changes

- @benchdog-ts/migrate-node@0.10.0

## 0.9.0

### Minor Changes

- 2ab77f8: Add `@benchdog-ts/migrate-salesforce`, the Salesforce data path of Benchdog Migrate. It is
  experimental. No code of this package ran against a real Salesforce org: the tests use a fake
  HTTP server, written from memory of the public REST docs. It has the JWT bearer flow, a small client for
  the REST API and the Bulk API 2.0, an extract to SQL with a checkpoint, an outbox with a Bulk
  upsert on an External ID field, an off-platform compare, and the throttle signals from
  `/limits`. It does not have the in-org field migration.

### Patch Changes

- Updated dependencies [546b5c1]
- Updated dependencies [0a8aba8]
  - @benchdog-ts/migrate-node@0.9.0
