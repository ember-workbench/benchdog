---
'@benchdog-ts/migrate': minor
---

The Migrate compiler writes plans with two tables: `move_field` and `table_rewrite`, for Rails
and for the SQL migrators. The manifest has `target.link` and `target.aliases`. The statements
`deleteTarget`, `deleteSource`, `orphans`, `orphanKeys` and `deleteOrphans` are for a table
rewrite.
