# frozen_string_literal: true

require "sidekiq"
require "benchdog/authz"

module Benchdog
  # Benchdog Authz for Sidekiq (AUTHZ_PLAN.md A10). The client middleware puts the principal of
  # the code that enqueues a job in the job payload. The server middleware runs the job with
  # that principal, and checks it when the job class has the `benchdog_authz` option:
  #
  #   class ExportJob
  #     include Sidekiq::Job
  #     sidekiq_options benchdog_authz: { "action" => "export", "kind" => "report" }
  #   end
  module Sidekiq
    PAYLOAD_KEY = "benchdog_principal"

    # Raised when the check of a job does not allow, or the job has no principal.
    class Denied < StandardError; end

    # The Authz facade, and how to read the principal of the code that enqueues a job.
    class Config
      attr_accessor :authz, :current_principal

      def initialize
        @authz = nil
        @current_principal = -> {}
      end
    end

    module_function

    def config = @config ||= Config.new

    def configure
      yield config
    end

    # The principal of the job that runs on this thread, or nil.
    def principal = Thread.current[:benchdog_sidekiq_principal]

    def with_principal(principal)
      before = Thread.current[:benchdog_sidekiq_principal]
      Thread.current[:benchdog_sidekiq_principal] = principal
      yield
    ensure
      Thread.current[:benchdog_sidekiq_principal] = before
    end

    # Checks the `benchdog_authz` option of a job class. Raises Denied when it does not allow.
    def check(worker, principal) = check_class(worker.class, principal)

    # Active Job runs each job in a wrapper of Sidekiq: `wrapped` of the payload names the real
    # class, and the options are on that class.
    def check_wrapped(name, principal)
      return unless name.is_a?(String)

      klass = begin
        Object.const_get(name)
      rescue NameError
        nil # A label, not a class: it has no options.
      end
      check_class(klass, principal)
    end

    def check_class(klass, principal)
      rule = rule_of(klass)
      return unless rule
      raise Denied, "The job has no principal." unless principal

      authz = config.authz || raise(ArgumentError, "Benchdog::Sidekiq: set config.authz first")
      no_attributes = {} #: Benchdog::Authz::json_hash
      resource = { "kind" => rule["kind"], "attributes" => no_attributes }
      decision = authz.can(principal, rule.fetch("action"), resource)
      raise Denied, "Benchdog Authz denied the job: #{decision['reason']}" unless decision["allow"]
    end

    # The `benchdog_authz` option of a job class, or nil.
    def rule_of(klass)
      return unless klass.respond_to?(:get_sidekiq_options)

      options = klass.get_sidekiq_options #: Hash[String, untyped]?
      options && options["benchdog_authz"]
    end

    private_class_method :check_class, :rule_of

    # Puts the principal in the job payload, when there is one.
    class ClientMiddleware
      include ::Sidekiq::ClientMiddleware

      def call(_worker_class, job, _queue, _redis_pool)
        principal = Sidekiq.config.current_principal.call
        job[PAYLOAD_KEY] = principal if principal && !job.key?(PAYLOAD_KEY)
        yield
      end
    end

    # Checks the job, then runs it with the principal of its payload.
    class ServerMiddleware
      include ::Sidekiq::ServerMiddleware

      def call(worker, job, _queue, &)
        principal = job[PAYLOAD_KEY]
        Sidekiq.check(worker, principal)
        Sidekiq.check_wrapped(job["wrapped"], principal)
        Sidekiq.with_principal(principal, &)
      end
    end
  end
end
