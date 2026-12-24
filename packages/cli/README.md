# @benchdog-ts/cli

The [Benchdog](https://ember-workbench.dev/benchdog/) command line.

```bash
# Which flags does the code use? --check fails when a flag is not used.
curl -s -H "Authorization: Bearer $TOKEN" https://app.example.com/benchdog/api/environments/production/flags > flags.json
npx benchdog refs --flags flags.json --dir . --check

# Search only app/ and lib/, and write JSON for the dashboard's "Code references" card.
npx benchdog refs --flags flags.json --dir . --path app --path lib --json > benchdog-refs.json

# Is the audit hash chain intact?
npx benchdog audit-verify --api https://app.example.com/benchdog/api --env production --token $TOKEN
```

`refs` finds each flag key in quotes in source files (TypeScript, JavaScript, `.gts`, Handlebars,
Ruby, ERB, Python, HTML and others), and skips `node_modules`, `dist`, `vendor` and other build
folders.

`--json` prints `{ "root", "generatedAt", "references" }`. `root` is the absolute `--dir`. Each
reference has a `file` (relative to `root`, with `/`), a `line` and the trimmed `text`. Give this
object to the `references` option of `@benchdog-ts/admin-api`. Usually you make it at build time,
because the source code is not on the production server.

## Deploy Observe on Railway

```bash
# A Railyard spec for ClickHouse and the Collector. It has the ClickHouse password: do not commit it.
npx benchdog deploy railway --project <id> --environment <id> --cors https://shop.example > railway.json
npx railyard deploy railway.json

# Apply the Benchdog schema in the private ClickHouse container.
npx benchdog migrate --sql | railway ssh --service clickhouse -- \
  sh -c 'clickhouse-client --user "$CLICKHOUSE_USER" --password "$CLICKHOUSE_PASSWORD" --multiquery'

# Or over the ClickHouse HTTP interface.
npx benchdog migrate --url http://benchdog:$CLICKHOUSE_PASSWORD@clickhouse.railway.internal:8123
```

See [Deploy on Railway](https://ember-workbench.dev/benchdog/guide/observe/railway) in the guide.
