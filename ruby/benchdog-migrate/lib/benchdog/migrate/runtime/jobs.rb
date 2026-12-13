# frozen_string_literal: true

module Benchdog
  # The job of the backfill, when the app has Sidekiq.
  module Migrate
    # The backfill on Sidekiq. Each run has a time budget. A run that did not end puts the next
    # run in the queue, so a deploy or a restart does not stop the backfill.
    #
    #   Benchdog::Migrate::BackfillJob.perform_async("split_customer_name")
    if defined?(::Sidekiq::Job)
      # See the comment above.
      class BackfillJob
        include ::Sidekiq::Job

        BUDGET_SECONDS = 50

        sidekiq_options queue: "benchdog_migrate", retry: 5

        def perform(id)
          outcome = Benchdog::Migrate.backfill_runner(id).run(budget_seconds: BUDGET_SECONDS)
          self.class.perform_async(id) if outcome == :budget
        end
      end
    end
  end
end
