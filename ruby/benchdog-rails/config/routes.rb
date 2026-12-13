# frozen_string_literal: true

Benchdog::Rails::Engine.routes.draw do
  # The admin API of Benchdog Migrate, when the app has the benchdog-migrate gem.
  mount ->(env) { Benchdog::Rails.migrate_api.call(env) }, at: "/api/migrate"
  mount ->(env) { Benchdog::Rails.admin_api.call(env) }, at: "/api"
  mount Benchdog::Rails::Dashboard.new, at: "/"
end
