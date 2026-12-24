# frozen_string_literal: true

# The runtime of Benchdog Migrate for ActiveRecord. The core (`require "benchdog/migrate"`) has
# no dependencies. This file needs ActiveRecord:
#
#   require "benchdog/migrate/rails"
require "active_record"
require_relative "../migrate"
require_relative "runtime/manifest"
require_relative "runtime/db"
require_relative "runtime/ledger"
require_relative "runtime/runtime"
require_relative "runtime/model"
require_relative "runtime/backfill"
require_relative "runtime/verify"
require_relative "runtime/control"
require_relative "runtime/api"
require_relative "runtime/deploy"
require_relative "runtime/admin_api"
require_relative "runtime/cli"
require_relative "runtime/jobs"
require_relative "runtime/railtie" if defined?(Rails::Railtie)
