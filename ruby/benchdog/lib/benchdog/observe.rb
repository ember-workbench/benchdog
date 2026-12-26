# frozen_string_literal: true

require "digest"

module Benchdog
  # The Observe rules of spec/OBSERVE.md: typed events, exposure dedupe, consent, redaction,
  # replay masks, issue fingerprints and code links. The TypeScript and Python cores have the same functions.
  module Observe
    # The version of spec/OBSERVE_VERSION that this gem follows.
    VERSION = "0.7"

    # The JSON types of the event schema subset.
    TYPES = {
      "string" => ->(v) { v.is_a?(String) },
      "number" => ->(v) { v.is_a?(Integer) || v.is_a?(Float) },
      "integer" => ->(v) { v.is_a?(Integer) || (v.is_a?(Float) && v.finite? && v == v.floor) },
      "boolean" => ->(v) { [true, false].include?(v) },
      "null" => ->(v) { v.equal?(nil) },
      "array" => ->(v) { v.is_a?(Array) },
      "object" => ->(v) { v.is_a?(Hash) }
    }.freeze

    # For each kind of record: the categories it needs, and the decision when one is refused.
    CONSENT = {
      "consent" => [%w[necessary], "full"],
      **%w[page_view web_vital error].to_h { |k| [k, [%w[analytics], "anonymous"]] },
      **%w[event exposure identify span log].to_h { |k| [k, [%w[analytics], "drop"]] },
      "replay" => [%w[analytics replay], "drop"],
      "marketing" => [%w[marketing], "drop"]
    }.freeze

    SELECTOR = /\A([A-Za-z][A-Za-z0-9-]*)?((?:#[A-Za-z0-9_-]+|\.[A-Za-z0-9_-]+|\[[A-Za-z0-9_:.-]+(?:="[^"]*")?\])*)\z/
    PART = /#([A-Za-z0-9_-]+)|\.([A-Za-z0-9_-]+)|\[([A-Za-z0-9_:.-]+)(?:="([^"]*)")?\]/
    UUID = /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/

    module_function

    # ---- Typed events (section 1) ----

    # Checks one event against the events file. Returns { "valid" => true } or the errors.
    def validate_event(file, name, properties)
      schema = file.fetch("events")[name]
      return { "valid" => false, "errors" => [{ "path" => "", "code" => "UNKNOWN_EVENT" }] } unless schema

      # @type var errors: Array[Hash[String, String]]
      errors = []
      check({ "type" => "object" }.merge(schema), properties, "", errors)
      return { "valid" => true } if errors.empty?

      { "valid" => false, "errors" => errors.sort_by { |e| [e["path"].encode("UTF-16BE").bytes, e["code"]] } }
    end

    def check(schema, value, path, errors)
      code = value_error(schema, value)
      if code
        errors << { "path" => path, "code" => code }
      elsif value.is_a?(Hash)
        check_object(schema, value, path, errors)
      elsif value.is_a?(Array) && schema.key?("items")
        value.each_with_index { |v, i| check(schema["items"], v, pointer(path, i), errors) }
      end
    end

    # "TYPE" or "ENUM" when the value itself is wrong, else nil.
    def value_error(schema, value)
      return "TYPE" if schema.key?("type") && Array(schema["type"]).none? { |t| TYPES.fetch(t).call(value) }

      "ENUM" if schema.key?("enum") && schema["enum"].none? { |item| item == value }
    end

    def check_object(schema, value, path, errors)
      schema.fetch("required", []).each do |key|
        errors << { "path" => pointer(path, key), "code" => "REQUIRED" } unless value.key?(key)
      end
      properties = schema["properties"]
      value.each do |key, v|
        if properties&.key?(key)
          check(properties[key], v, pointer(path, key), errors)
        elsif schema["additionalProperties"] == false
          errors << { "path" => pointer(path, key), "code" => "ADDITIONAL" }
        end
      end
    end

    def pointer(path, name) = "#{path}/#{name.to_s.gsub('~', '~0').gsub('/', '~1')}"

    # ---- Exposure dedupe (section 2) ----

    # Is this the first exposure for its actor, flag and session? It adds the key to seen (a
    # Hash used as a set). shortcut: seen has no size limit, upgrade in the RUM core (Phase 24).
    def should_expose?(seen, evaluation)
      return false if evaluation["actor"].nil? || evaluation["variation"].nil?

      key = Audit.canonical_json([evaluation["actor"], evaluation["flag"], evaluation["session"]])
      return false if seen.key?(key)

      seen[key] = true
    end

    # ---- Consent (section 3) ----

    # "full", "anonymous" or "drop" for one kind of record.
    def consent_decision(state, kind)
      return "drop" unless CONSENT.key?(kind)

      needs, otherwise = CONSENT.fetch(kind)
      choice = state["choice"] || {}
      granted = needs.all? do |c|
        c == "necessary" || (choice[c] == true && !(c == "marketing" && state["gpc"] == true))
      end
      granted ? "full" : otherwise
    end

    # ---- Replay masks (section 5) ----

    # Must replay mask the text and value of the last element of path?
    def replay_masked?(unmask, path)
      element = path.last
      return true if element.nil? || secret_field?(element)

      nearest = path.reverse.find { |e| masks?(e) || unmasks?(unmask, e) }
      nearest.nil? || masks?(nearest)
    end

    # A password or card field: no rule unmasks it.
    def secret_field?(element)
      attrs = element.fetch("attrs")
      password = element["tag"].downcase(:ascii) == "input" && attrs["type"].to_s.downcase(:ascii) == "password"
      password || attrs["autocomplete"].to_s.start_with?("cc-")
    end

    def masks?(element) = element["attrs"].key?("data-benchdog-mask")

    def unmasks?(unmask, element)
      element["attrs"].key?("data-benchdog-unmask") || unmask.any? { |s| selector_match?(s, element) }
    end

    def selector_match?(selector, element)
      m = SELECTOR.match(selector)
      return false if m.nil? || selector.empty?

      tag = m[1]
      return false if tag && tag.downcase(:ascii) != element["tag"].downcase(:ascii)

      m[2].to_s.scan(PART).all? { |groups| part_match?(element["attrs"], groups) }
    end

    def part_match?(attrs, groups)
      id, cls, attr, value = groups
      return attrs["id"] == id if id
      return attrs["class"].to_s.split(/[ \t\n\f\r]+/).include?(cls) if cls
      return false unless attrs.key?(attr)

      value.nil? || attrs[attr] == value
    end

    # ---- Consent defaults and Google Consent Mode v2 (sections 3.3 and 3.4) ----

    # The state before the user makes a choice.
    def initial_consent(mode, gpc)
      return { "choice" => nil, "gpc" => gpc } if mode == "opt-in"

      { "choice" => { "analytics" => true, "replay" => false, "marketing" => !gpc }, "gpc" => gpc }
    end

    # A consent state as the four keys of Google Consent Mode v2.
    def consent_mode(state)
      ads = consent_decision(state, "marketing") == "full" ? "granted" : "denied"
      analytics = state["choice"]&.fetch("analytics", false) == true ? "granted" : "denied"
      { "ad_personalization" => ads, "ad_storage" => ads, "ad_user_data" => ads, "analytics_storage" => analytics }
    end

    # ---- Issue fingerprints (section 6) ----

    # The text that the fingerprint hashes.
    def fingerprint_text(error)
      all = error.fetch("frames", nil) || []
      in_app = all.select { |f| f["inApp"] == true }
      frames = (in_app.empty? ? all : in_app).first(5)
      lines = [error["type"] || "Error"]
      lines << normal_message(error["message"].to_s.scrub) if frames.empty?
      frames.each do |f|
        where = f["module"] || (f["file"] ? normal_file(f["file"]) : "?")
        lines << "#{where}|#{f['function'] || '?'}"
      end
      lines.join("\n")
    end

    # The lowercase hex SHA-256 of fingerprint_text.
    def fingerprint(error) = Digest::SHA256.hexdigest(fingerprint_text(error))

    def normal_file(file)
      file.sub(/[?#].*\z/m, "").sub(%r{\A[A-Za-z][A-Za-z0-9+.-]*://[^/]*}, "")
          .sub(%r{[.-][0-9a-f]{8,}(?=\.[^./]+\z)}, "")
    end

    def normal_message(message)
      message.gsub(UUID, "<uuid>").gsub(/[0-9a-f]{8,}/, "<hex>").gsub(/[0-9]+/, "<n>")
    end
  end
end
