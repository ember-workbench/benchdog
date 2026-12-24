# frozen_string_literal: true

module Benchdog
  # What each store can do.
  module Migrate
    SQL_THROTTLE = %w[replication_lag lock_waits load observe_guard fixed].freeze

    module_function

    def capability(flags, soft_delete_window_days, throttle)
      {
        "transactionalDdl" => flags.include?(:transactional_ddl),
        "triggerSync" => flags.include?(:trigger_sync),
        "serverSideTransform" => flags.include?(:server_side_transform),
        "partialBatchSuccess" => flags.include?(:partial_batch_success),
        "asyncApply" => flags.include?(:async_apply),
        "softDeleteWindowDays" => soft_delete_window_days,
        "throttle" => throttle.dup.freeze
      }.freeze
    end

    # What each store can do. The plan validator refuses a plan that asks for more.
    CAPABILITIES = {
      "postgres" => capability(%i[transactional_ddl trigger_sync server_side_transform], 0, SQL_THROTTLE),
      "mysql" => capability(%i[trigger_sync server_side_transform], 0, SQL_THROTTLE),
      "sqlite" => capability(%i[transactional_ddl trigger_sync server_side_transform], 0,
                             %w[observe_guard fixed]),
      "redis" => capability([], 0, %w[observe_guard fixed]),
      "salesforce" => capability(%i[trigger_sync partial_batch_success async_apply], 15,
                                 %w[api_allocation observe_guard fixed])
    }.freeze
  end
end
