# frozen_string_literal: true

require "zlib"

module Benchdog
  module Migrate
    # The settings of the runtime. `Benchdog::Migrate.configure` gives it to a block.
    class Config
      # manifest_dir: the directory of the *.lock.json files.
      # service, build: the name and the build of this process, for the writer rows.
      # cache_ttl: how long, in seconds, a process keeps the phase of a migration.
      # writer_ttl: how long, in seconds, a writer row counts as a live process.
      # signals: a callable. It gets the manifest and gives the throttle signals of SPEC backfill.
      # variant: a callable. It gets (manifest, state, key) and gives "old", "shadow", "new" or nil.
      # on_shadow: a callable. It gets (id, compared, mismatches) after each batch of shadow
      #   reads. Use it to send the mismatch count to Benchdog Observe:
      #   config.on_shadow = ->(id, compared, mismatches) {
      #     tracker.track("migrate.shadow", "migration" => id, "compared" => compared, "mismatches" => mismatches)
      #   }
      attr_accessor :manifest_dir, :service, :build, :cache_ttl, :writer_ttl, :heartbeat_every,
                    :signals, :variant, :clock, :logger, :connection, :on_shadow

      def initialize
        @cache_ttl = 5
        @writer_ttl = 90
        @heartbeat_every = 30
        @clock = -> { Time.now.utc }
        @service = "app"
        @build = ENV["BENCHDOG_BUILD"] || "dev"
      end
    end

    # The state of one process: the manifests, the phase cache and the shadow counters.
    class Runtime
      PLANNED = { "phase" => "planned", "status" => "active", "read_percent" => 0 }.freeze
      FLUSH_COUNT = 100
      FLUSH_SECONDS = 5

      attr_reader :config, :manifests, :db, :ledger

      def initialize(config = Config.new)
        @config = config
        @manifests = {}
        @db = Db.new { config.connection ? config.connection.call : ::ActiveRecord::Base.connection }
        @ledger = Ledger.new(@db, clock: -> { config.clock.call })
        @cache = {}
        @shadow = Hash.new { |hash, id| hash[id] = [0, 0] }
        @shadow_at = monotonic
        @lock = Mutex.new
        @installed = false
      end

      def register(manifest)
        @manifests[manifest.id] = manifest
      end

      def load_manifests(dir = config.manifest_dir)
        return [] if dir.nil? || !Dir.exist?(dir)

        Manifest.load_dir(dir).each { |manifest| register(manifest) }
      end

      def manifest(id)
        @manifests.fetch(id.to_s) do
          raise Error, "No manifest for the migration #{id}. Run `benchdog migrate compile`."
        end
      end

      # The phase, the status and the read percent of a migration, from the cache. A migration
      # that is not in the ledger is in the planned phase: the app uses only the old side.
      def state(id)
        id = id.to_s
        entry = @lock.synchronize { @cache[id] }
        return entry[1] if entry && monotonic - entry[0] < config.cache_ttl

        fresh_state(id)
      end

      def fresh_state(id)
        id = id.to_s
        row = ledger_installed? ? ledger.find(id) : nil
        state = row ? row.slice("phase", "status").merge("read_percent" => row["read_percent"].to_i) : PLANNED
        @lock.synchronize { @cache[id] = [monotonic, state] }
        state
      end

      def expire!(id = nil)
        @lock.synchronize { id ? @cache.delete(id.to_s) : @cache.clear }
      end

      # What the app does now for a migration: the write mode, the authority and the read mode.
      def mode(id, key: nil)
        state = state(id)
        Migrate.behaviour(state["phase"], state["status"], variant(manifest(id), state, key))
      end

      def variant(manifest, state, key)
        return config.variant.call(manifest, state, key) if config.variant

        case state["phase"]
        when "verifying" then "shadow"
        when "reads_ramping" then bucket(manifest.id, key) < state["read_percent"] ? "new" : "shadow"
        when "cut_over", "soaking" then "new"
        end
      end

      # A number from 0 to 99 for a key. A key is in the same bucket each time.
      def bucket(id, key)
        return rand(100) if key.nil?

        Zlib.crc32("#{id}:#{key}") % 100
      end

      # Reads a value. `old` and `new` are callables that read each side. In the shadow mode the
      # app gets the old value, and the runtime compares it with the new value.
      def read(id, old:, new:, key: nil)
        case mode(id, key:)["read"]
        when "new" then new.call
        when "shadow"
          value = old.call
          shadow_compare(id, value, new)
          value
        else old.call
        end
      end

      def flush_shadow!
        counts = @lock.synchronize do
          taken = @shadow.dup
          @shadow.clear
          @shadow_at = monotonic
          taken
        end
        counts.each do |id, (compared, mismatches)|
          ledger.bump(id, kind: "shadow", direction: "forward", compared:, mismatches:)
          config.on_shadow&.call(id, compared, mismatches)
        end
      end

      # Tells the ledger that this process is live, for each migration that did not end.
      def heartbeat!
        return unless ledger_installed?

        ledger.all.each do |row|
          next if TERMINAL.include?(row["phase"])

          manifest = @manifests[row["id"]]
          ready = !manifest.nil? && manifest.plan_hash == row["plan_hash"] && Model.installed?(manifest)
          ledger.heartbeat(row["id"], config.service, config.build, ready:)
        end
        flush_shadow!
        guard_reads
      end

      # Runs the guard of the reads for each migration that this process has.
      def guard_reads
        @manifests.each_value do |manifest|
          Control.new(self, manifest).guard_reads if ledger.find(manifest.id)
        end
      end

      def start_heartbeat
        @start_heartbeat ||= Thread.new do
          loop do
            begin
              ::ActiveRecord::Base.connection_pool.with_connection { heartbeat! }
            rescue StandardError => e
              config.logger&.warn("Benchdog Migrate: the heartbeat failed: #{e.message}")
            end
            sleep(config.heartbeat_every)
          end
        end
      end

      # Adds the dual-write hooks to the model of each manifest.
      def install_models
        @manifests.each_value do |manifest|
          install_model(manifest, manifest.model_name, :source)
          install_model(manifest, manifest.target_model_name, :target) if manifest.two_tables?
        end
      end

      def install_model(manifest, name, side)
        return unless name && Object.const_defined?(name)

        Model.install(self, manifest, Object.const_get(name), side:)
      end

      def signals(manifest)
        base = Signals.read(db)
        config.signals ? base.merge(config.signals.call(manifest) || {}) : base
      end

      private

      def monotonic = Process.clock_gettime(Process::CLOCK_MONOTONIC)

      def ledger_installed?
        @ledger_installed ||= ledger.installed?
      end

      def shadow_compare(id, value, new)
        match = begin
          Migrate.compare_values(plain(value), plain(new.call), manifest(id).compare)
        rescue StandardError
          false
        end
        flush = @lock.synchronize do
          counts = @shadow[id.to_s]
          counts[0] += 1
          counts[1] += 1 unless match
          @shadow.values.sum(&:first) >= FLUSH_COUNT || monotonic - @shadow_at >= FLUSH_SECONDS
        end
        flush_shadow! if flush
      end

      # The compare rules read JSON values.
      def plain(value)
        case value
        when Hash then value.to_h { |key, item| [key.to_s, plain(item)] }
        when Array then value.map { |item| plain(item) }
        when Time then value.utc.strftime("%Y-%m-%dT%H:%M:%S.%6NZ")
        when String, Numeric, true, false, nil then value
        else value.to_s
        end
      end
    end

    # The throttle signals that the database gives.
    module Signals
      module_function

      def read(db)
        return {} unless db.numbered?

        # A savepoint: a failure here does not abort the transaction of the caller.
        db.transaction do
          lag = db.value("SELECT max(extract(epoch FROM replay_lag) * 1000) FROM pg_stat_replication")
          waits = db.value("SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock'")
          # The load is the part of the connection limit that runs a statement now.
          load = db.value("SELECT (SELECT count(*) FROM pg_stat_activity WHERE state = 'active')::float8 / " \
                          "current_setting('max_connections')::float8")
          { "replicationLagMs" => lag&.to_f, "lockWaits" => waits.to_i, "load" => load&.to_f }.compact
        end
      rescue StandardError
        {}
      end
    end
  end
end
