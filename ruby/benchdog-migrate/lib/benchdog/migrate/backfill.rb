# frozen_string_literal: true

module Benchdog
  # The decisions of the backfill runner.
  module Migrate
    # The throttles that make the runner wait: the name, the signal, the limit, and the
    # comparison that is true when the signal is over the limit.
    WAIT_CHECKS = [
      ["replication_lag", "replicationLagMs", "replicationLagMs", :>],
      ["lock_waits", "lockWaits", "lockWaits", :>],
      ["load", "load", "load", :>],
      ["api_allocation", "apiRemaining", "apiRemaining", :<]
    ].freeze

    module_function

    # What the backfill runner does next: run a batch, wait, or pause. It is pure. The runner
    # reads the signals and calls it before each batch.
    #
    # A signal that is not there does not stop the run.
    def next_batch(job, config, signals)
      throttle = config["throttle"]
      if throttle.include?("observe_guard") && signals["observeGuard"] == "harm"
        return { "action" => "pause", "reason" => "observe_guard" }
      end

      reason = wait_reason(config, signals)
      return { "action" => "wait", "reason" => reason, "sleepMs" => config["backoffMs"] } if reason

      { "action" => "run", "batchSize" => batch_size(job["batchSize"], config, signals["lastBatchMs"]),
        "sleepMs" => throttle.include?("fixed") ? config["sleepMs"] : 0 }
    end

    # The first throttle of the plan that has a signal over its limit, or nil.
    def wait_reason(config, signals)
      WAIT_CHECKS.each do |name, signal, limit, operator|
        value = signals[signal]
        next if value.nil? || !config["throttle"].include?(name)
        return name if value.public_send(operator, config["limits"][limit])
      end
      nil
    end

    # Half the size after a slow batch. One and a half times the size after a fast batch.
    def batch_size(size, config, last)
      return size if last.nil?

      target = config["targetBatchMs"]
      if last > target
        [config["minBatch"], (size / 2).floor].max
      elsif last * 2 < target
        [config["maxBatch"], (size * 3 / 2).floor].min
      else
        size
      end
    end
  end
end
