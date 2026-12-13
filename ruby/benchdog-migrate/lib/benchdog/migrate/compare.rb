# frozen_string_literal: true

module Benchdog
  # The compare rules of the verifier and the shadow reads.
  module Migrate
    TIMESTAMP = /\A(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(?:Z|[+-]00:?00)?\z/
    NUMERIC = /\A-?\d+(?:\.\d+)?\z/
    # ASCII only, so that each language gives the same result.
    ENDS = /\A[ \t\n\r\f\x0B]+|[ \t\n\r\f\x0B]+\z/
    DIGITS = { "s" => 0, "ms" => 3, "us" => 6 }.freeze

    module_function

    def normal_string(value, rules)
      text = rules["trim"] ? value.gsub(ENDS, "") : value
      return nil if rules["emptyIsNull"] && text.empty?
      return Float(text) if rules["numericStrings"] && NUMERIC.match?(text)

      stamp = rules["timestampPrecision"] ? normal_timestamp(text, rules["timestampPrecision"]) : nil
      return stamp if stamp

      rules["caseInsensitive"] ? text.tr("A-Z", "a-z") : text
    end

    # The timestamp in UTC with the digits of the precision, or nil when the text is not one.
    def normal_timestamp(text, precision)
      match = TIMESTAMP.match(text)
      return nil unless match

      digits = DIGITS.fetch(precision)
      fraction = (match[3] || "").ljust(digits, "0")[0, digits]
      "#{match[1]}T#{match[2]}#{".#{fraction}" if digits.positive?}Z"
    end

    # True when two values are the same under the rules. The verifier and the shadow reads use
    # it to compare the old side with the new side.
    #
    # Objects compare by key, in any order. Arrays compare in order. A boolean is not a number.
    def compare_values(expected, actual, rules = {})
      a = expected.is_a?(String) ? normal_string(expected, rules) : expected
      b = actual.is_a?(String) ? normal_string(actual, rules) : actual
      return a.nil? && b.nil? if a.nil? || b.nil?

      same_value?(a, b, rules)
    end

    def same_value?(left, right, rules)
      return same_number?(left, right, rules["numericScale"]) if left.is_a?(Numeric) && right.is_a?(Numeric)
      return same_array?(left, right, rules) if left.is_a?(Array) || right.is_a?(Array)
      return same_object?(left, right, rules) if left.is_a?(Hash) && right.is_a?(Hash)

      left == right
    end

    # Numbers compare as floats, as in the TypeScript core.
    def same_number?(left, right, scale)
      return left.to_f == right.to_f if scale.nil? # rubocop:disable Lint/FloatComparison

      (left.to_f - right.to_f).abs < 0.5 / (10**scale)
    end

    def same_array?(left, right, rules)
      return false unless left.is_a?(Array) && right.is_a?(Array) && left.length == right.length

      left.each_with_index.all? { |item, index| compare_values(item, right[index], rules) }
    end

    def same_object?(left, right, rules)
      return false unless left.length == right.length

      left.all? { |key, value| right.key?(key) && compare_values(value, right[key], rules) }
    end
  end
end
