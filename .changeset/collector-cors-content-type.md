---
'@benchdog-ts/observe': patch
'@benchdog-ts/cli': patch
---

`benchdog collector-config --cors <origin>` now allows the `content-type` header. The RUM SDK sends
`content-type: application/json`, so before this change the browser blocked each RUM record that
went to a Collector on another origin. Write the Collector config again and deploy it.
