# frozen_string_literal: true

require "json"
require "uri"

module Benchdog
  class AdminApi
    # The parts of a Rack request that the API reads. The API needs no Rack gem.
    class Request
      attr_reader :env

      def initialize(env)
        @env = env
      end

      def method = @env["REQUEST_METHOD"]

      # The path below the mount point.
      def path = @env["PATH_INFO"].to_s.then { |p| p.empty? ? "/" : p }

      def header(name) = @env["HTTP_#{name.upcase.tr('-', '_')}"]

      # The query parameters. For a repeated name, the first value counts.
      def query
        @query ||= URI.decode_www_form(@env["QUERY_STRING"].to_s).reverse.to_h
      end

      # The body as a JSON object.
      def body
        @body ||= begin
          text = @env["rack.input"]&.read.to_s.dup.force_encoding(Encoding::UTF_8)
          parsed = JSON.parse(text) if text.valid_encoding?
          raise JSON::ParserError unless parsed.is_a?(Hash)

          parsed
        rescue JSON::ParserError
          raise Problem.new(422, "INVALID", "The body must be a JSON object")
        end
      end
    end
  end
end
