# frozen_string_literal: true

require "benchdog/rails/authz"

# The fixture is an app class, so it loads after the initializers.
Rails.application.config.after_initialize do
  Benchdog::Rails::Authz.configure do |config|
    config.authz = AuthzContractFixture.authz
    config.principal = ->(controller) { AuthzContractFixture.principal(controller.request.authorization) }
    config.context = ->(controller) { AuthzContractFixture.context(controller.request.headers["X-Freeze"]) }
  end
end
