# frozen_string_literal: true

require_relative "../benchdog/lib/benchdog/version"

Gem::Specification.new do |spec|
  spec.name = "benchdog-flipper"
  spec.version = Benchdog::VERSION
  spec.authors = ["Joe Gaudet"]
  spec.email = ["joe@joegaudet.com"]

  spec.summary = "Benchdog on Flipper data: a Flipper backend, an importer, and the Flipper HTTP API."
  spec.homepage = "https://ember-workbench.dev/benchdog/"
  spec.license = "MIT"
  spec.required_ruby_version = ">= 3.3"

  spec.metadata["source_code_uri"] = "https://github.com/ember-workbench/benchdog/tree/main/ruby/benchdog-flipper"
  spec.metadata["bug_tracker_uri"] = "https://github.com/ember-workbench/benchdog/issues"
  spec.metadata["rubygems_mfa_required"] = "true"

  spec.files = Dir["lib/**/*.rb", "sig/**/*.rbs", "LICENSE", "README.md"]
  spec.require_paths = ["lib"]

  spec.add_dependency "benchdog", Benchdog::VERSION
  spec.add_dependency "flipper", "~> 1.3"
end
