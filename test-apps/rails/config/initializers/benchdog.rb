# frozen_string_literal: true

# The contract fixture comes from BENCHDOG_CONTRACT_FIXTURE (see contract/server.rb).
require_relative "../../../../ruby/benchdog/spec/contract/fixture"

Benchdog::Rails.configure do |config|
  options = ContractFixture.options(Benchdog::Rails::ActiveRecordStore.new)
  options.each { |name, value| config.public_send(:"#{name}=", value) }
  config.dashboard_dir = File.expand_path("../../../../packages/dashboard/dist", __dir__)
end
