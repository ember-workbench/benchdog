# frozen_string_literal: true

require_relative "../benchdog/lib/benchdog/version"

Gem::Specification.new do |spec|
  spec.name = "benchdog-otel"
  spec.version = Benchdog::VERSION
  spec.authors = ["Joe Gaudet"]
  spec.email = ["joe@joegaudet.com"]

  spec.summary = "A thin Benchdog layer on the OpenTelemetry Ruby SDK: OTLP export with redaction, " \
                 "flag checks on spans, log tags, CORS headers, job context, code origin and exception issues."
  spec.homepage = "https://ember-workbench.dev/benchdog/"
  spec.license = "MIT"
  spec.required_ruby_version = ">= 3.3"

  spec.metadata["source_code_uri"] = "https://github.com/ember-workbench/benchdog/tree/main/ruby/benchdog-otel"
  spec.metadata["bug_tracker_uri"] = "https://github.com/ember-workbench/benchdog/issues"
  spec.metadata["rubygems_mfa_required"] = "true"

  spec.files = Dir["lib/**/*.rb", "sig/**/*.rbs", "LICENSE", "README.md"]
  spec.require_paths = ["lib"]

  spec.add_dependency "benchdog", Benchdog::VERSION
  spec.add_dependency "opentelemetry-exporter-otlp", "~> 0.30"
  spec.add_dependency "opentelemetry-exporter-otlp-logs", "~> 0.7"
  spec.add_dependency "opentelemetry-logs-sdk", "~> 0.8"
  spec.add_dependency "opentelemetry-sdk", "~> 1.8"
end
