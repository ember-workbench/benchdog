export const HELP = `benchdog: the Benchdog command line

  benchdog refs --flags <flagset.json> [--dir <path>] [--path <dir>]... [--json] [--check]
      Finds each flag key in the code. --check fails when a flag is not used in code.
      --path limits the search to a directory under --dir (repeat it for more directories).
      --json prints { root, generatedAt, references } for the admin API \`references\` option.
      Get a flag set from the API: GET /benchdog/api/environments/<env>/flags

  benchdog audit-verify --api <url> --env <name> [--token <token>]
      Checks the audit hash chain of an environment through the API.

  benchdog events codegen --schema <benchdog.events.json> --lang <ts|ruby|python>
      Prints types for the events: a TypeScript interface, Ruby classes or Python dataclasses.
      Send a Ruby or Python event with tracker.track_event(event).

  benchdog sourcemaps upload --api <url> --env <name> --release <release> --dir <build dir>
      [--prefix <url path>] [--token <token>] [--reason <text>]
      Uploads each .js.map file under --dir for the release (the release of the RUM). The file
      of a map is --prefix and its path under --dir, with no .map (--prefix assets/ gives
      assets/app-3f9a2c1d.js). The server applies the maps to the stack traces of the issues.

  benchdog releases set <release> --api <url> --env <name> --service <name> --reason <text>
      [--repo <url>] [--commit <sha>] [--path-map <from>=<to>]... [--token <token>]
      Sets the repository, the commit and the path maps of a service in a release, for the code
      links of the dashboard. With no --repo or --commit, it reads git remote get-url origin and
      git rev-parse HEAD. An SSH remote becomes its https URL. --path-map /app/=api/ changes the
      path /app/x.rb of a stack frame into api/x.rb in the repository.

  benchdog code <file>[:<line>] --api <url> [--env <name>] [--days 1|7|14] [--json] [--token <token>]
      Prints the spans, errors and logs of a file or a line of code, and the link of the Code page.
      An absolute path becomes relative to the git root of the current folder.

  benchdog collector-config [--config <config.json>] [--rules <rules.json>]
      [--clickhouse <tcp://host:9000>]
      [--database <name>] [--keep-percent <n>] [--slow-ms <n>] [--cors <origin>]...
      [--opensearch <http://host:9200> [--opensearch-index <name>] [--opensearch-auth]]
      Prints the OTel Collector config (YAML) with the Observe redaction rules. The rules file is
      the rules object, or a client payload (GET /benchdog/api/client) that has a rules field.
      --config is GET /benchdog/api/observe/config: the rules and the events file. The Collector
      then sends the events that fail the events file to the rejects table.
      ClickHouse user and password come from $CLICKHOUSE_USER and $CLICKHOUSE_PASSWORD.
      --opensearch also sends the log records (not the events or replays) to OpenSearch, in the
      daily index <name>-yyyy.MM.dd (default benchdog-logs). ClickHouse stays the store of the
      dashboard. --opensearch-auth signs in with $OPENSEARCH_USER and $OPENSEARCH_PASSWORD.

  benchdog deploy railway --project <id> --environment <id> [--domain <host>]
      [--repo <owner/name>] [--public-clickhouse] [--config <config.json>] [--rules <rules.json>]
      [--cors <origin>]... [--keep-percent <n>] [--slow-ms <n>]
      Prints a Railyard spec (JSON) for ClickHouse and the Collector on Railway. Deploy it with
      railyard deploy <spec.json>. The ClickHouse password is $CLICKHOUSE_PASSWORD, or a new
      random one. The spec has the password: do not commit it. --domain is a custom domain for
      the Collector. Railway builds the Collector from the default branch of --repo (default
      joegaudet/benchdog). ClickHouse is private, on clickhouse.railway.internal; with
      --public-clickhouse its HTTP interface also gets a public domain. The other flags are the
      flags of collector-config.

  benchdog migrate (--url <http(s)://user:password@host:8123> | --sql) [--database <name>]
      [--traces-days <n>] [--logs-days <n>] [--events-days <n>] [--rejects-days <n>]
      [--replays-days <n>]
      Applies the Benchdog schema and the retention over the ClickHouse HTTP interface. Each
      statement is idempotent. --sql prints the statements for clickhouse-client and sends
      nothing, for a ClickHouse in a private network:
      benchdog migrate --sql | railway ssh --service clickhouse -- sh -c 'clickhouse-client
        --user "$CLICKHOUSE_USER" --password "$CLICKHOUSE_PASSWORD" --multiquery'

  benchdog migrate init|compile|lint|check: the commands of Benchdog Migrate, for the data
      migrations of your app. They are not the ClickHouse command above.

  benchdog migrate init [--dir <app>] [--migrator <name>] [--rails-version <7.1>]
      [--store postgres|mysql|sqlite] [--migrations-dir <path>] [--head <revision>]
      Rails: writes the migration that makes the ledger tables of Benchdog Migrate.
      Django: shows how to add the ledger app.
      The migrators sql, prisma, drizzle, kysely and alembic: writes the ledger migration as
      SQL for the store. --head is the head revision of Alembic.

  benchdog migrate compile <plan.yaml> [--dir <app>] [--contract] [--model <Model>]
      [--rails-version <7.1>] [--app <label>] [--app-dir <path>]
      [--migrations-dir <path>] [--head <revision>]
      Checks a plan, then writes its files into the app: the expand migration, the manifest
      (benchdog/migrate/<id>.lock.json) and the cleanup checklist. --contract also writes the
      post-deploy migration that removes the old columns. Use it only for the cleanup PR.
      --app and --app-dir are for a Django app that the table name does not show.
      --migrations-dir is the folder of a SQL, Prisma, Drizzle, Kysely or Alembic app.
      --head is the head revision of Alembic: the new migration comes after it.

  benchdog migrate lint [--dir <app>] [--migrator rails|django] [--base <git ref>] [--strict]
      [--run-linters]
      Checks the migration chain of the app. A data change in a migration is an error. A
      schema change and a data change in one migration is an error. A removal or a rename
      that is not a post-deploy migration is an error. The comment "benchdog:allow <code>"
      permits a finding. --base checks only the migrations that are new after the git ref.
      It also checks that strong_migrations (Rails) or django-migration-linter (Django) is in
      the app. --strict makes that an error. --run-linters runs the linter that has a command.

  benchdog migrate check <plan.yaml>
      Checks a plan against the schema, the plan rules and the expression grammar.
`
