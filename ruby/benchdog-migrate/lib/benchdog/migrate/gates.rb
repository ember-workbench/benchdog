# frozen_string_literal: true

module Benchdog
  # The gates of the phase machine.
  module Migrate
    # The gates that are open when one fact is `true`.
    TRUE_FACTS = {
      "expand_applied" => "expandApplied",
      "old_builds_drained" => "oldBuildsDrained",
      "invariants_passed" => "invariantsPassed",
      "reverse_verify_running" => "reverseVerifyRunning",
      "cleanup_deployed" => "cleanupDeployed",
      "drop_applied" => "dropApplied",
      "flag_archived" => "flagArchived",
      "scaffolding_removed" => "scaffoldingRemoved"
    }.freeze

    # The gates that are open when one fact is a given number.
    EXACT_FACTS = {
      "backfill_finalized" => ["rowsRemaining", 0],
      "reads_at_100" => ["readPercent", 100],
      "reverse_mismatches" => ["reverseMismatches", 0],
      "reference_scan_clean" => ["referenceCount", 0]
    }.freeze

    module_function

    def number?(value)
      value.is_a?(Numeric)
    end

    # True when each unit of work is done, and there is one unit or more.
    def all_done?(counts, total_key, done_key)
      return false unless counts.is_a?(Hash)

      total = counts[total_key]
      number?(total) && total >= 1 && counts[done_key] == total
    end

    def shadow_open?(facts, policy)
      return true unless policy["shadowReads"]

      shadow = facts["shadow"]
      return false unless shadow.is_a?(Hash)

      compared = shadow["compared"]
      mismatches = shadow["mismatches"]
      return false if !number?(compared) || compared < policy["minSamples"]
      return true if compared.zero?

      number?(mismatches) && mismatches.fdiv(compared) <= policy["shadowRate"]
    end

    # The gates that compare a fact with the policy.
    def policy_gate_open?(gate, facts, policy)
      case gate
      when "writers_ready" then all_done?(facts["writers"], "registered", "ready")
      when "jobs_succeeded" then all_done?(facts["jobs"], "total", "succeeded")
      when "offline_mismatches"
        number?(facts["offlineMismatches"]) && facts["offlineMismatches"] <= policy["offlineBudget"]
      when "full_diff_passed" then !policy["fullDiff"] || facts["fullDiffPassed"] == true
      when "shadow_mismatches" then shadow_open?(facts, policy)
      when "soak_elapsed"
        number?(facts["soakHoursElapsed"]) && facts["soakHoursElapsed"] >= policy["soakHours"]
      else false
      end
    end

    # True when the facts open the gate. A fact that is not there closes it.
    def gate_open?(gate, facts, policy)
      return facts[TRUE_FACTS.fetch(gate)] == true if TRUE_FACTS.key?(gate)

      if EXACT_FACTS.key?(gate)
        key, want = EXACT_FACTS.fetch(gate)
        return number?(facts[key]) && facts[key] == want
      end
      policy_gate_open?(gate, facts, policy)
    end
  end
end
