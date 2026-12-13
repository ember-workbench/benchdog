---
'@benchdog-ts/migrate': minor
---

The Migrate compiler writes sync triggers for PostgreSQL, MySQL and SQLite when the plan has
`sync.mode: trigger` or `sync.triggerNet`. The manifest has the trigger statements and the
statements `diffForwardRows` and `diffReverseRows` for the full-table diff.
