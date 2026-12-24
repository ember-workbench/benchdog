# @benchdog-ts/skills

Installs the Benchdog skill for coding agents.

```bash
npm i -D @benchdog-ts/skills && npx benchdog-skills
```

It writes these files into `.claude/`:

| File                                       | What it is                                                                                                           |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `skills/benchdog/SKILL.md`                 | How to use Benchdog: flags on the server and in Ember, Authz, Observe (RUM), harness tests, and the Workbench rules. |
| `skills/benchdog-migrate/SKILL.md`         | How to plan, explain and operate a stateful data migration with Benchdog Migrate.                                    |
| `skills/benchdog-migrate-cleanup/SKILL.md` | How to remove the old side of a migration after the soak, in two pull requests.                                      |

Run the command again after an upgrade to get the new text. `--dry-run` lists what it writes.

Guide: **https://ember-workbench.dev/benchdog/guide/** · MIT
