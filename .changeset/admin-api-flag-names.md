---
'@benchdog-ts/admin-api': patch
---

A flag name such as `constructor`, `toString` or `__proto__` gives the same answer as each other flag that is not there. Before, the admin API read such a name from `Object.prototype`: `GET /environments/production/flags/constructor` gave 200, and `POST .../flags/constructor/kill` gave 200 and wrote a flag with the key `undefined`. The checks of a prerequisite, a guard, a metric sample and an experiment accepted such a name too, and `GET /observe/exposures` failed for a flag with such a name. A flag that has the key `constructor` works as before.
