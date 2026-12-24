# frozen_string_literal: true

require "json"
require "benchdog/migrate"

# Reads the shared vectors in spec/vectors/migrate at the repo root.
module MigrateVectors
  DIR = File.expand_path("../../../spec", __dir__)

  module_function

  def read(name)
    JSON.parse(File.read(File.join(DIR, "vectors/migrate/#{name}.json"), encoding: "UTF-8"))
  end

  def spec_version
    File.read(File.join(DIR, "MIGRATE_VERSION")).strip
  end
end

RSpec.configure do |config|
  config.disable_monkey_patching!
  config.expect_with(:rspec) { |c| c.syntax = :expect }
end
