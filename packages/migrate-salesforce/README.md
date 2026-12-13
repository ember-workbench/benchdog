# @benchdog-ts/migrate-salesforce

> **Experimental.** No code of this package ran against a real Salesforce org. The tests use a
> fake HTTP server. The package and the fake server come from memory of the public REST docs,
> so the tests cannot find a wrong API shape. Test the package in a sandbox before you
> use it. See [Not verified](#not-verified).

The Salesforce data path of Benchdog Migrate. It moves data between a Salesforce org and the
SQL database of the app, with the Bulk API 2.0:

- `extract` copies the records of an object to a SQL table. It keeps a checkpoint.
- `enqueue` and `relay` send SQL rows to Salesforce through an outbox and a Bulk upsert.
- `verify` extracts the fields and compares them with the SQL rows off the platform.
- `signals` gives the API allocations that remain and the error mix of the recent jobs.

It runs on PostgreSQL, MySQL and SQLite through an executor of `@benchdog-ts/migrate-node`. It
uses `fetch` and `node:crypto`. It has no other dependency.

## Limits

This package has no Salesforce limit in its code. Each number is an option with a name. The
defaults are choices of this package, not facts of an org. Check each limit against the live
docs page, or against the `/limits` endpoint of the org, before you set an option.

## Sign in

The package uses the JWT bearer flow with an External Client App. The default login host is
the sandbox host, `https://test.salesforce.com`. Production needs the `loginUrl` option.

```ts
import { DatabaseSync } from 'node:sqlite'
import { sqliteExecutor } from '@benchdog-ts/migrate-node'
import {
  PRODUCTION_LOGIN_URL,
  SalesforceClient,
  ensureTables,
  jwtBearerAuth,
} from '@benchdog-ts/migrate-salesforce'

const client = new SalesforceClient({
  // The version has no default. Use a version that the org lists at /services/data.
  apiVersion: process.env.SF_API_VERSION,
  auth: jwtBearerAuth({
    clientId: process.env.SF_CLIENT_ID,
    username: process.env.SF_USERNAME,
    privateKey: process.env.SF_PRIVATE_KEY,
    // loginUrl: PRODUCTION_LOGIN_URL,
  }),
})

const executor = sqliteExecutor(new DatabaseSync('app.db'))
await ensureTables(executor)
```

The flow gives no refresh token. After a 401, the client signs a new assertion and sends the
request one more time. A second 401 is an error.

`auth` also takes a function that gives a ready session:
`auth: () => ({ accessToken, instanceUrl })`. After a 401, the client calls the function again.

| Option of `jwtBearerAuth`  | Meaning                                                             |
| -------------------------- | ------------------------------------------------------------------- |
| `clientId`                 | The consumer key of the External Client App. It is the `iss` claim. |
| `username`                 | The Salesforce user. It is the `sub` claim.                         |
| `privateKey`               | The RSA private key, as PEM text or as a `KeyObject`.               |
| `loginUrl`                 | The login host. The default is the sandbox host.                    |
| `audience`                 | The `aud` claim. The default is the login host.                     |
| `assertionLifetimeSeconds` | The life of the assertion. The default is 120.                      |

## The tables

`ensureTables(executor)` makes three tables when they are not there. Run it at deploy time.

| Table                | Content                                                                 |
| -------------------- | ----------------------------------------------------------------------- |
| `bdm_sf_checkpoints` | One row for each extract: the job id, the locator, the high-water mark. |
| `bdm_sf_outbox`      | The writes that go to Salesforce.                                       |
| `bdm_sf_jobs`        | One row for each ingest job of the relay. The error mix reads it.       |

## Extract

```ts
import { extract } from '@benchdog-ts/migrate-salesforce'

const result = await extract({
  client,
  executor,
  object: 'Account',
  table: 'sf_accounts',
  idColumn: 'sf_id',
  mapping: { Name: 'name', Industry: 'industry' },
  incremental: true,
})
```

The extract opens a Bulk query job and reads the results page by page, by locator. It writes
each page and the checkpoint in one transaction. `idColumn` needs a primary key or a unique
index: the extract writes each row with an upsert.

- **Resume.** After a crash, call `extract` again with the same options. It continues the job
  of the checkpoint from the page after the last page that it wrote. When the org does not
  have the job, it starts a new job.
- **Incremental.** The extract also selects `SystemModstamp` and keeps the latest value as the
  high-water mark. With `incremental: true`, the next run adds `SystemModstamp >= <mark>`. The
  mark is inclusive, so some records come two times. The upsert makes that safe.
- **Late commits.** A record can commit late with an older `SystemModstamp`. Set
  `overlapSeconds` to move the mark back.
- **Null.** An empty CSV field becomes SQL NULL. Other fields go to SQL as text, and the
  database casts them. Use `convert` to change a value: `convert: { Active__c: t => t === 'true' }`.
- **Mapping.** Only the fields of `mapping`, `Id` and the mark field are in the query. Only the
  columns of `mapping` and `idColumn` get a value.
- **`where`.** It is a SOQL condition that the developer writes. It is code, not data. Do not
  put the text of a user in it. Use `soqlString(value)` for a text value.

Other options: `name` (the name of the checkpoint), `modstampField` (null stops the mark),
`pageSize` (the `maxRecords` of a page), `pollIntervalMs`, `timeoutMs`, `throttle`.

## Destination

The app key lives in an External ID field of the object. A Bulk upsert on that field makes
the load idempotent: the same row two times gives one record.

The app writes the outbox row in the transaction that writes the app row:

```ts
import { enqueue, relay } from '@benchdog-ts/migrate-salesforce'

await executor.transaction(async tx => {
  await tx.query('UPDATE customers SET name = ? WHERE id = ?', ['Acme', 42])
  await enqueue(tx, { object: 'Account', key: 42, op: 'upsert' })
})
```

A worker calls the relay on a timer:

```ts
const result = await relay({
  client,
  executor,
  object: 'Account',
  table: 'customers',
  keyColumn: 'id',
  externalIdField: 'App_Key__c',
  mapping: { name: 'Name', parent_sf_id: 'ParentId' },
  parentField: 'ParentId',
})
```

One call of `relay` does this:

1. It finishes the jobs of an earlier call that did not get to the end.
2. It takes the pending rows of the object, in the order of the outbox.
3. It reads the SQL row of each key as it is now. It does not send an old value.
4. It sorts the records by `parentField`. Records of one parent then go together, which
   prevents row-lock errors.
5. It opens one upsert job, writes the job id on the outbox rows, and uploads the CSV.
6. It waits for the job, then reads the results:
   - `successfulResults`: the row is done.
   - `failedResults`: the row keeps the error text, and `attempts` goes up by 1.
   - No result (`unprocessedrecords`): the row stays pending for the next call.

**The checkpoint is the job.** The relay writes the job id before the upload. After a crash,
the next call finds the job id and reads the results of that job. It does not upload those
rows again. When the job is still open, the relay cannot know if the upload got to the org.
It aborts the job, and the rows go in a new job.

**Deletes.** The outbox holds the app key, not the Salesforce Id, and the SQL row can be gone
at the time of the relay. So the relay finds the Id by the External ID with a Bulk query, then
sends a Bulk `delete` job with the Ids. A key with no record in the org is done: the delete
is idempotent. The app needs no column for the Salesforce Id.

**Null.** In an ingest job, an empty field means "no change", and `#N/A` clears the field.
The default is `nulls: 'clear'`: a SQL NULL goes as `#N/A`. With `nulls: 'skip'`, a SQL NULL
goes as an empty field. A SQL text that is `#N/A` also clears the field.

**Rules of the relay**

- The last op of a key is the op that goes to the org.
- An upsert with no SQL row is done, and the relay sends nothing. Enqueue a delete to remove
  the record.
- A row with `maxAttempts` failed attempts stays in the outbox, and the relay leaves it. Fix
  the data, then set `attempts` to 0.
- Run one relay for an object at a time. The design is that two relays do not send a row two
  times, but one relay can abort the job of the other. No test covers two relays.

| Option             | Default  | Meaning                                                   |
| ------------------ | -------- | --------------------------------------------------------- |
| `maxRecordsPerJob` | 1000     | The most outbox rows in one call.                         |
| `maxUploadBytes`   | no check | The most bytes of one upload. The relay sends fewer rows. |
| `maxAttempts`      | 5        | The attempts before the relay leaves a row.               |
| `lookupChunk`      | 200      | The most keys in one look-up query of the deletes.        |
| `nulls`            | `clear`  | See "Null".                                               |

## Verify

```ts
import { verify } from '@benchdog-ts/migrate-salesforce'

const check = await verify({
  client,
  executor,
  object: 'Account',
  table: 'customers',
  keyColumn: 'id',
  externalIdField: 'App_Key__c',
  mapping: { name: 'Name', score: 'Score__c' },
  // keys: [41, 42],
})
// { compared, matched, mismatched, missingInSalesforce, missingInSql, sample }
```

The check extracts the External ID and the mapped fields with a Bulk query job. It then
compares each field with the SQL row in Node, not in the org. With no `keys`, it compares all
the rows, and it keeps the Salesforce side in memory. Give `keys` for a large object.

The compare is `sameValue(sqlValue, salesforceText)`. It does not use `compareValues` of
`@benchdog-ts/migrate`: one side is always CSV text, so the rules are different.

- NULL and `''` are the same. Salesforce has no empty text.
- A boolean, or 0 or 1, is the same as `true` or `false`.
- A number is the same as a text with the same numeric value: 10 and `10.0`.
- A `Date` is the same as a text with the same instant.
- Any other value compares as text, with no trim and no change of case.

Use `compare: { column: (sqlValue, text) => boolean }` to replace the compare of a column.

## Throttle

```ts
import { signals } from '@benchdog-ts/migrate-salesforce'

const { allocations, errorMix } = await signals(client, { executor })
// allocations: { <name of the org>: { max, remaining, share } }
// errorMix: { jobs, processed, failed, failedShare, codes: { UNABLE_TO_LOCK_ROW: 3 } }
```

`allocations` has each entry of `/limits` with a numeric `Max` and `Remaining`. The names are
the names that the org returns. The package does not assume that a name is there.

Only `extract` and `relay` take a `throttle` option:

```ts
await relay({ ...options, throttle: { limit: ['<name from /limits>'], floor: 0.2 } })
```

When the remaining share of a watched allocation is below the floor, the call stops. The
result has `paused: true` and `pauseReason`. The call does not sleep: call again later, and it
continues from the checkpoint. The relay reads `/limits` one time for each call. The extract
reads it before the job and after each page. A name that the org does not return is an error.

The error mix is a signal for the caller. The package does not pause on it.

## Client

`SalesforceClient` has these methods. Each one is one request, except the waits and
`queryRecords`.

| Method                                                        | Request                                       |
| ------------------------------------------------------------- | --------------------------------------------- |
| `limits()`                                                    | `GET /limits`                                 |
| `describe(object)`                                            | `GET /sobjects/<Object>/describe`             |
| `createIngestJob({ object, operation, externalIdFieldName })` | `POST /jobs/ingest`, CSV with LF line ends    |
| `uploadIngestData(jobId, csv)`                                | `PUT /jobs/ingest/<id>/batches` as `text/csv` |
| `closeIngestJob(jobId)`, `abortIngestJob(jobId)`              | `PATCH /jobs/ingest/<id>`                     |
| `getIngestJob(jobId)`, `waitForIngestJob(jobId, wait)`        | `GET /jobs/ingest/<id>`                       |
| `ingestResults(jobId, kind)`                                  | `GET /jobs/ingest/<id>/<kind>`                |
| `createQueryJob(soql)`                                        | `POST /jobs/query`                            |
| `getQueryJob(jobId)`, `waitForQueryJob(jobId, wait)`          | `GET /jobs/query/<id>`                        |
| `queryResults(jobId, { locator, maxRecords })`                | `GET /jobs/query/<id>/results`                |
| `queryRecords(soql, wait)`                                    | A query job to its end, as an async iterator. |

Each path starts with `/services/data/v<apiVersion>`. A wait reads the job each
`pollIntervalMs` (default 2000) and throws after `timeoutMs` (default 600000).

`writeCsv(header, rows, { nullMarker })` and `parseCsv(text)` are the CSV functions. The
writer has no default for `nullMarker`: the caller makes the choice.

## Names

An option value never goes into SQL or SOQL as it is.

- A table or column name has letters, digits and `_` only. The package quotes it.
- An object or field name has letters, digits and `_` only. A relationship path (`Owner.Name`)
  is not valid.
- A key goes to SQL as a parameter, and to SOQL through `soqlString`.
- The `where` option of `extract` is the one exception. See "Extract".

A value that is not valid gives an `OptionError` before the first request.

## Not built yet

The in-org field migration is not in this package. A person must first run a spike in a
scratch org. These parts wait for it:

- Metadata API deploys through the `sf` CLI.
- Validate and quick deploy.
- Destructive manifests.
- The dual write in the org, with Flow or Apex.
- The marker record.

## Not verified

No code of this package ran against a real org. Check these points in a sandbox:

- The claims of the assertion, and the audience that the org accepts.
- The paths, the bodies and the state names of the Bulk API 2.0 jobs.
- The headers of the result lists: `sf__Id`, `sf__Created`, `sf__Error`, and the columns of
  the upload after them.
- The `Sforce-Locator` header, the text `null` at the end, and a second read of one locator.
- `#N/A` as the null marker of an ingest job.
- The format of a datetime in the results, and the datetime literal in SOQL.
- The shape of `/limits`: `{ <name>: { Max, Remaining } }`.
- The result lists of a job in the state `Failed`.

No test ran on MySQL. The SQL for MySQL is in the code, and no server ran it.
