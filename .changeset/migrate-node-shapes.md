---
'@benchdog-ts/migrate-node': minor
---

The Node runtime of Benchdog Migrate runs three more shapes. A `move_field` plan and a
`table_rewrite` plan use `dualWrite` for a write to each table, and `dualDelete` sends a delete
to the other table and keeps a tombstone. The full diff counts the target rows that have no
source row. A `cross_store` plan moves Redis hashes to a SQL table: give `ioredisStore(client)`
or `nodeRedisStore(client)` to the runtime. The backfill scans the prefix, the full diff compares
each row with its hash, and after the cut over an outbox and `relayOutbox` send each write to
Redis. `benchdog-migrate purge-source <id>` removes the Redis keys after the contract.
