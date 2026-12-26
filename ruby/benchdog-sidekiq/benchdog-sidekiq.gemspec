# frozen_string_literal: true

require_relative "../benchdog/lib/benchdog/version"

Gem::Specification.new do |spec|
  spec.name = "benchdog-sidekiq"
  spec.version = Benchdog::VERSION
  spec.authors = ["Joe Gaudet"]
  spec.email = ["joe@joegaudet.com"]

  spec.summary = "Benchdog Authz for Sidekiq: the principal in the job payload, and a check in a server middleware."
  spec.homepage = "https://ember-workbench.dev/benchdog/"
  spec.license = "MIT"
  spec.required_ruby_version = ">= 3.3"

  spec.metadata["source_code_uri"] = "https://github.com/ember-workbench/benchdog/tree/main/ruby/benchdog-sidekiq"
  spec.metadata["bug_tracker_uri"] = "https://github.com/ember-workbench/benchdog/issues"
  spec.metadata["rubygems_mfa_required"] = "true"

  spec.files = Dir["lib/**/*.rb", "sig/**/*.rbs", "LICENSE", "README.md"]
  spec.require_paths = ["lib"]

  spec.add_dependency "benchdog-authz", Benchdog::VERSION
  spec.add_dependency "sidekiq", ">= 7.0"
end
