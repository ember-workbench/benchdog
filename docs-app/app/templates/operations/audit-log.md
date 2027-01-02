# Audit Log

Each change writes one entry: who, when, the action, the reason, the source, and the flag before and
after. Each entry holds the SHA-256 hash of the entry before it. Thus a change to an old entry
breaks the chain.

## Verify the chain

`GET /environments/:env/audit/verify` and the dashboard check the chain. From the command line:

```bash
npx benchdog audit-verify --api https://app.example.com/benchdog/api --env production --token $TOKEN
```

`verifyAuditChain` from `@benchdog-ts/core` does the same check in your code.

## Export

`GET /environments/:env/audit/export?format=csv` gives CSV, and `format=json` gives JSON.
`auditCsv(entries)` makes the same CSV in your code.

In the CSV, a text that starts with `=`, `+`, `-`, `@`, a tab or a carriage return has a `'` before
it. Thus a spreadsheet shows the text and does not run it as a formula. The JSON keeps the text as
it is.

## Sinks

`withAuditSinks` sends each new entry to each sink after the write. A sink that fails does not
fail the write: the error goes to `onError`. Wrap the store that every writer uses.

```ts
import { httpSink, slackSink, webhookSink, withAuditSinks } from '@benchdog-ts/core'

const store = withAuditSinks(new PrismaStore(prisma), [
  webhookSink({ url: 'https://hooks.example.com/benchdog', secret: process.env.WEBHOOK_SECRET }),
  slackSink({ webhookUrl: process.env.SLACK_WEBHOOK_URL }),
  httpSink({ url: 'https://http-intake.logs.datadoghq.com/api/v2/logs', headers }),
])
```

`teamsSink` posts to Microsoft Teams. A webhook has an HMAC-SHA256 signature: a receiver checks it
with `verifyWebhookSignature`.
