# frozen_string_literal: true

require "time"

# The stale-flag report.
module Benchdog
  # The stale state of each flag. The Ruby gem keeps no usage counts yet, so a flag is stale when
  # it did not change for `days`: the reason says if it gives every actor the same value.
  # `last_changed` maps each flag to the time of its last audit entry.
  def self.stale_flags(flag_set, last_changed, days: 30, now: Time.now)
    limit = now - (days * 86_400)
    flag_set["flags"].to_h do |key, flag|
      changed = last_changed[key] ? Time.iso8601(last_changed[key]) : now
      usage = { "lastEvaluatedAt" => nil, "lastVariation" => nil, "count" => 0 }
      if uniform?(flag) && changed < limit
        [key, usage.merge("stale" => true, "staleReason" => "The same for everyone for #{days} days")]
      elsif changed < limit
        [key, usage.merge("stale" => true, "staleReason" => "Not evaluated for #{days} days")]
      else
        [key, usage.merge("stale" => false)]
      end
    end
  end

  def self.uniform?(flag)
    return true if flag["enabled"] == false

    gates = flag["gates"].to_h
    return true if gates["boolean"] == true || gates.fetch("percentageOfActors", 0) >= 100

    !targeted?(flag, gates)
  end

  def self.targeted?(flag, gates)
    gates["actors"].to_a.any? || gates["groups"].to_a.any? || !gates["expression"].nil? ||
      gates.fetch("percentageOfActors", 0).positive? || gates.fetch("percentageOfTime", 0).positive? ||
      flag["rules"].to_a.any? || flag["fallthrough"].to_h.key?("rollout") || flag["schedule"].to_a.any?
  end
end
