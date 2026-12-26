# frozen_string_literal: true

module Benchdog
  # The routes that read and change flags and segments.
  class AdminApi
    private

    def flag_set(request, name)
      _, env = authorize(request, name, "viewer")
      json(@store.load(env), 200, { "etag" => etag(env) })
    end

    def get_flag(request, name, key)
      _, env = authorize(request, name, "viewer")
      json(flag_in(env, key), 200, { "etag" => etag(env) })
    end

    def put_flag(request, name, key)
      user, env = authorize(request, name, "editor")
      reason = read_reason(request.body["reason"])
      flag = request.body["flag"]
      error = Validation.flag_error(flag)
      raise invalid(error) if error
      raise invalid("The body key \"#{flag['key']}\" is not the path key \"#{key}\"") unless flag["key"] == key

      check_variations(flag)
      check_prerequisites(flag, @store.load(env))
      check_if_match(request, env)
      change(env, { "kind" => "putFlag", "flag" => flag }, audit_input(request, user, reason)) do
        json(flag, 200, { "etag" => etag(env) })
      end
    end

    def delete_flag(request, name, key)
      user, env = authorize(request, name, "editor")
      reason = read_reason(request.query["reason"])
      check_if_match(request, env)
      flag_in(env, key)
      change(env, { "kind" => "deleteFlag", "key" => key }, audit_input(request, user, reason)) { no_content }
    end

    def kill(request, name, key)
      user = signed_in(request)
      env = environment(name)
      reason = read_reason(request.body["reason"])
      targets = request.body["allEnvironments"] == true ? @environments.map { |e| e[:name] } : [env]
      flag_in(env, key)
      found = targets.filter_map do |target|
        flag = @store.load(target)["flags"][key] or next
        need(user, target, "editor")
        [target, flag]
      end
      found.each do |target, flag|
        write(target, { "kind" => "putFlag", "flag" => flag.merge("enabled" => false) },
              audit_input(request, user, reason, "flag.kill"))
      end
      json(flag_in(env, key))
    end

    def promote(request, name, key)
      user, env = authorize(request, name, "viewer")
      reason = read_reason(request.body["reason"])
      to = request.body["to"]
      raise invalid("\"to\" must be an environment") unless to.is_a?(String) && @known.key?(to)

      need(user, to, "editor")
      flag = flag_in(env, key)
      input = audit_input(request, user, reason, "flag.promote")
      change(to, { "kind" => "putFlag", "flag" => flag }, input) { json(flag) }
    end

    def put_segment(request, name, segment)
      user, env = authorize(request, name, "editor")
      reason = read_reason(request.body["reason"])
      expression = request.body["expression"]
      unless request.body.key?("expression") && Validation.expression?(expression)
        raise invalid("The expression is not valid")
      end

      next_change = { "kind" => "putSegment", "name" => segment, "expression" => expression }
      change(env, next_change, audit_input(request, user, reason)) do
        json({ "name" => segment, "expression" => expression })
      end
    end

    def delete_segment(request, name, segment)
      user, env = authorize(request, name, "editor")
      reason = read_reason(request.query["reason"])
      users = segment_users(@store.load(env), segment)
      raise Problem.new(409, "CONFLICT", "The segment is in use: #{users.join(', ')}") if users.any?

      change(env, { "kind" => "deleteSegment", "name" => segment }, audit_input(request, user, reason)) { no_content }
    end

    # Each variation key that a flag names must exist (SPEC section 5.3).
    def check_variations(flag)
      keys = variation_keys(flag)
      named = [flag.fetch("offVariation", "off"), flag.fetch("onVariation", "on"), *serve_keys(flag["fallthrough"]),
               *flag["rules"].to_a.flat_map { |r| serve_keys(r["serve"]) },
               *flag["schedule"].to_a.flat_map { |s| serve_keys(s.dig("set", "fallthrough")) }]
      missing = named.find { |k| !keys.include?(k) }
      raise invalid("The flag names the variation \"#{missing}\", which it does not have") if missing
    end

    # Each prerequisite must name a flag of the set, and a variation of that flag.
    def check_prerequisites(flag, set)
      flag["prerequisites"].to_a.each do |pre|
        other = set["flags"][pre["flag"]] or raise invalid("The prerequisite flag \"#{pre['flag']}\" does not exist")
        next if variation_keys(other).include?(pre["variation"])

        raise invalid("The flag \"#{pre['flag']}\" has no variation \"#{pre['variation']}\"")
      end
    end

    def variation_keys(flag) = (flag["variations"] || BOOLEAN_VARIATIONS).map { |v| v["key"] }

    def serve_keys(serve)
      return [] unless serve

      serve.key?("variation") ? [serve["variation"]] : serve["rollout"].map { |r| r["variation"] }
    end

    # Does the expression call Segment with this name?
    def uses_segment?(expression, name)
      return false unless expression.is_a?(Hash)

      expression.any? do |fn, args|
        list = args.is_a?(Array) ? args : [args]
        (fn == "Segment" && list[0] == name) || list.any? { |arg| uses_segment?(arg, name) }
      end
    end

    def segment_users(set, name)
      flags = set["flags"].values.select do |flag|
        [flag.dig("gates", "expression"), *flag["rules"].to_a.map { |r| r["expression"] },
         *flag["schedule"].to_a.map { |s| s.dig("set", "gates", "expression") }].any? { |e| uses_segment?(e, name) }
      end
      segments = set["segments"].to_h.select { |other, e| other != name && uses_segment?(e, name) }
      flags.map { |f| "flag \"#{f['key']}\"" } + segments.keys.map { |s| "segment \"#{s}\"" }
    end
  end
end
