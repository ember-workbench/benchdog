# frozen_string_literal: true

require "json"

module Benchdog
  module Migrate
    # The compiled form of a plan: benchdog/migrate/<id>.lock.json. The compiler of the CLI
    # writes it. The runtime reads it, and does not read the plan file.
    class Manifest
      attr_reader :data

      def self.load(path) = new(JSON.parse(File.read(path, encoding: "UTF-8")))

      def self.load_dir(dir)
        Dir.glob(File.join(dir, "*.lock.json")).map { |path| load(path) }
      end

      def initialize(data)
        raise Error, "The manifest has spec #{data['spec'].inspect}. This gem reads spec 1." unless data["spec"] == 1

        @data = data
      end

      def id = data.fetch("id")
      def plan_hash = data.fetch("planHash")
      def shape = data.fetch("shape")
      def table = data.fetch("source").fetch("table")
      def key = data.fetch("source").fetch("key")
      def source_columns = data.fetch("source").fetch("columns")
      def target_columns = data.fetch("target").fetch("columns")
      def forward_hook = data["forwardHook"]
      def reverse_hook = data["reverseHook"]
      def sync = data.fetch("sync")
      def backfill = data.fetch("backfill")
      def policy = data.fetch("policy")
      def compare = data.fetch("compare")
      def invariants = data.fetch("invariants")
      def flag = data.fetch("flag")
      def owner = data.fetch("owner")
      def deadline = data["deadline"]
      def model_name = data.fetch("host", {})["model"]

      # A plan with two tables (move_field, table_rewrite) also has a target table, the model
      # of that table, and the link: the column of the target table with the key of the
      # source row.
      def two_tables? = shape != "same_table"
      def target_table = data.fetch("target").fetch("table")
      def target_model_name = data.fetch("host", {})["targetModel"]
      def link = data.fetch("target")["link"]

      # The statements that make and remove the sync triggers, or nil.
      def triggers = data["triggers"]

      # True when the triggers do the dual write, and the app does not.
      def trigger_sync? = sync["mode"] == "trigger"

      def statement?(name) = data.fetch("statements").key?(name)

      # The SQL and the parameter names of a statement.
      def statement(name)
        data.fetch("statements").fetch(name) { raise Error, "The manifest of #{id} has no statement #{name}." }
      end

      # The hook of a direction, or nil when the direction uses SQL expressions.
      def hook(direction)
        name = direction == "forward" ? forward_hook : reverse_hook
        return nil if name.nil?

        hook = Object.const_get(name.gsub(".", "::"))
        raise Error, "The hook #{name} of #{id} has no call method." unless hook.respond_to?(:call)

        hook
      end

      # The value of a column in a row that has the two sides. In a plan with two tables, a
      # target column has an alias there, because the two tables can have equal column names.
      def row_value(row, column, side)
        name = side == "target" ? data.fetch("target").fetch("aliases", {}).fetch(column, column) : column
        row[name]
      end

      # The input of a hook: the key and the columns that the direction reads.
      def hook_input(row, direction)
        side = direction == "forward" ? "source" : "target"
        reads(direction).to_h { |column| [column, row_value(row, column, side)] }.merge(key => row[key])
      end

      # The value in the row of a column that the direction writes.
      def written(row, column, direction)
        row_value(row, column, direction == "forward" ? "target" : "source")
      end

      # The columns that a direction reads and the columns that it writes.
      def reads(direction) = direction == "forward" ? source_columns : target_columns
      def writes(direction) = direction == "forward" ? target_columns : source_columns
    end
  end
end
