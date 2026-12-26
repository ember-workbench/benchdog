# Self-host

Observe runs on three parts: the OTel Collector (contrib), ClickHouse, and your Benchdog server.
`collector/docker-compose.yml` in the repository starts the first two with the Benchdog schema.

## Start ClickHouse and the Collector

```bash
docker compose -f collector/docker-compose.yml up -d
```

The `schema` service applies the files of `packages/observe/schema/` on each start. Each
statement is idempotent. From code, `migrate` does the same:

```ts
import { ClickHouseClient, migrate } from '@benchdog-ts/observe'

const clickhouse = new ClickHouseClient({ url: process.env.CLICKHOUSE_URL!, database: 'benchdog' })
await migrate(clickhouse, { tracesDays: 14, logsDays: 14, eventsDays: 395, replaysDays: 30 })
```

Use ClickHouse 26.2 or later. The log search uses a text index on the log body (schema 008).
After an upgrade, the parts on disk get the index when they merge. To index them now, run
`ALTER TABLE benchdog.otel_logs MATERIALIZE INDEX idx_body_text` one time. The command rewrites
the index of each part, so run it when the load is low.

## The Collector config

Benchdog writes the Collector config from your rules. Run it again after a change of the
redaction rules or of the events file, and restart the Collector.

```bash
curl -H "authorization: Bearer $TOKEN" \
  https://app.example.com/benchdog/api/observe/config?environment=production > config.json
npx benchdog collector-config --config config.json --cors https://shop.example > otelcol.yaml
```

The config has the OTLP receivers (gRPC 4317, HTTP 4318), the redaction processors, tail
sampling, and the ClickHouse exporters. Each log record with an event name goes to `bd_events`,
a rejected event goes to `bd_event_rejects`, and a replay chunk goes to `bd_replays`.

## Send the logs to OpenSearch

OpenSearch is an extra sink for the log records. The Collector sends each log record to
ClickHouse and to OpenSearch. Events, rejected events, replay chunks and spans go to ClickHouse
only. The dashboard reads ClickHouse. Other tools, for example Lumberyard, can read OpenSearch.

```bash
npx benchdog collector-config --config config.json \
  --opensearch https://search.example:9200 --opensearch-auth > otelcol.yaml
```

- The Collector writes each day to the index `benchdog-logs-yyyy.MM.dd`. Change the prefix with
  `--opensearch-index <name>`.
- `--opensearch-auth` signs in with basic auth. Set `OPENSEARCH_USER` and
  `OPENSEARCH_PASSWORD` in the environment of the Collector.
- The log records go to OpenSearch after the redaction rules.
- Benchdog does not delete old indices. Set a retention policy (ISM) in OpenSearch.

To try it on your machine, add `collector/docker-compose.opensearch.yml`. It starts OpenSearch
with no security plugin, and the Collector uses `collector/otelcol.opensearch.yaml`.

```bash
docker compose -f collector/docker-compose.yml -f collector/docker-compose.opensearch.yml up -d
curl -s 'http://localhost:9200/benchdog-logs-*/_search?size=1'
```

## Tail sampling

The Collector keeps each trace with an error, a slow span (2 seconds) or a session replay, and
10% of the rest. Change the numbers with `--keep-percent` and `--slow-ms`.

## Mount the query routes

Give the admin API the stores. The ClickHouse store is also the privacy store and the source
map store.

```ts
import { ClickHouseObserveConfigStore, ClickHouseObserveStore } from '@benchdog-ts/observe'

const observe = new ClickHouseObserveStore({ url: process.env.CLICKHOUSE_URL! })

app.use(
  '/benchdog/api',
  benchdog({
    store,
    environments,
    authenticate,
    roleFor,
    observe,
    privacy: observe,
    sourceMaps: observe,
    observeConfig: new ClickHouseObserveConfigStore({ url: process.env.CLICKHOUSE_URL! }),
    cronSecret: process.env.BENCHDOG_CRON_SECRET,
    sendEmail: email => mailer.send(email),
  }),
)
```

## Cron

Three routes run from cron, with `Authorization: Bearer <cronSecret>`:

| Route                             | What it does                                 |
| --------------------------------- | -------------------------------------------- |
| `POST /cron/schedules`            | Applies the flag schedules that are due      |
| `POST /observe/experiments/check` | Stops an experiment with a harmful guardrail |
| `POST /observe/alerts/check`      | Sends the new alerts                         |

## Retention, disk and backups

- The TTL of each table: traces and logs 14 days, events 13 months, rejected events and
  replays 30 days. `migrate(client, retention)` changes them.
- ClickHouse drops a whole part when its TTL ends (`ttl_only_drop_parts`), so the disk use
  goes down in steps of one month for the monthly partitions.
- Watch the disk with `SELECT table, formatReadableSize(sum(bytes_on_disk)) FROM system.parts
WHERE database = 'benchdog' AND active GROUP BY table`.
- Back up the database with `BACKUP DATABASE benchdog TO Disk('backups', 'benchdog.zip')`.
  The Observe config and its audit log (`bd_config`, `bd_config_audit`) and the consent log
  have no TTL. Back them up first.
