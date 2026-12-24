# frozen_string_literal: true

module Benchdog
  # What the app does in each phase.
  module Migrate
    OLD_ONLY = %w[planned expanded rolled_back].freeze
    DUAL_WRITE = %w[dual_writing backfilling backfilled].freeze
    NEW_AUTHORITY = %w[cut_over soaking].freeze

    module_function

    # What the app does in a phase. `variant` is the variation of the managed flag of the
    # migration (`old`, `shadow` or `new`), or nil when the flag store gives no answer.
    #
    # The phase sets the write mode. The flag only selects the read mode, and only in the
    # phases that have a choice. With no answer from the flag, the app reads the old side.
    def behaviour(phase, status, variant)
      write, authority, read = modes(phase, %w[shadow new].include?(variant) ? variant : nil)
      { "write" => write, "authority" => authority, "read" => read,
        "backfill" => phase == "backfilling" && status == "active" }
    end

    # The write mode, the authority and the read mode. `choice` is `shadow`, `new` or nil.
    def modes(phase, choice)
      if OLD_ONLY.include?(phase) then %w[old old old]
      elsif DUAL_WRITE.include?(phase) then %w[both old old]
      elsif phase == "verifying" then ["both", "old", choice ? "shadow" : "old"]
      elsif phase == "reads_ramping" then ["both", "old", choice || "old"]
      elsif NEW_AUTHORITY.include?(phase) then ["both", "new", choice ? "new" : "old"]
      else %w[new new new]
      end
    end
  end
end
