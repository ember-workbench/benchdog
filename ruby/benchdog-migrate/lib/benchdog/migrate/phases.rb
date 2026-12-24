# frozen_string_literal: true

module Benchdog
  # The phase machine of a migration.
  module Migrate
    # The phases of a migration, in order. `rolled_back` is the second end state.
    PHASES = %w[
      planned expanded dual_writing backfilling backfilled verifying reads_ramping cut_over
      soaking cleanup_merged contracted closed
    ].freeze

    STATUSES = %w[active paused failed].freeze

    ALL_PHASES = [*PHASES, "rolled_back"].freeze
    TERMINAL = %w[closed rolled_back].freeze
    ACTIONS = %w[advance retreat rollback pause resume fail retry].freeze

    # The gates of each forward edge, by the phase that the edge enters.
    GATES = {
      "expanded" => %w[expand_applied],
      "dual_writing" => %w[writers_ready],
      "backfilling" => %w[writers_ready old_builds_drained],
      "backfilled" => %w[jobs_succeeded],
      "verifying" => %w[backfill_finalized],
      "reads_ramping" => %w[invariants_passed offline_mismatches full_diff_passed shadow_mismatches],
      "cut_over" => %w[reads_at_100],
      "soaking" => %w[reverse_verify_running],
      "cleanup_merged" => %w[soak_elapsed reverse_mismatches reference_scan_clean cleanup_deployed],
      "contracted" => %w[drop_applied],
      "closed" => %w[flag_archived scaffolding_removed]
    }.each_value(&:freeze).freeze

    # The forward edges that do not change what the app reads or writes. Automation can take them.
    AUTOMATION_OK = %w[backfilled soaking contracted closed].freeze

    # The forward edges that need the approval of a second person.
    APPROVAL = %w[cut_over cleanup_merged].freeze

    # The edges back. A person or automation can take them, in each status.
    RETREATS = {
      "reads_ramping" => %w[verifying],
      "cut_over" => %w[verifying],
      "soaking" => %w[verifying],
      "verifying" => %w[backfilling],
      "backfilled" => %w[backfilling]
    }.each_value(&:freeze).freeze

    # The phases that a person can roll back from: the app still reads the old side.
    ROLLBACK_FROM = %w[planned expanded dual_writing backfilling backfilled verifying].freeze

    module_function

    # The phase after `phase`, or nil at the end.
    def next_phase(phase)
      index = PHASES.index(phase)
      index.nil? ? nil : PHASES[index + 1]
    end

    def refuse(code)
      { "ok" => false, "code" => code }
    end

    def accept(phase, status)
      { "ok" => true, "phase" => phase, "status" => status }
    end

    # The phase machine. It is pure: the caller reads the facts and writes the result.
    #
    # A person moves a migration forward. Automation takes only the edges that do not change
    # what the app reads or writes, and the edges back.
    def transition(state, request, policy)
      phase = state["phase"]
      status = state["status"]
      action = request["action"]
      return refuse("unknown_phase") unless ALL_PHASES.include?(phase) && STATUSES.include?(status)
      return refuse("unknown_action") unless ACTIONS.include?(action)
      return refuse("terminal") if TERMINAL.include?(phase)

      case action
      when "advance" then advance(state, request, policy)
      when "retreat" then retreat(state, request)
      when "rollback" then rollback(state, request)
      else change_status(state, request)
      end
    end

    def person?(request)
      request.dig("actor", "kind") == "person"
    end

    def advance(state, request, policy)
      to = request["to"]
      return refuse("unknown_phase") unless ALL_PHASES.include?(to)
      return refuse("not_next") unless next_phase(state["phase"]) == to
      return refuse("not_active") unless state["status"] == "active"
      return refuse("person_required") unless person?(request) || AUTOMATION_OK.include?(to)

      facts = request["facts"] || {}
      missing = GATES.fetch(to).reject { |gate| gate_open?(gate, facts, policy) }
      return { "ok" => false, "code" => "gate_failed", "missing" => missing } unless missing.empty?

      approval_error(to, request) || accept(to, "active")
    end

    def approval_error(to, request)
      return nil unless APPROVAL.include?(to)

      approval = request["approval"]
      return refuse("approval_required") unless approval
      return refuse("self_approval") if approval["by"] == request.dig("actor", "id")

      nil
    end

    def retreat(state, request)
      to = request["to"]
      return refuse("unknown_phase") unless ALL_PHASES.include?(to)
      return refuse("no_edge") unless RETREATS.fetch(state["phase"], []).include?(to)

      accept(to, state["status"])
    end

    def rollback(state, request)
      return refuse("no_edge") unless ROLLBACK_FROM.include?(state["phase"])
      return refuse("person_required") unless person?(request)

      accept("rolled_back", "active")
    end

    # The actions `pause`, `fail`, `resume` and `retry`. They change only the status.
    def change_status(state, request)
      phase = state["phase"]
      status = state["status"]
      case request["action"]
      when "pause" then status == "active" ? accept(phase, "paused") : refuse("bad_status")
      when "fail" then status == "failed" ? refuse("bad_status") : accept(phase, "failed")
      else
        return refuse("bad_status") unless status == (request["action"] == "resume" ? "paused" : "failed")
        return refuse("person_required") unless person?(request)

        accept(phase, "active")
      end
    end
  end
end
