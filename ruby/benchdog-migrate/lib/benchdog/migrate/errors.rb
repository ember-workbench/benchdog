# frozen_string_literal: true

module Benchdog
  module Migrate
    # An error of Benchdog Migrate.
    class Error < StandardError; end

    # The phase machine refused an action. `code` is the code of SPEC phases.
    class Refused < Error
      attr_reader :code, :missing

      def initialize(result)
        @code = result["code"]
        @missing = result["missing"] || []
        super("The phase machine refused the action: #{@code}#{" (#{@missing.join(', ')})" unless @missing.empty?}")
      end
    end
  end
end
