# Dashboard

The dashboard lists the flags of each environment, and edits the gates. It also kills and promotes
flags, and shows the audit log. It uses only the admin API, so it works on every host.

[Try the demo](https://ember-workbench.dev/benchdog/demo/). The demo is the real dashboard and the real
admin API. Its store is in memory, in your browser. Nothing leaves the page.

## Mount it

`dashboardDir` from `@benchdog-ts/dashboard` is the folder of the built dashboard. Serve it next to
the admin API, as in the [Express](/servers/express.md) example.

### In an Ember app

An Ember app can show the dashboard as one of its pages. `@benchdog-ts/dashboard-engine` is the same
dashboard as an Ember engine. Your router mounts it, and a service of your app gives the URL of the
admin API. The [README of the package](https://github.com/ember-workbench/benchdog/tree/main/packages/dashboard-engine)
has the steps.

## What it shows

- The flags of each environment, with their gates, rules and fallthrough.
- One control for who gets a flag: Off, Targeted or Everyone. Off is the kill switch. It asks for a
  reason and writes it to the audit log.
- The promotion of a flag from one environment to the next.
- The approvals that wait in a protected environment (see [lifecycle](/operations/lifecycle.md)).
- The last use of each flag, and the stale flags.
- The [audit log](/operations/audit-log.md), and a check of its hash chain.
- The owner of each flag. You can search the flags by owner.
- The [segments](/operations/segments.md), and a rule editor that builds an expression without JSON.
- The [groups and actors](/operations/audience.md) that your app gives it.
- Where your code uses each flag, if you give it the code references.

## The sidebar

The sidebar puts the pages in four groups by job:

| Group   | Pages                                                    |
| ------- | -------------------------------------------------------- |
| Release | Flags, Segments, Audience, Approvals, Health, Migrations |
| Product | Events, Experiments                                      |
| Observe | Issues, Replays, Traces, Code, Logs, Alerts              |
| Trust   | Privacy, Consent, Data requests, Audit log, Access       |

Without the Observe routes, the sidebar shows only Release and the Audit log.

- Click a group label to open or close the group. The group of the current page stays open.
  A closed group shows the number of its pages.
- Click the sidebar button, or press ⌘B (Ctrl+B), to collapse the sidebar to its icons. Rest the
  pointer on an icon to see the name of its page.
- The browser keeps the open groups and the collapsed sidebar.
- On a phone, open the sidebar with the Menu button.
- Approvals shows the number of pending approvals. Issues shows the number of new issues: open
  issues with no status. The numbers are for the current environment.

## Code references

`benchdog refs --json` finds each flag key in your source code and prints the file and the line of
each use. In production the source code is usually not on the server, so run it at build time:

```sh
npx @benchdog-ts/cli refs --json > benchdog-refs.json
```

Then give the file to the admin API. The dashboard links each use to your editor.

```ts
import { readFile } from 'node:fs/promises'

createAdminApi({
  // ...
  references: async () => JSON.parse(await readFile('benchdog-refs.json', 'utf8')),
})
```

Without the `references` option, `GET /references` gives 404 and the dashboard does not show the
uses.
