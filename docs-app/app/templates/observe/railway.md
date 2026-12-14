# Deploy on Railway

You can run ClickHouse and the Collector on [Railway](https://railway.com). Benchdog writes a
spec for [Railyard](https://github.com/joegaudet/railyard), and Railyard makes the services.

## Write the spec

Make a Railway project. Copy its project id and its environment id from the project settings.

```bash
curl -H "authorization: Bearer $TOKEN" \
  https://app.example.com/benchdog/api/observe/config?environment=production > config.json
npx benchdog deploy railway --project <project-id> --environment <environment-id> \
  --config config.json --cors https://shop.example --domain otel.shop.example > railway.json
```

`deploy railway` takes the flags of `collector-config`. `--domain` is optional. It adds a custom
domain to the Collector.

The spec has the ClickHouse password. Do not commit `railway.json`. The password is
`$CLICKHOUSE_PASSWORD`. If it is not set, the command makes a random password. Set
`CLICKHOUSE_PASSWORD` when you write the spec again, or the password changes.

## Deploy the spec

```bash
RAILWAY_API_TOKEN=<token> npx railyard deploy railway.json
```

A second run with the same spec changes nothing. Run it again after a change of your rules.

The spec has two services:

| Service      | Source                                                     | Public domain   |
| ------------ | ---------------------------------------------------------- | --------------- |
| `clickhouse` | The `clickhouse/clickhouse-server` image of docker compose | None            |
| `collector`  | `collector/railway.Dockerfile` in the Benchdog repository  | OTLP/HTTP, 4318 |

- ClickHouse keeps its data on a volume at `/var/lib/clickhouse`.
- ClickHouse is private. Other services reach it on `clickhouse.railway.internal`: HTTP on 8123,
  native TCP on 9000.
- The Collector sends to ClickHouse on the private network, `tcp://clickhouse.railway.internal:9000`.
- The Collector gets the ClickHouse user and password from reference variables
  (`${{clickhouse.CLICKHOUSE_PASSWORD}}`).

Railway cannot mount a config file, so the Collector reads its config from the variable
`BENCHDOG_COLLECTOR_CONFIG`. The Dockerfile starts it with `--config=env:BENCHDOG_COLLECTOR_CONFIG`.

## The Collector source

Railway builds the Collector from the default branch of `--repo`. The default is
`ember-workbench/benchdog`. To build from your fork, use `--repo <owner>/<name>`.

The Railyard spec has no field for a branch, so Railway can build the Collector again after
each push to the default branch. To stop this, open the service settings of `collector` in
Railway. Then set a branch of your own, or turn off the automatic deploys.

## A public ClickHouse

Add `--public-clickhouse` to give the ClickHouse HTTP interface (8123) a public domain. The
password is then the only guard. Use it only when an app off Railway must read ClickHouse.

## Apply the schema

ClickHouse is private, so run the statements in its container. `railway ssh` runs one command in
a service, and sends its input to the command. `benchdog migrate --sql` prints the statements and
sends nothing.

```bash
npx benchdog migrate --sql | railway ssh --service clickhouse -- \
  sh -c 'clickhouse-client --user "$CLICKHOUSE_USER" --password "$CLICKHOUSE_PASSWORD" --multiquery'
```

The password stays in Railway. An app on Railway can also apply the schema itself, for example
in a pre-deploy command:

```bash
npx benchdog migrate --url http://benchdog:$CLICKHOUSE_PASSWORD@clickhouse.railway.internal:8123
```

With `--public-clickhouse`, use the public domain in `--url`.

Each statement is idempotent. Run it again after each Benchdog upgrade. The flags
`--traces-days`, `--logs-days`, `--events-days`, `--rejects-days` and `--replays-days` set the
retention.

## Configure your app

Set two variables on the host app:

| Variable                      | Value                                                         |
| ----------------------------- | ------------------------------------------------------------- |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | `https://otel.shop.example`, the Collector domain             |
| `CLICKHOUSE_URL`              | `http://benchdog:<password>@clickhouse.railway.internal:8123` |

The Benchdog SDKs do not read `OTEL_EXPORTER_OTLP_ENDPOINT` themselves. Give it to the `endpoint`
option:

```ts
startBenchdogOtel({
  service: 'shop-api',
  environment: 'production',
  endpoint: process.env.OTEL_EXPORTER_OTLP_ENDPOINT,
  rules,
})
```

In Ruby and Python, give it to the `endpoint` option of `Benchdog::Otel.configure` and of
`benchdog_otel.configure`. The browser (`createRum`) uses the same Collector URL. Add the origin of the
page to `--cors`.

`CLICKHOUSE_URL` works only for an app on Railway, in the same project and environment. An app off
Railway needs `--public-clickhouse` and the public domain. Give `CLICKHOUSE_URL` to
`ClickHouseObserveStore` (see [Self-host](/observe/self-host.md)).
