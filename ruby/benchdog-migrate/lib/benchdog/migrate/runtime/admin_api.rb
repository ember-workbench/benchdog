# frozen_string_literal: true

require "json"
require "uri"

module Benchdog
  module Migrate
    # The admin API of Benchdog Migrate, as a plain Rack app. The dashboard uses it. The Rails
    # engine of Benchdog mounts it at /benchdog/api/migrate when the app has this gem.
    #
    #   Benchdog::Migrate::AdminApi.new(authenticate:, role_for:, environment: "production")
    #
    # - authenticate: ->(rack_env) { { "id" => ..., "name" => ... } or nil }.
    # - role_for: ->(user, environment) { "viewer", "editor", "approver", "admin" or nil }.
    # - environment: the environment of this app, for role_for.
    # - enqueue: ->(id) { ... } starts the backfill on the job system of the host.
    #
    # A viewer reads. An editor operates. An approver approves the request of a different
    # person, for the cut over and the cleanup.
    class AdminApi
      RANK = { "viewer" => 1, "editor" => 2, "approver" => 3, "admin" => 4 }.freeze
      ACTIONS = %w[advance retreat rollback pause resume retry ramp request withdraw approve verify backfill].freeze
      ROLES = Hash.new("editor").merge("approve" => "approver").freeze

      # An error with an HTTP status and a code (application/problem+json).
      class Problem < StandardError
        attr_reader :status, :code, :extra

        def initialize(status, code, message, extra = {})
          super(message)
          @status = status
          @code = code
          @extra = extra
        end
      end

      # The API of a Rails app that has the benchdog-rails engine.
      def self.for_rails
        @for_rails ||= begin
          config = Benchdog::Rails.config
          new(authenticate: config.authenticate, role_for: config.role_for,
              environment: config.environment || ::Rails.env.to_s,
              enqueue: defined?(BackfillJob) ? ->(id) { BackfillJob.perform_async(id) } : nil)
        end
      end

      def initialize(authenticate:, role_for:, environment: "production", runtime: nil, enqueue: nil)
        @authenticate = authenticate
        @role_for = role_for
        @environment = environment
        @runtime = runtime
        @enqueue = enqueue
      end

      def call(env)
        user = signed_in(env)
        path = env["PATH_INFO"].to_s.sub(%r{/\z}, "")
        case [env["REQUEST_METHOD"], path]
        in ["GET", "/migrations"] then need(user, "viewer") && json("migrations" => summaries)
        in ["GET", %r{\A/migrations/([^/]+)\z}] then need(user,
                                                          "viewer") && json(detail(control(::Regexp.last_match(1)),
                                                                                   user))
        in ["POST", %r{\A/migrations/([^/]+)/actions\z}] then act(control(::Regexp.last_match(1)), user, body(env))
        else raise Problem.new(404, "NOT_FOUND", "No route for #{env['REQUEST_METHOD']} #{path}")
        end
      rescue Problem => e
        problem(e)
      rescue Refused => e
        problem(Problem.new(409, "REFUSED", e.message, "refusal" => e.code, "missing" => e.missing))
      rescue Error => e
        problem(Problem.new(422, "INVALID", e.message))
      end

      private

      def runtime = @runtime || Migrate.runtime

      def json(body, status = 200)
        [status, { "content-type" => "application/json" }, [JSON.generate(body)]]
      end

      def problem(error)
        body = { "type" => "about:blank", "title" => error.message, "status" => error.status,
                 "code" => error.code }.merge(error.extra)
        [error.status, { "content-type" => "application/problem+json" }, [JSON.generate(body)]]
      end

      def signed_in(env)
        user = @authenticate.call(env)
        raise Problem.new(401, "UNAUTHENTICATED", "Sign in first") unless user

        user.transform_keys(&:to_s)
      end

      def role(user) = @role_for.call(user, @environment)&.to_s

      def can?(user, wanted)
        actual = role(user)
        !actual.nil? && RANK.fetch(actual, 0) >= RANK.fetch(wanted)
      end

      def need(user, wanted)
        can?(user, wanted) or raise Problem.new(403, "FORBIDDEN", "This needs the #{wanted} role in #{@environment}")
      end

      def body(env)
        text = env["rack.input"]&.read.to_s
        data = text.empty? ? {} : JSON.parse(text)
        raise Problem.new(422, "INVALID", "The body is a JSON object") unless data.is_a?(Hash)

        data
      rescue JSON::ParserError
        raise Problem.new(422, "INVALID", "The body is not JSON")
      end

      def control(id)
        id = URI.decode_uri_component(id)
        manifest = runtime.manifests[id] or raise Problem.new(404, "NOT_FOUND", "No migration \"#{id}\"")
        control = Control.new(runtime, manifest)
        runtime.ledger.find(id) or raise Problem.new(404, "NOT_FOUND", "The migration \"#{id}\" is not in the ledger")
        control
      end

      def summaries
        runtime.ledger.all.filter_map do |row|
          manifest = runtime.manifests[row["id"]]
          manifest && summary(Control.new(runtime, manifest), row)
        end
      end

      def time(value) = value && Ledger.time(value).iso8601(3)

      def summary(control, row, facts = control.facts(row))
        manifest = control.manifest
        to = Migrate.next_phase(row["phase"])
        to = nil if TERMINAL.include?(row["phase"])
        gates = if to
                  GATES.fetch(to).map do |gate|
                    { "name" => gate, "open" => Migrate.gate_open?(gate, facts, manifest.policy) }
                  end
                else
                  []
                end
        job = runtime.ledger.job(manifest.id, "backfill")
        request = control.pending_request(row)
        {
          "id" => manifest.id, "phase" => row["phase"], "status" => row["status"],
          "readPercent" => row["read_percent"].to_i, "owner" => manifest.owner, "deadline" => manifest.deadline,
          "flag" => manifest.flag, "shape" => manifest.shape, "table" => manifest.table,
          "phaseEnteredAt" => time(row["phase_entered_at"]), "next" => to, "gates" => gates,
          "needsApproval" => APPROVAL.include?(to),
          "pendingRequest" => request && { "by" => request["actor_id"], "to" => request["to_phase"],
                                           "at" => time(request["at"]), "reason" => request["reason"] },
          "backfill" => job && { "status" => job["status"], "rowsDone" => job["rows_done"].to_i,
                                 "rowsTotal" => job["rows_total"]&.to_i, "throttleReason" => job["throttle_reason"] }
        }
      end

      def detail(control, user)
        row = control.row
        manifest = control.manifest
        facts = control.facts(row)
        ledger = runtime.ledger
        summary(control, row, facts).merge(
          "planHash" => manifest.plan_hash,
          "source" => { "table" => manifest.table, "columns" => manifest.source_columns },
          "target" => { "table" => manifest.data.fetch("target").fetch("table"), "columns" => manifest.target_columns },
          "policy" => manifest.policy, "ramp" => manifest.data.fetch("ramp"), "facts" => facts,
          "behaviour" => behaviour(manifest, row),
          "retreats" => RETREATS.fetch(row["phase"], []),
          "canRollback" => ROLLBACK_FROM.include?(row["phase"]),
          "jobs" => ledger.jobs(manifest.id, "backfill").last(10).map { |job| job_json(job) },
          "checks" => ledger.checks(manifest.id, 20).map { |check| check_json(check) },
          "events" => ledger.events(manifest.id).map { |event| event_json(event) },
          "auditValid" => ledger.events_valid?(manifest.id),
          "permissions" => { "operate" => can?(user, "editor"), "approve" => can?(user, "approver") }
        )
      end

      def behaviour(manifest, row)
        variant = runtime.variant(manifest, runtime.fresh_state(manifest.id), nil)
        Migrate.behaviour(row["phase"], row["status"], variant)
      end

      def job_json(job)
        { "id" => job["id"].to_i, "status" => job["status"], "rowsDone" => job["rows_done"].to_i,
          "rowsTotal" => job["rows_total"]&.to_i, "batchSize" => job["batch_size"].to_i,
          "attempts" => job["attempts"].to_i, "throttleReason" => job["throttle_reason"],
          "lastError" => job["last_error"], "startedAt" => time(job["started_at"]),
          "finishedAt" => time(job["finished_at"]) }
      end

      def check_json(check)
        { "kind" => check["kind"], "direction" => check["direction"], "name" => check["name"],
          "rowsCompared" => check["rows_compared"].to_i, "mismatches" => check["mismatches"].to_i,
          "sampleKeys" => JSON.parse(check["sample_keys"] || "[]"), "ranAt" => time(check["ran_at"]) }
      end

      def event_json(event)
        { "action" => event["action"], "fromPhase" => event["from_phase"], "toPhase" => event["to_phase"],
          "fromStatus" => event["from_status"], "toStatus" => event["to_status"],
          "actorKind" => event["actor_kind"], "actorId" => event["actor_id"],
          "approvedBy" => event["approved_by"], "reason" => event["reason"], "at" => time(event["at"]) }
      end

      def reason(input)
        value = input["reason"]
        return value if value.is_a?(String) && !value.strip.empty? && value.length <= 1000

        raise Problem.new(422, "INVALID", "A reason (1 to 1000 characters) is required")
      end

      def act(control, user, input)
        action = input["action"]
        raise Problem.new(422, "INVALID", "\"action\" is one of: #{ACTIONS.join(', ')}") unless ACTIONS.include?(action)

        need(user, ROLES[action])
        actor = { "kind" => "person", "id" => user.fetch("id").to_s }
        why = reason(input)
        attest = if input["attest"].is_a?(Hash)
                   input["attest"].slice("referenceCount", "flagArchived",
                                         "scaffoldingRemoved")
                 else
                   {}
                 end
        case action
        when "advance" then control.advance(actor:, attest:, reason: why)
        when "retreat" then control.retreat(to: input["to"].to_s, actor:, reason: why)
        when "rollback" then control.rollback(actor:, reason: why)
        when "ramp" then control.ramp(input["percent"], actor:, reason: why)
        when "request" then control.request(actor:, reason: why)
        when "withdraw" then control.withdraw(actor:, reason: why)
        when "approve" then control.approve(actor:, attest:, reason: why)
        when "verify" then Verifier.new(runtime,
                                        control.manifest).run(input["direction"] == "reverse" ? "reverse" : "forward")
        when "backfill" then enqueue(control)
        else control.change(action, actor:, reason: why)
        end
        json(detail(control, user))
      end

      def enqueue(control)
        raise Error, "This app has no job system for the backfill. Run `benchdog-migrate backfill`." unless @enqueue

        @enqueue.call(control.id)
      end
    end
  end
end
