# frozen_string_literal: true

require "json"

module Benchdog
  # Benchdog for Rails. Configure it in an initializer:
  #
  #   Benchdog::Rails.configure do |config|
  #     config.store = Benchdog::Rails::ActiveRecordStore.new
  #     config.environments = [{ name: "staging", promotes_to: "production" }, { name: "production" }]
  #     config.authenticate = ->(env) { ... }
  #     config.role_for = ->(user, environment) { "admin" }
  #   end
  module Rails
    # The options of Benchdog::AdminApi, and:
    # - environment: the environment of the client in this app. Default: Rails.env.
    # - dashboard_dir: the built dashboard (the dist/ directory of @benchdog-ts/dashboard).
    class Configuration
      API_OPTIONS = %i[store environments authenticate role_for actor_for cron_secret references groups audience].freeze

      attr_accessor(*API_OPTIONS, :environment, :dashboard_dir)

      def api_options = API_OPTIONS.to_h { |name| [name, public_send(name)] }.compact
    end

    class << self
      attr_reader :admin_api

      def config = @config ||= Configuration.new

      def configure
        yield config
        @admin_api = Benchdog::AdminApi.new(**config.api_options)
      end

      NO_MIGRATE = lambda do |_env|
        body = { "type" => "about:blank", "title" => "This app does not have Benchdog Migrate", "status" => 404,
                 "code" => "NOT_FOUND" }
        [404, { "content-type" => "application/problem+json" }, [JSON.generate(body)]]
      end

      # The admin API of Benchdog Migrate (the benchdog-migrate gem), with the sign-in and the
      # roles of this configuration. It answers 404 when the app does not have the gem.
      def migrate_api
        return NO_MIGRATE unless Object.const_defined?("Benchdog::Migrate::AdminApi")

        Object.const_get("Benchdog::Migrate::AdminApi").for_rails
      end

      # A new client with a snapshot of the app's environment.
      def client
        Benchdog::Client.new(store: config.store, environment: config.environment || ::Rails.env.to_s,
                             groups: config.groups.to_h)
      end
    end
  end
end
