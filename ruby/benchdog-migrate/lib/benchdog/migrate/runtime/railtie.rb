# frozen_string_literal: true

module Benchdog
  module Migrate
    # The Rails integration: it loads the manifests, adds the dual-write hooks and starts the
    # heartbeat of the writer rows.
    class Railtie < ::Rails::Railtie
      initializer "benchdog_migrate.configure" do |app|
        Benchdog::Migrate.configure do |config|
          config.manifest_dir ||= app.root.join("benchdog/migrate").to_s
          config.logger ||= ::Rails.logger
          config.service = app.class.module_parent_name.to_s.downcase if config.service == "app"
        end
      end

      rake_tasks do
        namespace :benchdog do
          namespace :migrate do
            desc "Run the pre-deploy migrations: each pending migration that is not post-deploy"
            task pre: :environment do
              Benchdog::Migrate::Deploy.run("pre")
            end

            desc "Run the post-deploy migrations: each pending migration"
            task post: :environment do
              Benchdog::Migrate::Deploy.run("post")
            end
          end
        end
      end

      config.to_prepare do
        Benchdog::Migrate.runtime.load_manifests
        Benchdog::Migrate.runtime.install_models
      end

      config.after_initialize do
        Benchdog::Migrate.runtime.start_heartbeat unless ENV["BENCHDOG_MIGRATE_HEARTBEAT"] == "0"
      end
    end
  end
end
