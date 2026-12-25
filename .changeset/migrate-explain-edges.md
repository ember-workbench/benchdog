---
'@benchdog-ts/migrate': patch
---

The explainer gives a record for more statements and calls of a migration file. It lost a statement after a string with an escaped quote, after a comment with a quote, after a routine with a `;` in its body, and between two marks of the runner. It left out each Django operation that it does not know, each operation outside the first `operations = [...]`, and some Kysely calls. It does not call a statement safe when a name hides the risk: a temporary table stays temporary only until its removal. The lint rules also read SQL in lowercase, in the strings that are SQL. The expand and the contract migration of one compile have two versions.
