# frozen_string_literal: true

require "json"

module Benchdog
  module Migrate
    # The backfill runner. It copies the old side to the new side in key ranges. The cursor of
    # the job moves in the transaction of each batch, so a batch runs one time.
    class BackfillRunner
      MAX_ATTEMPTS = 3

      def initialize(runtime, manifest, sleeper: ->(ms) { sleep(ms / 1000.0) })
        @runtime = runtime
        @manifest = manifest
        @sleeper = sleeper
        @sync = Sync.new(runtime, manifest)
      end

      # Runs batches. It gives :done, :stopped (the phase or the status does not permit the
      # backfill), :paused, :failed or :budget (the time or the batch limit ended).
      def run(budget_seconds: nil, max_batches: nil)
        started = clock
        batches = 0
        last_ms = nil
        loop do
          return :stopped unless backfill_phase?

          job = current_job
          return finish if job["status"] == "succeeded"

          decision = Migrate.next_batch({ "batchSize" => job["batch_size"].to_i }, @manifest.backfill,
                                        @runtime.signals(@manifest).merge("lastBatchMs" => last_ms).compact)
          case decision["action"]
          when "pause" then return pause(job, decision["reason"])
          when "wait"
            ledger.update_job(job["id"], "throttle_reason" => decision["reason"])
            @sleeper.call(decision["sleepMs"])
          else
            before = clock
            outcome = attempt(job, decision["batchSize"])
            return outcome if outcome == :failed
            return finish if outcome == :done

            last_ms = ((clock - before) * 1000).round if outcome == :ran
            batches += 1
            @sleeper.call(decision["sleepMs"]) if decision["sleepMs"].positive?
          end
          return :budget if (max_batches && batches >= max_batches) ||
                            (budget_seconds && clock - started >= budget_seconds)
        end
      end

      # The pass before the verify phase: it copies the rows that came after the end of the job.
      def finalize(who)
        job = ledger.job(id, "backfill")
        raise Error, "The backfill of #{id} did not end." unless job && job["status"] == "succeeded"

        loop { break if batch(ledger.job(id, "backfill"), job["batch_size"].to_i) == :done }
        ledger.finalized_by(id, who)
      end

      # One range. It gives :done when there are no more rows.
      def batch(job, size)
        lo = job["cursor"] && JSON.parse(job["cursor"])
        hi = range_end(lo, size)
        if hi.nil?
          ledger.update_job(job["id"], "status" => "succeeded", "finished_at" => ledger.now, "throttle_reason" => nil)
          return :done
        end
        db.transaction do
          rows = copy(lo, hi)
          ledger.update_job(job["id"], "cursor" => JSON.generate(hi), "rows_done" => job["rows_done"].to_i + rows,
                                       "batch_size" => size, "status" => "running", "attempts" => 0,
                                       "throttle_reason" => nil, "last_error" => nil)
        end
        :ran
      end

      private

      def id = @manifest.id
      def db = @runtime.db
      def ledger = @runtime.ledger
      def clock = Process.clock_gettime(Process::CLOCK_MONOTONIC)

      def backfill_phase?
        state = @runtime.fresh_state(id)
        Migrate.behaviour(state["phase"], state["status"], nil)["backfill"]
      end

      def current_job
        job = ledger.job(id, "backfill")
        if job.nil? || job["status"] == "cancelled"
          job = ledger.create_job(id, "backfill",
                                  batch_size: @manifest.backfill["batch"])
        end
        if job["started_at"].nil?
          total = db.run(@manifest.statement("total")).first["n"].to_i
          ledger.update_job(job["id"], "started_at" => ledger.now, "rows_total" => total, "status" => "running")
        end
        job
      end

      def range_end(low, size)
        row = if low.nil?
                db.run(@manifest.statement("rangeEndFirst"), "limit" => size)
              else
                db.run(@manifest.statement("rangeEnd"), "lo" => low, "limit" => size)
              end
        row.first["hi"]
      end

      def copy(low, high)
        suffix = low.nil? ? "First" : ""
        binds = { "lo" => low, "hi" => high }
        hook = @manifest.hook("forward")
        return db.run_update(@manifest.statement("backfillForward#{suffix}"), binds) if hook.nil?

        rows = db.run(@manifest.statement("lockRange#{suffix}"), binds).to_a
        rows.each { |row| @sync.write_hook(row, hook, "forward") }
        rows.size
      end

      def attempt(job, size)
        batch(job, size)
      rescue StandardError => e
        attempts = job["attempts"].to_i + 1
        failed = attempts >= MAX_ATTEMPTS
        ledger.update_job(job["id"], "attempts" => attempts, "last_error" => "#{e.class}: #{e.message}"[0, 2000],
                                     "status" => failed ? "failed" : "running")
        if failed
          control.change("fail", actor: Control::AUTOMATION, reason: "backfill: #{e.message}"[0, 500])
          return :failed
        end
        @sleeper.call(@manifest.backfill["backoffMs"])
        :retry
      end

      def pause(job, reason)
        ledger.update_job(job["id"], "throttle_reason" => reason)
        control.change("pause", actor: Control::AUTOMATION, reason: "backfill: #{reason}")
        :paused
      end

      def finish
        control.auto_advance
        :done
      end

      def control = Control.new(@runtime, @manifest)
    end
  end
end
