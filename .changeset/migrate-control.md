---
'@benchdog-ts/migrate': minor
---

Add the types of the Migrate admin API (`MigrationSummary`, `MigrationDetail`, `MigrationAction`)
and its schema. The events of the ledger have the actions `request` and `withdraw`: the approval
of the cut over and the cleanup by a second person.
