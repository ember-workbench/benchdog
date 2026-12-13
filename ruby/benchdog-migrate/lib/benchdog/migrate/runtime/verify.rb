# frozen_string_literal: true

module Benchdog
  module Migrate
    # The offline checks: the invariants of the plan and the full diff of the two sides.
    class Verifier
      def initialize(runtime, manifest)
        @runtime = runtime
        @manifest = manifest
        @sync = Sync.new(runtime, manifest)
      end

      # Runs the checks of a direction and writes a row for each one. The forward direction
      # compares the new side with the transform of the old side.
      def run(direction = "forward")
        results = direction == "forward" ? invariants : []
        results << full_diff(direction) if @manifest.policy["fullDiff"] || direction == "reverse"
        results
      end

      def invariants
        @manifest.invariants.map do |invariant|
          name = invariant.fetch("name")
          mismatches = db.run(@manifest.statement(name)).first["n"].to_i
          keys = mismatches.zero? ? [] : db.run(@manifest.statement("#{name}Keys")).map { |row| row["k"] }
          record("invariant", "forward", total, mismatches, keys, name)
        end
      end

      # The forward diff is exact: the new side is the transform of the old side. The reverse
      # diff runs after the cut over. A row passes it when the old side is the reverse
      # transform of the new side, or when the row is as the forward transform left it: no
      # write changed the row after the cut over, and the old side is still correct.
      def full_diff(direction)
        raise Error, "The plan of #{@manifest.id} has no #{direction} transform." unless transform?(direction)

        compared = 0
        keys = []
        @forward_bad = {}
        each_range do |low, high|
          count, bad = bad_rows(low, high, direction)
          bad = bad.select { |row| forward_bad?(row, low, high) } if direction == "reverse" && !bad.empty?
          compared += count
          keys.concat(bad.map { |row| row[@manifest.key] })
        end
        # A target row with no source row is a mismatch of a table rewrite.
        keys.concat(orphans) if direction == "forward"
        # The database counts the mismatches of an expression transform, not the rows.
        record("full_diff", direction, @manifest.hook(direction) ? compared : total, keys.size, keys)
      end

      private

      def db = @runtime.db
      def total = db.run(@manifest.statement("total")).first["n"].to_i

      def record(kind, direction, compared, mismatches, keys, name = nil)
        @runtime.ledger.add_check(@manifest.id, kind:, direction:, name:, rows_compared: compared, mismatches:,
                                                sample_keys: keys)
        { "kind" => kind, "direction" => direction, "name" => name, "rowsCompared" => compared,
          "mismatches" => mismatches, "sampleKeys" => keys.first(20) }
      end

      def each_range
        size = @manifest.backfill["batch"]
        low = nil
        loop do
          statement = low.nil? ? "rangeEndFirst" : "rangeEnd"
          high = db.run(@manifest.statement(statement), { "lo" => low, "limit" => size }).first["hi"]
          break if high.nil?

          yield low, high
          low = high
        end
      end

      def transform?(direction)
        @manifest.hook(direction) || @manifest.statement?("diff#{direction.capitalize}")
      end

      # The count of the rows of a range, and the rows that are not the transform of a direction.
      def bad_rows(low, high, direction)
        suffix = low.nil? ? "First" : ""
        binds = { "lo" => low, "hi" => high }
        hook = @manifest.hook(direction)
        if hook
          rows = db.run(@manifest.statement("selectRange#{suffix}"), binds).to_a
          return [rows.size, rows.reject { |row| same?(row, hook, direction) }]
        end
        name = "diff#{direction.capitalize}"
        count = db.run(@manifest.statement("#{name}#{suffix}"), binds).first["n"].to_i
        [0, count.zero? ? [] : db.run(@manifest.statement("#{name}Rows#{suffix}"), binds).to_a]
      end

      # True when the row is not as the forward transform left it.
      def forward_bad?(row, low, high)
        return true unless transform?("forward")

        hook = @manifest.hook("forward")
        return !same?(row, hook, "forward") if hook

        @forward_bad[[low, high]] ||= bad_rows(low, high, "forward").last.map { |bad| bad[@manifest.key] }
        @forward_bad[[low, high]].include?(row[@manifest.key])
      end

      def same?(row, hook, direction)
        values = hook.call(@manifest.hook_input(row, direction))
        @manifest.writes(direction).all? do |column|
          Migrate.compare_values(@sync.pick(values, column), @manifest.written(row, column, direction),
                                 @manifest.compare)
        end
      end

      def orphans
        return [] unless @manifest.statement?("orphans")
        return [] if db.run(@manifest.statement("orphans")).first["n"].to_i.zero?

        db.run(@manifest.statement("orphanKeys")).map { |row| row["k"] }
      end
    end
  end
end
