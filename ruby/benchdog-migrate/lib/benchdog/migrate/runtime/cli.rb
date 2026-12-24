# frozen_string_literal: true

require "optparse"
require "json"

module Benchdog
  module Migrate
    # The command line of the runtime: `bundle exec benchdog-migrate <command> [id]`.
    class CLI
      USAGE = <<~TEXT
        Usage: benchdog-migrate <command> [id] [options]

          plan                 Add each compiled plan to the ledger.
          status [id]          Show the phase of each migration, or the facts of one.
          advance <id>         Go to the next phase. The gates must be open.
          retreat <id> --to P  Go back to the phase P.
          rollback <id>        Stop the migration. The app uses only the old side.
          pause|resume|retry|fail <id>
          ramp <id> <percent>  Set the percent of the reads that use the new side.
          backfill <id>        Run the backfill in this process.
          verify <id>          Run the invariants and the full diff.
          events <id>          Show the audit trail.

        Options:
      TEXT

      def initialize(argv, out: $stdout, runtime: Benchdog::Migrate.runtime)
        @argv = argv.dup
        @out = out
        @runtime = runtime
        @options = { attest: {}, direction: "forward" }
      end

      def run
        parser.parse!(@argv)
        command, id, extra = @argv
        return usage if command.nil? || command == "help"

        @runtime.load_manifests if @runtime.manifests.empty?
        dispatch(command, id, extra)
        0
      rescue Refused => e
        @out.puts("Refused: #{e.code}#{" (closed gates: #{e.missing.join(', ')})" unless e.missing.empty?}")
        1
      rescue Error, OptionParser::ParseError, KeyError => e
        @out.puts("Error: #{e.message}")
        2
      end

      private

      def parser
        OptionParser.new do |opts|
          opts.banner = USAGE
          opts.on("--actor ID", "Who does the action. The default is $BENCHDOG_ACTOR or $USER.") do |v|
            @options[:actor] = v
          end
          opts.on("--automation", "The actor is automation, not a person.") { @options[:automation] = true }
          opts.on("--approved-by ID", "The second person, for cut_over and cleanup_merged.") do |v|
            @options[:approval] = v
          end
          opts.on("--reason TEXT") { |v| @options[:reason] = v }
          opts.on("--to PHASE") { |v| @options[:to] = v }
          opts.on("--direction DIRECTION", %w[forward reverse]) { |v| @options[:direction] = v }
          opts.on("--references N", Integer, "The count of the code references to the old side.") do |v|
            @options[:attest]["referenceCount"] = v
          end
          opts.on("--flag-archived") { @options[:attest]["flagArchived"] = true }
          opts.on("--scaffolding-removed") { @options[:attest]["scaffoldingRemoved"] = true }
          opts.on("--budget SECONDS", Integer) { |v| @options[:budget] = v }
          opts.on("--json") { @options[:json] = true }
        end
      end

      def usage
        @out.puts(parser.help)
        0
      end

      def actor
        return Control::AUTOMATION if @options[:automation]

        { "kind" => "person", "id" => @options[:actor] || ENV["BENCHDOG_ACTOR"] || ENV.fetch("USER", "unknown") }
      end

      def control(id)
        raise Error, "Give the id of a migration." if id.nil?

        Control.new(@runtime, @runtime.manifest(id))
      end

      def percent(text)
        Integer(text, exception: false) or raise Error, "Give a percent from 0 to 100: ramp <id> <percent>."
      end

      def dispatch(command, id, extra)
        reason = @options[:reason]
        case command
        when "plan" then @runtime.manifests.each_value do |manifest|
          show(Control.new(@runtime, manifest).register(actor))
        end
        when "status" then id ? status(id) : @runtime.ledger.all.each { |row| show(row) }
        when "advance"
          moved(control(id).advance(actor:, approval: @options[:approval], attest: @options[:attest], reason:))
        when "retreat"
          to = @options[:to] or raise Error, "Give the phase to go back to: retreat <id> --to PHASE."
          moved(control(id).retreat(to:, actor:, reason:))
        when "rollback" then moved(control(id).rollback(actor:, reason:))
        when "pause", "resume", "retry", "fail" then moved(control(id).change(command, actor:, reason:))
        when "ramp" then @out.puts("#{id}: read percent #{control(id).ramp(percent(extra), actor:, reason:)}")
        when "backfill" then backfill(id)
        when "verify" then verify(id)
        when "events" then events(id)
        else raise Error, "Unknown command #{command}."
        end
      end

      def show(row)
        @out.puts(format("%-32<id>s %-16<phase>s %-8<status>s read %<read_percent>s%%", row.transform_keys(&:to_sym)))
      end

      def moved(result)
        @out.puts("#{result['phase']} (#{result['status']})")
      end

      def status(id)
        control = control(id)
        row = control.row
        facts = control.facts(row, @options[:attest])
        to = Migrate.next_phase(row["phase"])
        closed = to ? GATES.fetch(to).reject { |gate| Migrate.gate_open?(gate, facts, control.manifest.policy) } : []
        if @options[:json]
          return @out.puts(JSON.pretty_generate("migration" => row, "facts" => facts, "next" => to,
                                                "closedGates" => closed))
        end

        show(row)
        @out.puts("next: #{to || 'none'}")
        @out.puts("closed gates: #{closed.empty? ? 'none' : closed.join(', ')}")
        facts.each { |name, value| @out.puts("  #{name}: #{value.inspect}") }
      end

      def backfill(id)
        control(id)
        outcome = BackfillRunner.new(@runtime, @runtime.manifest(id)).run(budget_seconds: @options[:budget])
        job = @runtime.ledger.job(id, "backfill")
        @out.puts("backfill #{outcome}: #{job ? job['rows_done'] : 0} rows")
      end

      def verify(id)
        control(id)
        Verifier.new(@runtime, @runtime.manifest(id)).run(@options[:direction]).each do |check|
          keys = check["sampleKeys"].empty? ? "" : " (keys #{check['sampleKeys'].join(', ')})"
          @out.puts("#{check['kind']} #{check['name'] || check['direction']}: #{check['mismatches']} mismatches " \
                    "in #{check['rowsCompared']} rows#{keys}")
        end
      end

      def events(id)
        control(id)
        @runtime.ledger.events(id).each do |event|
          @out.puts("#{event['at']} #{event['action']} #{event['from_phase']} -> #{event['to_phase']} " \
                    "(#{event['to_status']}) by #{event['actor_kind']} #{event['actor_id']}" \
                    "#{", approved by #{event['approved_by']}" if event['approved_by']}")
        end
        whole = @runtime.ledger.events_valid?(id)
        @out.puts(whole ? "The audit trail is whole." : "The audit trail does NOT match its hashes.")
      end
    end
  end
end
