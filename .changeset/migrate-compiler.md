---
'@benchdog-ts/migrate': minor
'@benchdog-ts/cli': minor
---

Add the Migrate compiler (`@benchdog-ts/migrate/compiler`) and the commands
`benchdog migrate init`, `benchdog migrate compile` and `benchdog migrate check`. The compiler
checks a plan, parses its expressions with a closed grammar, and writes the Rails migrations,
the manifest and the cleanup checklist of a same-table plan on PostgreSQL.
