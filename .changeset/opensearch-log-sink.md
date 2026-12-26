---
'@benchdog-ts/observe': minor
'@benchdog-ts/cli': minor
---

Add OpenSearch as an extra sink for the log records. `collectorConfig` takes an `opensearch`
option, and `benchdog collector-config` takes `--opensearch`, `--opensearch-index` and
`--opensearch-auth`. ClickHouse stays the store of the dashboard.
