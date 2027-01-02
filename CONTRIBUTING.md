# Contributing

Benchdog is one repo with three languages. The TypeScript packages use a pnpm workspace and
Node 22.12 or later. The Ruby gem uses Bundler and Ruby 3.3 or later. The Python package uses
uv and Python 3.11 or later.

## The gate

Run all of these before you push. CI runs the same checks.

```bash
pnpm install
pnpm format:check
pnpm build
pnpm lint
pnpm typecheck
pnpm test            # Vitest for the packages, node:test for scripts/ (site, spec and release kit)
pnpm test:ember      # QUnit in headless Chrome: test-apps/ember, the dashboard and docs-app. Also the engine in a host
pnpm ruby:check      # RuboCop, Steep, RSpec in ruby/benchdog (run bundle install first)
pnpm python:check    # Ruff, mypy, pytest in python/benchdog
```

Packages import the **built** output of other packages. Run `pnpm build` after a change to
`@benchdog-ts/core`, before you test a package that uses it.

## The site and the guide

The guide is `docs-app` (Ember and Kolay). Its scripts run on Node 24 (`devEngines` in its
`package.json`); pnpm downloads that Node. To build the site in `_site/`:

```bash
pnpm build
pnpm guide:build     # docs-app into docs/site/guide and docs/site/404.html
pnpm site:build      # docs/site, the dashboard demo and the knowledge base into _site/
```

`pnpm guide:start` serves the guide with live reload.

## Databases

`pnpm test` needs no database: the Prisma store runs on SQLite, and the Redis cache runs on a
stand-in. `pnpm test:databases` runs the same contract on real servers. Each URL is required:

```bash
export BENCHDOG_TEST_POSTGRES_URL=postgresql://localhost:5432/benchdog_test
export BENCHDOG_TEST_MYSQL_URL=mysql://root:benchdog@127.0.0.1:33306/benchdog
export BENCHDOG_TEST_REDIS_URL=redis://127.0.0.1:16379
pnpm build && pnpm test:databases
```

To start MySQL and Redis for a test run:

```bash
docker run -d --rm --name benchdog-mysql -e MYSQL_ROOT_PASSWORD=benchdog -e MYSQL_DATABASE=benchdog -p 33306:3306 mysql:8.4
redis-server --port 16379 --save '' --appendonly no
```

The tests create their tables with `prisma db push`. Use a database for tests only.

## Observe

`pnpm test:observe` runs the Observe tests that need ClickHouse, the OTel Collector and Docker:
the schema, the store contract through the Collector, and the redaction vectors in a real
Collector. Start the self-host stack first. It is the same stack that users run:

```bash
docker compose -f collector/docker-compose.yml up -d --wait
export BENCHDOG_TEST_CLICKHOUSE_URL=http://benchdog:benchdog@127.0.0.1:8123
export BENCHDOG_TEST_OTLP_URL=http://127.0.0.1:4318
export BENCHDOG_TEST_COLLECTOR_IMAGE=otel/opentelemetry-collector-contrib:0.165.0
pnpm build && pnpm test:observe
```

`collector/otelcol.yaml` is the output of `collectorYaml(COMPOSE_COLLECTOR)`. A test fails when
it is old. To write it again: `node packages/cli/dist/bin.js collector-config >
collector/otelcol.yaml`.

## Authz servers

The Authz engine and identity tests need OPA, Cerbos, OpenFGA and an OIDC stand-in
(`mock-oauth2-server`). `pnpm test` does not need them. To run them:

```bash
sh scripts/authz-services.sh start
eval "$(sh scripts/authz-services.sh env)"
pnpm build && pnpm test:authz-services
sh scripts/authz-services.sh stop
```

When `ghcr.io` is not available, set `BENCHDOG_CERBOS_IMAGE=cerbos/cerbos:0.58.0` (Docker Hub).
`mock-oauth2-server` also runs from its Maven Central jars:
`java -cp "lib/*" no.nav.security.mock.oauth2.StandaloneMockOAuth2ServerKt` with
`SERVER_PORT=18090` (get `lib/` with `mvn dependency:copy-dependencies` for
`no.nav.security:mock-oauth2-server:7.0.2`).

The live IdP tests (Auth0, Clerk, WorkOS) need the `BENCHDOG_LIVE_<IDP>_*` secrets. With no
secrets, they do not run.

## The spec and the vectors

The specification is the PRD page `docs/prd/2026-12-01-benchdog-spec/index.html`.
`spec/VERSION` holds the spec version. Each core has a `SPEC_VERSION` constant, and its tests
check the constant against that file. When you change the spec, change the version, the vectors and
all three cores in the same PR.

### The oracles

The expected results in `spec/vectors/` do not come from Benchdog's own code:

- `spec/tools/flipper-oracle.rb` checks each Flipper-compatible case against the real Flipper
  gem, and writes `spec/vectors/bucket.json`. Run it after a change to `spec/vectors/eval/`:

  ```bash
  gem install flipper -v 1.5.1 --no-document --install-dir /tmp/flipper-gems
  GEM_HOME=/tmp/flipper-gems ruby spec/tools/flipper-oracle.rb
  ```

- `spec/tools/audit-vectors.py` writes `spec/vectors/audit.json` with the Python standard
  library: `python3 spec/tools/audit-vectors.py`.

- `spec/tools/authz-oracle.rego` checks `spec/vectors/authz/{decide,plan,merge}.json` with OPA in
  Docker. It is a separate statement of SPEC section 11 in Rego. Run it after a change to those
  files: `sh spec/tools/authz-oracle.sh`. The `claims` vectors come from the vendor docs. Each
  IdP in `claims.json` has the docs URL and the date.

`scripts/spec.test.mjs` (in `pnpm test`) checks the vectors against the JSON Schemas, and checks
`spec/openapi.yaml`.

## The website

`docs/site` is the landing page. `pages.yml` publishes it to `ember-workbench.dev/benchdog/` after a
push to `main`, with the skillsaw knowledge base (`docs/prd/` and `docs/index.html`, see
AGENTS.md, "Plans and decisions") at `ember-workbench.dev/benchdog/docs/index.html`. To see it on your
computer:

```bash
python3 -m http.server 8791 --directory docs/site   # http://localhost:8791/
```

The code blocks of the page have their colours in the HTML, so the page loads no highlighter.
Each `<pre>` names its language in `data-lang`. After you change a code block, run
`pnpm site:highlight`. `scripts/site.test.mjs` fails when a block has no colour.

## Releasing

The [release kit](https://github.com/ember-workbench/release-kit) manages releases through `.github/workflows/release.yml`.
Each push to `main` starts Changesets and CI in parallel.
Changesets opens a draft version PR when changesets are pending. Updates preserve its draft or ready state.

1. Add a changeset with `pnpm changeset` for each change to a published package.
2. Review the proposed versions and changelogs in the version PR.
3. Select **Ready for review** to run product tests. All draft PRs skip these tests.
4. Merge the version PR after the checks pass.

After CI passes on the merge commit, the release App verifies the version changes and creates the tag.
The tag starts automatic publication. You can ignore the generic Changesets suggestion to publish manually.
The npm job uses trusted publishing with provenance and skips published versions.
The optional `NPM_TOKEN` supports packages without trusted publishing.

For the local tools, install dependencies in an adjacent `release-kit` checkout with `npm ci`.

**A new npm package** cannot publish through OIDC until its name is on npm. Before the version
PR that adds the package merges, claim the name from your laptop with
`node ../release-kit/tools/claim.mjs <name> --yes`. The script publishes a deprecated 0.0.0 stub
with 2FA, then sets `ember-workbench/benchdog` / `release.yml` as the trusted publisher. The tag
release then publishes the first real version through OIDC.

**The gems and the Python packages** have their own versions: the `v*` tag does not set them.
`release.yml` runs `pnpm prepack:native` to copy the dashboard, then builds each gem and each
Python package in `.github/workflows/release.yml`: all of them except the gem `benchdog-migrate`. It publishes
only a version that RubyGems.org or PyPI does not have. With no new
version, the publish jobs do not run. They publish through OIDC, in the GitHub environment
`release`. Each gem and each PyPI project must name `ember-workbench/benchdog`, `release.yml` and the
environment `release` as its trusted publisher. `node ../release-kit/tools/trust.mjs` prints the
values for each site.
