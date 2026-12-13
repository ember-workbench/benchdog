---
'@benchdog-ts/migrate': minor
'@benchdog-ts/cli': minor
---

The Migrate compiler writes Django migrations: the expand and the contract migration of a
same-table plan, with the ledger guard. `benchdog migrate compile` reads the migrations of the
Django app and takes the next number. Add `benchdog migrate lint`: a data change in the
migration chain is an error, a schema change with a data change in one migration is an error,
and a removal or a rename that is not a post-deploy migration is an error. It checks that
strong_migrations (Rails) or django-migration-linter (Django) is in the app.
