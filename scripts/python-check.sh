#!/bin/sh
# The Python gate. `pnpm python:check` and CI both run this file. The last step runs the HTTP
# contracts (Vitest: the admin API and the authz hosts) against the Python hosts, so it needs
# `pnpm install` and `pnpm build` first.
set -eu
root="$(cd "$(dirname "$0")/.." && pwd)"
for package in benchdog benchdog-authz benchdog-migrate benchdog-django benchdog-fastapi benchdog-flask benchdog-celery benchdog-otel; do
  cd "$root/python/$package"
  uv run ruff check
  uv run ruff format --check
  uv run mypy
  uv run pytest
done
# The Python files that are not in a package (ruff.toml): the vector tools and the Django test app.
cd "$root"
uv run --project python/benchdog ruff check
pnpm --dir "$root/test-apps/django" test
