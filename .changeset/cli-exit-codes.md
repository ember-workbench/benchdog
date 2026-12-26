---
'@benchdog-ts/cli': patch
---

An error and an unknown command exit with 2 and one line on stderr. The exit code 1 is now only the answer of a check: a broken audit chain, an unused flag, a lint finding or an API error of `benchdog code`. `events codegen` escapes the event names and the descriptions, and refuses two events that have one class name. `audit-verify` encodes the name of the environment.
