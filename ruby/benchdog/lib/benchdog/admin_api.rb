# frozen_string_literal: true

require "json"
require "openssl"
require "securerandom"
require "uri"
require_relative "admin_api/request"

module Benchdog
  # The Benchdog admin and client API (spec/openapi.yaml) as a plain Rack app. Mount it where the
  # dashboard looks for it, for example at /benchdog/api:
  #
  #   map("/benchdog/api") { run Benchdog::AdminApi.new(store:, environments:, authenticate:, role_for:) }
  #
  # Options:
  # - store: the flag store.
  # - environments: [{ name:, protected:, promotes_to: }], in promotion order.
  # - authenticate: ->(rack_env) { { "id" => ..., "name" => ... } or nil }.
  # - role_for: ->(user, environment) { "viewer", "editor", "approver", "admin" or nil }.
  # - actor_for: ->(rack_env, user) { actor hash or nil }, for GET /client. Default: the user id.
  # - groups: name => callable on the actor hash.
  # - audience: { groups: [{ key:, description: }], actor_types: [{ type:, label: }],
  #   lookup_actors: ->(query, user) { [{ id:, name:, note: }] } }.
  # - observe_rules: the Observe rules for GET /client (OBSERVE.md section 7). shortcut: they come
  #   from config, and no route writes them. Phase 20 or 21 stores them, with audit.
  # - cron_secret: the bearer secret of POST /cron/schedules. Without it, the route is off.
  # - references: the output of `benchdog refs --json`, or a callable that gives it.
  # - feed, approvals, backend, keep_alive (seconds), stale_days.
  class AdminApi
    # An error with an HTTP status and a code (application/problem+json).
    class Problem < StandardError
      attr_reader :status, :code

      def initialize(status, code, message)
        super(message)
        @status = status
        @code = code
      end
    end

    RANK = { "viewer" => 1, "editor" => 2, "approver" => 3, "admin" => 4 }.freeze
    SOURCES = %w[dashboard cli].freeze

    ROUTES = [
      ["GET", %r{\A/capabilities\z}, :capabilities],
      ["GET", %r{\A/me\z}, :me],
      ["GET", %r{\A/references\z}, :references],
      ["GET", %r{\A/environments\z}, :environments],
      ["GET", %r{\A/environments/([^/]+)/flags\z}, :flag_set],
      ["GET", %r{\A/environments/([^/]+)/flags/([^/]+)\z}, :get_flag],
      ["PUT", %r{\A/environments/([^/]+)/flags/([^/]+)\z}, :put_flag],
      ["DELETE", %r{\A/environments/([^/]+)/flags/([^/]+)\z}, :delete_flag],
      ["POST", %r{\A/environments/([^/]+)/flags/([^/]+)/kill\z}, :kill],
      ["POST", %r{\A/environments/([^/]+)/flags/([^/]+)/promote\z}, :promote],
      ["PUT", %r{\A/environments/([^/]+)/segments/([^/]+)\z}, :put_segment],
      ["DELETE", %r{\A/environments/([^/]+)/segments/([^/]+)\z}, :delete_segment],
      ["GET", %r{\A/environments/([^/]+)/audit\z}, :audit],
      ["GET", %r{\A/environments/([^/]+)/audit/export\z}, :audit_export],
      ["GET", %r{\A/environments/([^/]+)/audit/verify\z}, :audit_verify],
      ["GET", %r{\A/environments/([^/]+)/approvals\z}, :approvals],
      ["POST", %r{\A/environments/([^/]+)/approvals/([^/]+)/(approve|reject)\z}, :decide],
      ["GET", %r{\A/environments/([^/]+)/usage\z}, :usage],
      ["POST", %r{\A/cron/schedules\z}, :cron],
      ["GET", %r{\A/client\z}, :client],
      ["GET", %r{\A/audience\z}, :audience],
      ["GET", %r{\A/actors\z}, :actors],
      ["GET", %r{\A/flags/([^/]+)/check\z}, :check],
      ["GET", %r{\A/stream\z}, :stream]
    ].freeze

    def initialize(**options)
      @options = options
      @store = options.fetch(:store)
      @environments = options.fetch(:environments)
      @known = @environments.to_h { |e| [e[:name], e] }
      @feed = options[:feed] || MemoryChangeFeed.new
      @approvals = options[:approvals] || MemoryApprovalStore.new
    end

    def call(env)
      request = Request.new(env)
      path = request.path
      ROUTES.each do |method, pattern, handler|
        match = pattern.match(path)
        next unless match && method == request.method

        return send(handler, request, *match.captures.map { |c| path_part(c.to_s) })
      end
      raise Problem.new(404, "NOT_FOUND", "No route for #{request.method} #{path}")
    rescue Problem => e
      problem(e)
    end

    private

    def json(body, status = 200, headers = {})
      [status, { "content-type" => "application/json" }.merge(headers), [JSON.generate(body)]]
    end

    def no_content = [204, {}, []]

    def problem(error)
      body = { "type" => "about:blank", "title" => error.message, "status" => error.status, "code" => error.code }
      [error.status, { "content-type" => "application/problem+json" }, [JSON.generate(body)]]
    end

    def invalid(message) = Problem.new(422, "INVALID", message)

    # A part of the path as text: a wrong escape or a byte that is no UTF-8 is an error of the client.
    def path_part(part)
      text = begin
        URI.decode_uri_component(part)
      rescue ArgumentError
        nil
      end
      raise invalid("The path is not valid") unless text&.valid_encoding?

      text
    end

    def not_found(message) = Problem.new(404, "NOT_FOUND", message)

    def read_reason(value)
      return value if value.is_a?(String) && !value.strip.empty? && value.length <= 1000

      raise invalid("A reason (1 to 1000 characters) is required")
    end

    def environment(name)
      raise not_found("No environment \"#{name}\"") unless @known.key?(name)

      name
    end

    def signed_in(request)
      user = @options.fetch(:authenticate).call(request.env)
      raise Problem.new(401, "UNAUTHENTICATED", "Sign in first") unless user

      user.transform_keys(&:to_s)
    end

    def role(user, env) = @options.fetch(:role_for).call(user, env)&.to_s

    def need(user, env, role)
      actual = role(user, env)
      return if actual && RANK.fetch(actual, 0) >= RANK.fetch(role)

      raise Problem.new(403, "FORBIDDEN", "This needs the #{role} role in #{env}")
    end

    # A user with a role in one environment or more: for a read that has no environment.
    def any_role(user)
      raise Problem.new(403, "FORBIDDEN", "This needs a role") unless @environments.any? { |e| role(user, e[:name]) }
    end

    # A signed-in user with at least `role` in the environment of the path.
    def authorize(request, name, role)
      user = signed_in(request)
      env = environment(name)
      need(user, env, role)
      [user, env]
    end

    def etag(env) = "\"#{@store.version(env)}\""

    def check_if_match(request, env)
      expected = request.header("If-Match")
      return if expected.nil? || expected == "*" || expected == etag(env)

      raise Problem.new(412, "PRECONDITION_FAILED", "The flag set changed after you read it")
    end

    def audit_input(request, user, reason, action = nil)
      source = request.header("X-Benchdog-Source")
      {
        "actor" => user.slice("id", "name").compact,
        "source" => source && SOURCES.include?(source) ? source : "api",
        "reason" => reason,
        "action" => action
      }.compact
    end

    def write(env, change, input)
      begin
        @store.write(env, change, input)
      rescue NotFoundError => e
        raise not_found(e.message)
      rescue CapabilityMissing => e
        raise Problem.new(422, "CAPABILITY_MISSING", e.message)
      end
      @feed.publish(env)
    end

    # Applies a change, or, in a protected environment, keeps it as an approval request and
    # answers 202. The kill switch does not use this: it never waits.
    def change(env, next_change, input)
      return ask_approval(env, next_change, input) if @known.dig(env, :protected)

      write(env, next_change, input)
      yield
    end

    def ask_approval(env, next_change, input)
      approval = { "id" => SecureRandom.uuid, "environment" => env, "state" => "pending",
                   "requestedBy" => input["actor"]["id"], "requestedAt" => Time.now.utc.iso8601(3),
                   "reason" => input["reason"], "decidedBy" => nil, "change" => next_change }
      @approvals.create(approval)
      json(approval, 202)
    end

    def flag_in(env, key)
      @store.load(env)["flags"][key] or raise not_found("No flag \"#{key}\" in #{env}")
    end

    def query_environment(request)
      name = request.query["environment"]
      raise invalid("\"environment\" is required") if name.nil? || name.empty?

      environment(name)
    end
  end
end

require_relative "admin_api/meta_routes"
require_relative "admin_api/flag_routes"
require_relative "admin_api/audit_routes"
