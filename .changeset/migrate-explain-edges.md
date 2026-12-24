---
'@benchdog-ts/migrate': patch
---

The explainer gives a record for each statement and each call of a migration file. It lost a statement after a string with an escaped quote, after a comment with a quote, and between two marks of the runner, and it left out the Django operations and the Kysely calls that it does not know. It does not call a statement safe when a name hides the risk. The lint rules read SQL in lowercase. The expand and the contract migration of one compile have two versions.
