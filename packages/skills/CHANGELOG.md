# @benchdog-ts/skills

## 0.10.1

No changes in this release.

## 0.10.0

No changes in this release.

## 0.9.0

### Minor Changes

- 2170644: Add two skills for Benchdog Migrate. `benchdog-migrate` shows how to write a plan, check it,
  compile it and operate the migration. `benchdog-migrate-cleanup` removes the old side after
  the soak, in two pull requests. The agent writes the plan, and the compiler writes the SQL.

## 0.8.0

No changes in this release.

## 0.7.0

### Minor Changes

- b76ec37: Add `@benchdog-ts/skills`. Its `benchdog-skills` command installs the `benchdog` skill into the `.claude/` directory of a repo. The skill tells a coding agent how to use Benchdog flags, Authz, Observe and the test support, and the Workbench rules.
