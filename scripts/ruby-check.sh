#!/bin/sh
# The Ruby gate. `pnpm ruby:check` and CI both run this file. It needs `bundle install` in each
# gem directory and `pnpm install` at the root (for the contract runs).
set -eu
root="$(cd "$(dirname "$0")/.." && pwd)"
for gem in benchdog benchdog-rails benchdog-flipper benchdog-otel benchdog-authz benchdog-sidekiq benchdog-migrate; do
  echo "== ruby/$gem"
  (cd "$root/ruby/$gem" && bundle exec rubocop && bundle exec steep check && bundle exec rspec)
done
# The Rails test app. It uses the RuboCop of ruby/benchdog-rails.
echo "== test-apps/rails"
(cd "$root/test-apps/rails" && BUNDLE_GEMFILE="$root/ruby/benchdog-rails/Gemfile" bundle exec rubocop)
# The admin API contract (packages/api-tests) against the Ruby hosts.
cd "$root"
BENCHDOG_RUBY_CONTRACT=1 pnpm exec vitest run packages/api-tests/tests/ruby-
