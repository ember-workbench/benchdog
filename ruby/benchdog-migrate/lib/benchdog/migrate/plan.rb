# frozen_string_literal: true

module Benchdog
  # The rules of a plan, and the settings that come from it.
  module Migrate
    module_function

    def hook?(transform)
      transform.key?("hook")
    end

    def same_set?(left, right)
      left.length == right.length && left.all? { |item| right.include?(item) }
    end

    # True when the transform is a hook, or has one expression for each column of `names`.
    def columns_match?(transform, names)
      hook?(transform) || same_set?(transform["columns"].keys, names)
    end

    # `value`, or `default` when the value is nil. As `??` in the TypeScript core.
    def default(value, default)
      value.nil? ? default : value
    end

    # The store that the plan reads from.
    def source_store(plan)
      default(plan["source"]["store"], plan["adapter"]["store"])
    end

    # The store that the plan writes to.
    def target_store(plan)
      default(plan["target"]["store"], plan["adapter"]["store"])
    end

    # The rules that the JSON Schema cannot state. The input is a plan that the schema accepts.
    # The result is the codes of the rules that the plan breaks, in a fixed order.
    def validate_plan(plan)
      [
        *shape_codes(plan), *column_codes(plan), *trigger_codes(plan), *ramp_codes(plan),
        *backfill_codes(plan)
      ]
    end

    def shape_codes(plan)
      shape = plan["shape"]
      same_table = plan["source"]["table"] == plan["target"]["table"]
      codes = [] #: Array[String]
      codes << "shape_table" if shape == "same_table" && !same_table
      codes << "shape_table" if %w[move_field table_rewrite].include?(shape) && same_table
      codes << "shape_store" if (shape == "cross_store") == (source_store(plan) == target_store(plan))
      codes << "join_key" if shape == "move_field" && !plan["target"].key?("joinKey")
      codes
    end

    def column_codes(plan)
      names = plan["target"]["columns"].map { |column| column["name"] }
      source = plan["source"]["columns"]
      transform = plan["transform"]
      codes = [] #: Array[String]
      codes << "column_collision" if plan["shape"] == "same_table" && names.any? { |name| source.include?(name) }
      codes << "column_duplicate" if names.uniq.length != names.length
      codes << "forward_columns" unless columns_match?(transform["forward"], names.uniq)
      codes << "reverse_columns" unless columns_match?(transform["reverse"], source)
      codes
    end

    def trigger_codes(plan)
      sync = plan["sync"] || {}
      return [] unless sync["mode"] == "trigger" || sync["triggerNet"] == true

      transform = plan["transform"]
      from = source_store(plan)
      codes = [] #: Array[String]
      codes << "hook_trigger" if hook?(transform["forward"]) || hook?(transform["reverse"])
      unsupported = plan["shape"] == "cross_store" || !CAPABILITIES.fetch(from)["triggerSync"]
      codes << "trigger_unsupported" if unsupported
      codes
    end

    def ramp_codes(plan)
      shadow = (plan["verify"] || {})["shadowReads"] || {}
      return [] unless shadow.key?("ramp")

      ramp = shadow["ramp"]
      ascending = ramp.each_with_index.all? { |step, index| index.zero? || step > ramp[index - 1] }
      ascending && ramp.last == 100 ? [] : ["ramp_order"]
    end

    def backfill_codes(plan)
      config = backfill_config(plan)
      supported = CAPABILITIES.fetch(source_store(plan))["throttle"]
      codes = [] #: Array[String]
      codes << "batch_bounds" if config["minBatch"] > config["batch"] || config["batch"] > config["maxBatch"]
      codes << "throttle_unsupported" if config["throttle"].any? { |name| !supported.include?(name) }
      codes
    end

    # The backfill settings of a plan, with the defaults.
    def backfill_config(plan)
      b = plan["backfill"] || {}
      batch = default(b["batch"], 1000)
      {
        "batch" => batch,
        "minBatch" => default(b["minBatch"], [100, batch].min),
        "maxBatch" => default(b["maxBatch"], [10_000, batch].max),
        "targetBatchMs" => default(b["targetBatchMs"], 1000),
        "sleepMs" => default(b["sleepMs"], 100),
        "backoffMs" => default(b["backoffMs"], 5000),
        "throttle" => default(b["throttle"], ["fixed"]),
        "limits" => backfill_limits(b["limits"] || {})
      }
    end

    def backfill_limits(limits)
      {
        "replicationLagMs" => default(limits["replicationLagMs"], 5000),
        "lockWaits" => default(limits["lockWaits"], 0),
        "load" => default(limits["load"], 0.8),
        "apiRemaining" => default(limits["apiRemaining"], 0.2)
      }
    end

    # What the gates ask for, from the `verify` section of a plan. The defaults are the safe ones.
    def verify_policy(plan)
      v = plan["verify"] || {}
      shadow_reads = v.key?("shadowReads")
      budget = v["mismatchBudget"] || {}
      {
        "fullDiff" => default(v["fullDiff"], false),
        "shadowReads" => shadow_reads,
        "minSamples" => default((v["shadowReads"] || {})["minSamples"], shadow_reads ? 1000 : 0),
        "offlineBudget" => default(budget["offline"], 0),
        "shadowRate" => default(budget["shadowRate"], 0),
        "soakHours" => default(v["soakHours"], 24)
      }
    end
  end
end
