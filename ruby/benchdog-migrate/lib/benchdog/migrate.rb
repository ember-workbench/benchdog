# frozen_string_literal: true

require_relative "migrate/version"
require_relative "migrate/errors"
require_relative "migrate/gates"
require_relative "migrate/phases"
require_relative "migrate/behaviour"
require_relative "migrate/capabilities"
require_relative "migrate/plan"
require_relative "migrate/backfill"
require_relative "migrate/compare"

module Benchdog
  # The core of Benchdog Migrate. It is pure: the caller reads the facts and writes the results.
  # Each value is a hash with string keys, in the shape of the vectors in spec/vectors/migrate.
  module Migrate
    # The version of spec/MIGRATE_VERSION that this gem follows. The TypeScript core has the
    # same constant.
    SPEC_VERSION = "1"
  end
end

# In a Rails app, Bundler loads this file. The runtime for ActiveRecord comes with it.
require_relative "migrate/rails" if defined?(Rails::Railtie)
