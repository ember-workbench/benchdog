# frozen_string_literal: true

require_relative "lib/benchdog/migrate/version"

Gem::Specification.new do |spec|
  spec.name = "benchdog-migrate"
  spec.version = Benchdog::Migrate::VERSION
  spec.authors = ["Joe Gaudet"]
  spec.email = ["joe@joegaudet.com"]

  spec.summary = "Benchdog Migrate: the phase machine, the plan rules and the compare rules of a data migration."
  spec.homepage = "https://ember-workbench.dev/benchdog/"
  spec.license = "MIT"
  spec.required_ruby_version = ">= 3.3"

  spec.metadata["source_code_uri"] = "https://github.com/ember-workbench/benchdog/tree/main/ruby/benchdog-migrate"
  spec.metadata["bug_tracker_uri"] = "https://github.com/ember-workbench/benchdog/issues"
  spec.metadata["rubygems_mfa_required"] = "true"

  spec.files = Dir["lib/**/*.rb", "sig/**/*.rbs", "exe/*", "LICENSE", "README.md"]
  spec.bindir = "exe"
  spec.executables = ["benchdog-migrate"]
  spec.require_paths = ["lib"]
end
