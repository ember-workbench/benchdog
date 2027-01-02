# frozen_string_literal: true

require "digest"
require "json"

module Benchdog
  # The audit hash chain (SPEC section 8).
  module Audit
    GENESIS_HASH = "0" * 64

    module_function

    # Canonical JSON (RFC 8785): keys in UTF-16 code unit order, no white space, numbers in
    # their shortest form (an integral float has no ".0").
    def canonical_json(value)
      case value
      when Hash then canonical_object(value)
      when Array then "[#{value.map { |v| canonical_json(v) }.join(',')}]"
      when Float then canonical_float(value)
      else JSON.generate(value)
      end
    end

    def canonical_object(hash)
      pairs = hash.sort_by { |k, _| k.to_s.encode("UTF-16BE").bytes }
      "{#{pairs.map { |k, v| "#{JSON.generate(k.to_s)}:#{canonical_json(v)}" }.join(',')}}"
    end

    def canonical_float(value)
      raise ArgumentError, "Canonical JSON has no form for #{value}" unless value.finite?

      value == value.floor && value.abs < 1e21 ? value.to_i.to_s : value.to_s
    end

    # The SHA-256 of the entry without its "hash" field.
    def hash_entry(entry)
      Digest::SHA256.hexdigest(canonical_json(entry.except("hash")))
    end

    # Checks a chain in order (SPEC section 8).
    def verify_chain(entries)
      prev = GENESIS_HASH
      entries.each_with_index do |entry, index|
        error = entry_error(entry, index, prev)
        return { "valid" => false, "seq" => entry["seq"], "error" => error } if error

        prev = entry["hash"]
      end
      { "valid" => true }
    end

    CSV_COLUMNS = %w[seq at environment flag segment action actor source reason hash].freeze

    # The entries as CSV (RFC 4180). The actor column has the name, or the id.
    def csv(entries)
      rows = entries.map do |entry|
        CSV_COLUMNS.map do |c|
          csv_cell(c == "actor" ? entry["actor"]["name"] || entry["actor"]["id"] : entry[c])
        end.join(",")
      end
      [CSV_COLUMNS.join(","), *rows].join("\r\n")
    end

    def csv_cell(value)
      text = value.to_s
      # A spreadsheet reads such a text as a formula. The "'" makes it plain text.
      text = "'#{text}" if value.is_a?(String) && text.start_with?("=", "+", "-", "@", "\t", "\r")
      text.match?(/[",\r\n]/) ? "\"#{text.gsub('"', '""')}\"" : text
    end

    def entry_error(entry, index, prev)
      return "SEQ_GAP" unless entry["seq"] == index + 1
      return "PREV_HASH_MISMATCH" unless entry["prevHash"] == prev

      "HASH_MISMATCH" unless hash_entry(entry) == entry["hash"]
    end
  end
end
