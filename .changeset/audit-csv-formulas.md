---
'@benchdog-ts/core': patch
'@benchdog-ts/admin-api': patch
'@benchdog-ts/dashboard': patch
'@benchdog-ts/dashboard-engine': patch
---

The CSV export of the audit log no longer lets a spreadsheet run a text as a formula. A text that starts with `=`, `+`, `-`, `@`, a tab or a carriage return gets a `'` before it. `csvCell` from `@benchdog-ts/core` makes one such cell.
