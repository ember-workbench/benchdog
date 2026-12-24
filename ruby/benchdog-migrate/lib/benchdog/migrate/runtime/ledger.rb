# frozen_string_literal: true

require "digest"
require "json"
require "time"

module Benchdog
  module Migrate
    # The ledger: the tables in the app database that hold the state of each migration.
    # `benchdog migrate init` writes the migration that makes them.
    class Ledger
      MIGRATIONS = "benchdog_migrations"
      JOBS = "benchdog_migration_jobs"
      CHECKS = "benchdog_migration_checks"
      COUNTERS = "benchdog_migration_counters"
      WRITERS = "benchdog_migration_writers"
      EVENTS = "benchdog_migration_events"
      TOMBSTONES = "benchdog_migration_tombstones"

      attr_reader :db

      def initialize(db, clock: -> { Time.now.utc })
        @db = db
        @clock = clock
      end

      def now = @clock.call
      def installed? = db.table?(MIGRATIONS)

      def self.time(value)
        return nil if value.nil?

        value.is_a?(Time) ? value.utc : Time.parse("#{value} UTC").utc
      end

      def find(id) = db.select("SELECT * FROM #{MIGRATIONS} WHERE id = ?", [id.to_s]).first
      def all = db.select("SELECT * FROM #{MIGRATIONS} ORDER BY created_at, id")

      # Adds a migration in the planned phase.
      def create(manifest, actor)
        at = now
        db.transaction do
          db.exec(
            "INSERT INTO #{MIGRATIONS} (id, plan_hash, spec_version, shape, phase, status, phase_entered_at, " \
            "sync_mode, flag_key, owner, deadline, read_percent, created_at, updated_at) " \
            "VALUES (?, ?, ?, ?, 'planned', 'active', ?, ?, ?, ?, ?, 0, ?, ?)",
            [manifest.id, manifest.plan_hash, 1, manifest.shape, at, manifest.sync.fetch("mode"),
             manifest.flag, manifest.owner, manifest.deadline, at, at]
          )
          event(manifest.id, "create", [nil, "planned"], [nil, "active"], actor, at:)
        end
        find(manifest.id)
      end

      # Moves a migration from one state to the next state, with an event. It changes nothing
      # and gives false when another process moved the migration first.
      def apply(id, action:, from:, to:, actor:, approved_by: nil, reason: nil, read_percent: nil)
        at = now
        db.transaction do
          sets = ["phase = ?", "status = ?", "updated_at = ?"]
          binds = [to.fetch("phase"), to.fetch("status"), at]
          if to.fetch("phase") != from.fetch("phase")
            sets << "phase_entered_at = ?"
            binds << at
          end
          unless read_percent.nil?
            sets << "read_percent = ?"
            binds << read_percent
          end
          changed = db.exec(
            "UPDATE #{MIGRATIONS} SET #{sets.join(', ')} WHERE id = ? AND phase = ? AND status = ?",
            binds + [id.to_s, from.fetch("phase"), from.fetch("status")]
          )
          next false if changed.zero?

          event(id, action, [from.fetch("phase"), to.fetch("phase")], [from.fetch("status"), to.fetch("status")],
                actor, approved_by:, reason:, at:)
          true
        end
      end

      def ramp(id, percent, actor, reason: nil)
        row = find(id)
        db.transaction do
          db.exec("UPDATE #{MIGRATIONS} SET read_percent = ?, updated_at = ? WHERE id = ?", [percent, now, id.to_s])
          event(id, "ramp", [row["phase"], row["phase"]], [row["status"], row["status"]], actor,
                reason: reason || "read_percent #{row['read_percent']} to #{percent}")
        end
      end

      # An event that does not change the phase or the status: a request or its withdrawal.
      def note(id, action, row, to_phase, actor, reason: nil)
        db.transaction do
          event(id, action, [row["phase"], to_phase], [row["status"], row["status"]], actor, reason:)
        end
      end

      def finalized_by(id, who)
        db.exec("UPDATE #{MIGRATIONS} SET finalized_by = ?, updated_at = ? WHERE id = ?", [who, now, id.to_s])
      end

      def events(id) = db.select("SELECT * FROM #{EVENTS} WHERE migration_id = ? ORDER BY id", [id.to_s])

      # True when the hash of each event follows from the event before it.
      def events_valid?(id)
        prev = nil
        events(id).all? do |row|
          ok = row["hash"] == event_hash(prev, row.except("id", "hash").merge("at" => iso(row["at"])))
          prev = row["hash"]
          ok
        end
      end

      # --- Writers ---

      def heartbeat(id, service, build, ready:)
        at = now
        upsert(
          ["UPDATE #{WRITERS} SET dual_write_ready = ?, last_seen_at = ? WHERE migration_id = ? AND service = ? AND build = ?",
           [ready, at, id.to_s, service, build]],
          ["INSERT INTO #{WRITERS} (migration_id, service, build, dual_write_ready, last_seen_at) VALUES (?, ?, ?, ?, ?)",
           [id.to_s, service, build, ready, at]]
        )
      end

      def writers(id, since:)
        db.select("SELECT * FROM #{WRITERS} WHERE migration_id = ? AND last_seen_at >= ? ORDER BY service, build",
                  [id.to_s, since])
      end

      # --- Jobs ---

      def job(id, kind)
        db.select("SELECT * FROM #{JOBS} WHERE migration_id = ? AND kind = ? ORDER BY id DESC LIMIT 1",
                  [id.to_s, kind]).first
      end

      def jobs(id, kind)
        db.select("SELECT * FROM #{JOBS} WHERE migration_id = ? AND kind = ? ORDER BY id", [id.to_s, kind])
      end

      def create_job(id, kind, batch_size:)
        db.exec(
          "INSERT INTO #{JOBS} (migration_id, kind, status, batch_size, rows_done, attempts, updated_at) " \
          "VALUES (?, ?, 'pending', ?, 0, 0, ?)", [id.to_s, kind, batch_size, now]
        )
        job(id, kind)
      end

      def update_job(job_id, attrs)
        attrs = attrs.merge("updated_at" => now)
        # `cursor` is a reserved word of MySQL, so each name has quotes.
        set = attrs.keys.map { |name| "#{db.connection.quote_column_name(name)} = ?" }.join(", ")
        db.exec("UPDATE #{JOBS} SET #{set} WHERE id = ?", attrs.values + [job_id])
      end

      # Stops each job of a migration that did not end. A retreat to backfilling uses it.
      def cancel_jobs(id, kind)
        db.exec(
          "UPDATE #{JOBS} SET status = 'cancelled', updated_at = ? WHERE migration_id = ? AND kind = ? " \
          "AND status NOT IN ('cancelled')", [now, id.to_s, kind]
        )
      end

      # --- Checks and counters ---

      def add_check(id, kind:, direction:, rows_compared:, mismatches:, name: nil, sample_keys: [])
        db.exec(
          "INSERT INTO #{CHECKS} (migration_id, kind, direction, name, rows_compared, mismatches, sample_keys, ran_at) " \
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          [id.to_s, kind, direction, name, rows_compared, mismatches, JSON.generate(sample_keys.first(20).map(&:to_s)),
           now]
        )
      end

      # The newest checks of a migration.
      def checks(id, limit)
        db.select("SELECT * FROM #{CHECKS} WHERE migration_id = ? ORDER BY id DESC LIMIT #{Integer(limit)}", [id.to_s])
      end

      # The last check of each name, for a kind and a direction, that ran at or after `since`.
      def latest_checks(id, kind:, direction:, since: nil)
        rows = db.select(
          "SELECT * FROM #{CHECKS} WHERE migration_id = ? AND kind = ? AND direction = ? ORDER BY id",
          [id.to_s, kind, direction]
        )
        rows = rows.select { |row| Ledger.time(row["ran_at"]) >= since } if since
        rows.group_by { |row| row["name"] }.values.map(&:last)
      end

      # Adds to the counter of the current hour.
      def bump(id, kind:, direction:, compared:, mismatches:)
        bucket = Time.at((now.to_i / 3600) * 3600).utc
        keys = [id.to_s, kind, direction, bucket]
        upsert(
          ["UPDATE #{COUNTERS} SET compared = compared + ?, mismatches = mismatches + ? " \
           "WHERE migration_id = ? AND kind = ? AND direction = ? AND bucket_at = ?", [compared, mismatches] + keys],
          ["INSERT INTO #{COUNTERS} (migration_id, kind, direction, bucket_at, compared, mismatches) " \
           "VALUES (?, ?, ?, ?, ?, ?)", keys + [compared, mismatches]]
        )
      end

      # Updates the row, or inserts it when there is none. Each try is in a savepoint: a
      # unique violation from a concurrent insert does not abort the transaction of the caller.
      # `key` is a reserved word of MySQL.
      def key_column = db.connection.quote_column_name("key")

      def upsert(update, insert)
        tries = 0
        begin
          db.transaction do
            db.exec(*insert) if db.exec(*update).zero?
          end
        rescue ::ActiveRecord::RecordNotUnique
          raise if (tries += 1) > 3

          retry
        end
      end

      # --- Tombstones ---

      # Records that a row went away while the migration ran.
      def tombstone(id, key)
        at = now
        upsert(
          ["UPDATE #{TOMBSTONES} SET deleted_at = ? WHERE migration_id = ? AND #{key_column} = ?", [at, id.to_s, key.to_s]],
          ["INSERT INTO #{TOMBSTONES} (migration_id, #{key_column}, deleted_at) VALUES (?, ?, ?)", [id.to_s, key.to_s, at]]
        )
      end

      def tombstones(id)
        db.select("SELECT #{key_column} AS k FROM #{TOMBSTONES} WHERE migration_id = ? ORDER BY id", [id.to_s])
          .map { |row| row["k"] }
      end

      def reset_counters(id, kind)
        db.exec("DELETE FROM #{COUNTERS} WHERE migration_id = ? AND kind = ?", [id.to_s, kind])
      end

      # The sum of the counters from the hour of `since`.
      def counter(id, kind:, direction:, since:)
        from = Time.at((since.to_i / 3600) * 3600).utc
        row = db.select(
          "SELECT COALESCE(SUM(compared), 0) AS compared, COALESCE(SUM(mismatches), 0) AS mismatches " \
          "FROM #{COUNTERS} WHERE migration_id = ? AND kind = ? AND direction = ? AND bucket_at >= ?",
          [id.to_s, kind, direction, from]
        ).first
        { "compared" => row["compared"].to_i, "mismatches" => row["mismatches"].to_i }
      end

      private

      def iso(value) = Ledger.time(value).strftime("%Y-%m-%dT%H:%M:%S.%6NZ")

      def event_hash(prev, fields)
        Digest::SHA256.hexdigest("#{prev}\n#{JSON.generate(fields.sort.to_h)}")
      end

      def event(id, action, phases, statuses, actor, approved_by: nil, reason: nil, at: now)
        fields = {
          "migration_id" => id.to_s, "action" => action, "from_phase" => phases[0], "to_phase" => phases[1],
          "from_status" => statuses[0], "to_status" => statuses[1], "actor_kind" => actor.fetch("kind"),
          "actor_id" => actor.fetch("id"), "approved_by" => approved_by, "reason" => reason
        }
        prev = db.value("SELECT hash FROM #{EVENTS} WHERE migration_id = ? ORDER BY id DESC LIMIT 1", [id.to_s])
        hash = event_hash(prev, fields.merge("at" => iso(at)))
        columns = fields.keys + %w[hash at]
        db.exec("INSERT INTO #{EVENTS} (#{columns.join(', ')}) VALUES (#{columns.map { '?' }.join(', ')})",
                fields.values + [hash, at])
        db.exec("UPDATE #{MIGRATIONS} SET last_audit_hash = ? WHERE id = ?", [hash, id.to_s])
      end
    end
  end
end
