# frozen_string_literal: true

require "openssl"

module Benchdog
  # Redaction (spec/OBSERVE.md section 4).
  module Observe
    # The text that "mask" puts in place of a value or a match.
    MASK = "[REDACTED]"

    # A value that a "drop" removes.
    DROP = Object.new.freeze

    # OBSERVE.md section 4.3, in the order that the detectors run.
    DETECTORS = {
      "email" => '[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}',
      "jwt" => '(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*',
      "api_key" => "(?<![A-Za-z0-9_-])(?:(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|gh[pousr]_[A-Za-z0-9]{36,}|" \
                   "github_pat_[A-Za-z0-9_]{22,}|AKIA[0-9A-Z]{16}|xox[abprs]-[A-Za-z0-9-]{10,}|" \
                   "AIza[0-9A-Za-z_-]{35}|sk-[A-Za-z0-9_-]{20,})(?![A-Za-z0-9_-])",
      "card" => "(?<![0-9])[0-9](?:[ -]?[0-9]){12,18}(?![0-9])",
      "ipv6" => "(?<![0-9A-Za-z:])(?:(?:[0-9A-Fa-f]{1,4}:){7}[0-9A-Fa-f]{1,4}|(?:[0-9A-Fa-f]{1,4}:){1,7}:|" \
                "(?:[0-9A-Fa-f]{1,4}:){1,6}:[0-9A-Fa-f]{1,4}|(?:[0-9A-Fa-f]{1,4}:){1,5}(?::[0-9A-Fa-f]{1,4}){1,2}|" \
                "(?:[0-9A-Fa-f]{1,4}:){1,4}(?::[0-9A-Fa-f]{1,4}){1,3}|" \
                "(?:[0-9A-Fa-f]{1,4}:){1,3}(?::[0-9A-Fa-f]{1,4}){1,4}|" \
                "(?:[0-9A-Fa-f]{1,4}:){1,2}(?::[0-9A-Fa-f]{1,4}){1,5}|[0-9A-Fa-f]{1,4}:(?::[0-9A-Fa-f]{1,4}){1,6})" \
                "(?![0-9A-Za-z:])",
      "ipv4" => '(?<![0-9.])(?:(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])\.){3}' \
                '(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])(?![0-9]|\.[0-9])',
      "phone" => '(?<![0-9A-Za-z+])(?:(?:\+[0-9]{1,3}[ .-]?)?(?:\([0-9]{1,4}\)[ .-]?|[0-9]{1,4}[ .-])' \
                 '[0-9]{2,4}[ .-][0-9]{3,4}|\+[0-9]{7,15})(?![0-9A-Za-z])'
    }.transform_values { |source| Regexp.new(source) }.freeze

    module_function

    # ---- Redaction (section 4) ----

    # Redacts a Hash of attributes. Returns a new Hash.
    def redact(attributes, rules)
      list = rules.fetch("redact", [])
      if list.any? { |r| r["action"] == "hash" } && rules["salt"].to_s.empty?
        raise ArgumentError, "A redaction rule set with a hash rule needs a salt"
      end

      redact_object(attributes, Redactor.new(rules["salt"].to_s, list))
    end

    def redact_object(hash, redactor)
      hash.filter_map do |key, value|
        rule = redactor.key_rule(key)
        next if rule && rule["action"] == "drop"

        result = if rule
                   redactor.replace(rule, value.is_a?(String) ? value : Audit.canonical_json(value))
                 else
                   redact_value(value, redactor)
                 end
        [key, result] unless result.equal?(DROP)
      end.to_h
    end

    def redact_value(value, redactor)
      case value
      when String then redactor.text(value)
      when Array then value.map { |v| redact_value(v, redactor) }.reject { |v| v.equal?(DROP) }
      when Hash then redact_object(value, redactor)
      else value
      end
    end

    # The compiled rules of one redact call.
    class Redactor
      def initialize(salt, list)
        @salt = salt
        @key_rules = list.select { |r| r.key?("keys") }
        @value_rules = list.reject { |r| r.key?("keys") }.map { |r| [r, patterns(r)] }
      end

      def key_rule(key)
        lower = key.downcase(:ascii)
        @key_rules.find do |r|
          r["keys"].any? { |k| lower == k.downcase(:ascii) || lower.end_with?(".#{k.downcase(:ascii)}") }
        end
      end

      def replace(rule, text) = rule["action"] == "mask" ? MASK : OpenSSL::HMAC.hexdigest("SHA256", @salt, text)

      def text(value)
        # The regular expressions raise for bytes that are not UTF-8 text.
        current = value.valid_encoding? ? value : value.scrub
        @value_rules.each do |rule, patterns|
          patterns.each do |regexp, card|
            current = apply(rule, regexp, card, current)
            return DROP if current.equal?(DROP)
          end
        end
        current
      end

      private

      def patterns(rule)
        return [[Regexp.new(rule["pattern"]), false]] if rule.key?("pattern")

        DETECTORS.filter_map { |name, regexp| [regexp, name == "card"] if rule["detect"].include?(name) }
      end

      def apply(rule, regexp, card, text)
        # @type var matches: Array[MatchData]
        matches = []
        text.scan(regexp) do
          match = Regexp.last_match
          matches << match if match
        end
        matches.select! { |m| Observe.luhn?(m[0].to_s) } if card
        return text if matches.empty?
        return DROP if rule["action"] == "drop"

        out = +""
        at = 0
        matches.each do |m|
          out << text[at...m.begin(0)].to_s << replace(rule, m[0].to_s)
          at = m.end(0).to_i
        end
        out << text[at..].to_s
      end
    end

    # The Luhn check on the digits of a card match.
    def luhn?(text)
      digits = text.delete(" -").chars.map(&:to_i).reverse
      sum = digits.each_with_index.sum { |d, i| i.odd? ? (d * 2).digits.sum : d }
      (sum % 10).zero?
    end
  end
end
