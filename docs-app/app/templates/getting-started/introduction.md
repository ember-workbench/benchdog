# Introduction

Benchdog is one platform for Ember, Rails, Django and Node apps. It has five parts:

- **Feature flags.** Turn a feature on for one actor, a group, a segment or a percentage of
  users. See [Flags](/concepts/flags.md).
- **Experiments.** Test a variant flag against a primary metric and guardrails, with
  always-valid statistics. See [Experiments](/observe/experiments.md).
- **Observe, the APM.** Traces, logs, errors, front-end RUM, session replay and alerts, on the
  OpenTelemetry Collector and ClickHouse that you run. See [Observe](/observe/overview.md). Each
  span, log line and stack frame links to its line of code. See [Code links](/observe/code-links.md).
- **Authz.** RBAC, ABAC and user management for the resources and the users of your app. See
  [Authz concepts](/authz/concepts.md).
- **Migrate.** Change a field that has live data, in phases, with no downtime and with a way
  back. It is in development. See [Migrate](/migrate/overview.md).

One dashboard controls the five parts. Flag, role and grant changes go in audit logs with a hash
chain.

This guide covers the TypeScript packages, the Ember addon, the Rails engine and the Django app. It
also covers the Flipper backend and the dashboard. All of them follow the same spec. The flag
packages are on npm, RubyGems and PyPI. Experiments, Observe and Authz come in the next release.
The versions are below 1.0, so an API can change before 1.0.

## How the flags work

1. **The store** keeps the flags of each environment in your own database, with
   [Prisma](/servers/prisma.md). [Redis](/servers/redis.md) shares them between processes.
2. **The client** keeps a snapshot of one environment in memory and
   [evaluates](/concepts/evaluation.md) each flag from it. Evaluation does no I/O.
3. **The admin API** reads and writes the flags. It runs on [Express](/servers/express.md) and
   the other server hosts, on [Rails](/servers/rails.md) and on [Django](/servers/django.md). The
   [dashboard](/operations/dashboard.md) uses only this API.
4. **The front ends** get the values that the server evaluated:
   [Ember](/front-ends/ember.md), [React](/front-ends/react.md), [Vue](/front-ends/vue.md) and
   [Svelte](/front-ends/svelte.md).

## The packages

| Package                                                                     | What it does                                                        |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| [`@benchdog-ts/core`](/concepts/evaluation.md)                              | The flag types, the evaluator, the client and the memory store      |
| [`@benchdog-ts/express`](/servers/express.md)                               | The admin API for Express                                           |
| [`@benchdog-ts/hono`](/servers/hono.md)                                     | The admin API for Hono                                              |
| [`@benchdog-ts/fastify`](/servers/fastify.md)                               | The admin API as a Fastify plugin                                   |
| [`@benchdog-ts/next`](/servers/next.md)                                     | Route handlers for Next.js                                          |
| [`@benchdog-ts/remix`](/servers/remix.md)                                   | A loader and an action for Remix and React Router                   |
| [`@benchdog-ts/nestjs`](/servers/nestjs.md)                                 | The admin API on a NestJS app                                       |
| [`@benchdog-ts/prisma`](/servers/prisma.md)                                 | The store on PostgreSQL, MySQL or SQLite                            |
| [`@benchdog-ts/kysely`](/servers/kysely.md)                                 | The store on Kysely and PostgreSQL: Neon, Supabase or any Postgres  |
| [`@benchdog-ts/redis`](/servers/redis.md)                                   | A cache in front of the store, and a change feed on pub/sub         |
| [`@benchdog-ts/client`](/front-ends/browser-client.md)                      | The browser client                                                  |
| [`@benchdog-ts/ember`](/front-ends/ember.md)                                | The Ember service, helpers, components and test support             |
| [`@benchdog-ts/react`](/front-ends/react.md)                                | A provider and hooks for React                                      |
| [`@benchdog-ts/vue`](/front-ends/vue.md)                                    | A plugin and composables for Vue                                    |
| [`@benchdog-ts/svelte`](/front-ends/svelte.md)                              | Stores for Svelte                                                   |
| [`@benchdog-ts/openfeature`](/front-ends/openfeature.md)                    | OpenFeature providers for the server and the browser                |
| [`@benchdog-ts/dashboard`](/operations/dashboard.md)                        | The built dashboard                                                 |
| [`@benchdog-ts/dashboard-engine`](/operations/dashboard.md#in-an-ember-app) | The dashboard as an engine of an Ember app                          |
| [`@benchdog-ts/cli`](/operations/lifecycle.md#the-cli)                      | The `benchdog` command: flag references in code, audit verification |
| [`benchdog`](/servers/rails.md#without-rails) (Ruby)                        | The Ruby core: the evaluator, the client and the Rack admin API     |
| [`benchdog-rails`](/servers/rails.md) (Ruby)                                | The Rails engine, the ActiveRecord store, the concern and helpers   |
| [`benchdog-flipper`](/more/from-flipper.md) (Ruby)                          | The Flipper store, the importer and the Flipper HTTP API            |
| [`benchdog`](/servers/django.md#without-django) (Python)                    | The Python core: the evaluator, the client and the admin API        |
| [`benchdog-django`](/servers/django.md) (Python)                            | The Django app: the ORM store, the API, middleware and template tag |

## How the other parts connect

- **Experiments** read the exposures of your flag checks and your typed events. A harmful
  guardrail sets the flag back to the control, through approvals.
- **Observe** SDKs send OTLP to your Collector, and the Collector writes to ClickHouse. Each flag
  check is an attribute on the active span. The admin API reads ClickHouse for the dashboard.
- **Authz** takes the signed-in user from your auth library, and a policy engine makes each
  decision. The grants live in your database. The dashboard has the Access pages: users, roles,
  grants and explain.

## The packages of Experiments, Observe and Authz

| Package                                                    | What it does                                                    |
| ---------------------------------------------------------- | --------------------------------------------------------------- |
| [`@benchdog-ts/stats`](/observe/experiments.md)            | The experiment statistics: mSPRT, CUPED, sample-ratio check     |
| [`@benchdog-ts/observe`](/observe/self-host.md)            | The ClickHouse schema and stores, and the Collector config      |
| [`@benchdog-ts/rum`](/observe/rum.md)                      | The browser core: errors, vitals, spans, events and replay      |
| [`@benchdog-ts/otel`](/observe/backends.md)                | OpenTelemetry for Node                                          |
| [`benchdog-otel`](/observe/backends.md) (Ruby, Python)     | OpenTelemetry for Ruby and Python                               |
| [`@benchdog-ts/authz`](/authz/concepts.md)                 | The Authz core: decisions, query plans, the memory engine       |
| [`@benchdog-ts/authz-*`](/authz/engines.md)                | The engines (Casbin, OPA, Cerbos, OpenFGA) and the ORM stores   |
| [`@benchdog-ts/identity-*`](/authz/identity.md)            | Principals from Auth0, Clerk, WorkOS, Supabase, Firebase, OIDC  |
| [`@benchdog-ts/directory-*`](/authz/identity.md#directory) | User management through the IdP: list, invite, block and remove |
| [`@benchdog-ts/authz-elements`](/authz/front-ends.md)      | A member list and a role picker for React apps                  |
| [`benchdog-authz`](/authz/rails.md) (Ruby, Python)         | The Ruby and Python Authz cores, engines and directory adapters |

Start with the [installation](/getting-started/installation.md).
