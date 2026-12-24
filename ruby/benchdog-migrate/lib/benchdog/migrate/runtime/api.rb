# frozen_string_literal: true

module Benchdog
  # The entry points of the runtime. The names do not collide with the functions of the core.
  module Migrate
    class << self
      def runtime
        @runtime ||= Runtime.new
      end

      def configure
        yield runtime.config
        runtime
      end

      # Removes the runtime of this process. The specs use it.
      def reset_runtime!
        @runtime = nil
      end

      def control(id) = Control.new(runtime, runtime.manifest(id))
      def backfill_runner(id, **) = BackfillRunner.new(runtime, runtime.manifest(id), **)
      def verifier(id) = Verifier.new(runtime, runtime.manifest(id))

      # What the app does now: { "write" =>, "authority" =>, "read" =>, "backfill" => }.
      def mode_of(id, key: nil) = runtime.mode(id, key:)

      # Reads a value from the side that the phase selects:
      #   Benchdog::Migrate.read("split_customer_name", key: customer.id,
      #                          old: -> { customer.name }, new: -> { customer.full_name })
      def read(id, old:, new:, key: nil) = runtime.read(id, old:, new:, key:)

      # The ledger guard of a contract migration. It stops a drop that the phase does not permit.
      def guard!(id, phase:, plan_hash:)
        row = runtime.ledger.find(id)
        raise Error, "Benchdog Migrate: #{id} is not in the ledger. Do not drop the old columns." if row.nil?

        unless row["phase"] == phase && row["status"] == "active"
          raise Error, "Benchdog Migrate: #{id} is in the phase #{row['phase']} (#{row['status']}). " \
                       "The contract needs the phase #{phase}."
        end
        return true if row["plan_hash"] == plan_hash

        raise Error, "Benchdog Migrate: the contract migration of #{id} is not from the plan in the ledger."
      end

      # The end of a contract migration: the phase goes to contracted.
      def contracted!(id)
        runtime.expire!(id)
        control(id).auto_advance or raise Error, "Benchdog Migrate: #{id} did not go to the contracted phase."
      end
    end
  end
end
