# frozen_string_literal: true

require_relative "support"

RSpec.describe "the runtime on PostgreSQL", skip: RuntimeSupport::SKIP do
  let(:ana) { { "kind" => "person", "id" => "ana" } }
  let(:offset) { { seconds: 0 } }
  let(:customer) { RuntimeSupport::Customer }
  let(:user) { RuntimeSupport::User }

  before { RuntimeSupport.connect }

  def refused(code, missing = nil)
    yield
    raise "The action was not refused."
  rescue Benchdog::Migrate::Refused => e
    expect(e.code).to eq(code)
    expect(e.missing).to include(*missing) if missing
  end

  def phase(id) = Benchdog::Migrate.runtime.ledger.find(id).values_at("phase", "status")

  describe "split_customer_name: a hook forward, an expression in reverse" do
    let(:id) { "split_customer_name" }
    let(:manifest) do
      RuntimeSupport.manifest(id, model: "RuntimeSupport::Customer", backfill: { "batch" => 100, "sleepMs" => 0 },
                                  policy: { "minSamples" => 3 })
    end
    let(:runtime) { RuntimeSupport.runtime(manifest, offset) }
    let(:control) { Benchdog::Migrate.control(id) }

    it "goes from planned to closed" do
      runtime
      customer.insert_all((1..250).map { |n| { name: "First#{n} Last#{n}" } })
      expect(RuntimeSupport.cli("plan").first).to eq(0)
      expect(phase(id)).to eq(%w[planned active])

      # Expand.
      refused("gate_failed", ["expand_applied"]) { control.advance(actor: ana) }
      RuntimeSupport.migrate("#{id}/expected/db/migrate/20261212070000_benchdog_split_customer_name_expand.rb")
      control.advance(actor: ana)
      old = customer.create!(name: "Old Only")
      expect(old.reload.first_name).to be_nil

      # Dual write: the gate needs a live writer that has the hooks.
      refused("gate_failed", ["writers_ready"]) { control.advance(actor: ana) }
      refused("person_required") { control.advance(actor: Benchdog::Migrate::Control::AUTOMATION) }
      runtime.heartbeat!
      control.advance(actor: ana)
      ada = customer.create!(name: "Ada Lovelace")
      expect(ada.reload.attributes.values_at("first_name", "last_name")).to eq(%w[Ada Lovelace])
      ada.update!(name: "Ada King")
      expect(ada.reload.last_name).to eq("King")

      # The writes that do not run the callbacks.
      customer.where(id: ada.id).update_all(name: "Grace Hopper")
      expect(ada.reload.first_name).to eq("Grace")
      ada.update_columns(name: "Mary Shelley")
      expect(ada.last_name).to eq("Shelley")
      customer.insert_all([{ name: "Bulk Insert" }])
      expect(customer.find_by(name: "Bulk Insert").last_name).to eq("Insert")

      # Backfill.
      control.advance(actor: ana)
      expect(Benchdog::Migrate.backfill_runner(id, sleeper: ->(_) {}).run(max_batches: 1)).to eq(:budget)
      expect(customer.where(first_name: nil).count).to be > 100
      expect(Benchdog::Migrate.backfill_runner(id, sleeper: ->(_) {}).run).to eq(:done)
      expect(phase(id)).to eq(%w[backfilled active])
      expect(customer.where(first_name: nil).count).to eq(0)
      expect(old.reload.last_name).to eq("Only")
      job = runtime.ledger.job(id, "backfill")
      expect(job.values_at("status", "rows_done", "rows_total")).to eq(["succeeded", 253, 253])

      # Verify: shadow reads and the offline checks.
      control.advance(actor: ana)
      expect(runtime.ledger.find(id)["finalized_by"]).to eq("ana")
      refused("gate_failed", %w[invariants_passed full_diff_passed shadow_mismatches]) { control.advance(actor: ana) }
      4.times do
        value = Benchdog::Migrate.read(id, key: ada.id, old: -> { ada.name },
                                           new: -> { "#{ada.first_name} #{ada.last_name}" })
        expect(value).to eq("Mary Shelley")
      end
      runtime.flush_shadow!
      expect(control.facts["shadow"]).to eq("compared" => 4, "mismatches" => 0)
      code, out = RuntimeSupport.cli("verify", id)
      expect([code, out]).to eq([0, "invariant invariant1: 0 mismatches in 253 rows\n" \
                                    "full_diff forward: 0 mismatches in 253 rows\n"])

      # Ramp and cut over. The cut over needs a second person.
      control.advance(actor: ana)
      expect(Benchdog::Migrate.mode_of(id, key: 1)["read"]).to eq("shadow")
      refused("gate_failed", ["reads_at_100"]) { control.advance(actor: ana, approval: "ben") }
      control.ramp(100, actor: ana)
      expect(Benchdog::Migrate.mode_of(id, key: 1)["read"]).to eq("new")
      refused("approval_required") { control.advance(actor: ana) }
      refused("self_approval") { control.advance(actor: ana, approval: "ana") }
      control.advance(actor: ana, approval: "ben")
      expect(Benchdog::Migrate.mode_of(id)).to include("write" => "both", "authority" => "new", "read" => "new")

      # The new side has the authority: the reverse dual write keeps the old column.
      ada.update!(first_name: "Emmy", last_name: "Noether")
      expect(ada.name).to eq("Emmy Noether")
      expect(ada.reload.name).to eq("Emmy Noether")
      expect(control.auto_advance).to be_nil
      expect(RuntimeSupport.cli("verify", id, "--direction", "reverse").first).to eq(0)
      expect(control.auto_advance).to include("phase" => "soaking")

      # Soak, then the cleanup.
      attest = { "referenceCount" => 0 }
      refused("gate_failed", %w[soak_elapsed reverse_mismatches cleanup_deployed]) do
        control.advance(actor: ana, approval: "ben", attest:)
      end
      offset[:seconds] = 25 * 3600
      Benchdog::Migrate.verifier(id).run("reverse")
      customer.ignored_columns = ["name"]
      customer.reset_column_information
      expect { Benchdog::Migrate.guard!(id, phase: "cleanup_merged", plan_hash: manifest.plan_hash) }
        .to raise_error(Benchdog::Migrate::Error, /soaking/)
      control.advance(actor: ana, approval: "ben", attest:)
      expect(Benchdog::Migrate.mode_of(id)).to include("write" => "new", "read" => "new")

      # Contract: the generated migration has the ledger guard, and it moves the phase.
      RuntimeSupport.migrate("#{id}/expected/db/migrate/20261212070001_benchdog_split_customer_name_contract.rb")
      expect(ActiveRecord::Base.connection.column_exists?(:customers, :name)).to be(false)
      expect(phase(id)).to eq(%w[contracted active])
      expect(RuntimeSupport.cli("advance", id, "--automation").first).to eq(1)
      code, out = RuntimeSupport.cli("advance", id, "--automation", "--flag-archived", "--scaffolding-removed")
      expect([code, out]).to eq([0, "closed (active)\n"])

      # The audit trail.
      expect(runtime.ledger.events(id).count { |event| event["action"] == "ramp" }).to eq(1)
      events = runtime.ledger.events(id).reject { |event| event["action"] == "ramp" }
      expect(events.map { |event| event["to_phase"] }).to eq(["planned", *Benchdog::Migrate::PHASES[1..]])
      expect(events.find { |event| event["to_phase"] == "cut_over" }["approved_by"]).to eq("ben")
      expect(runtime.ledger.events_valid?(id)).to be(true)
      runtime.db.exec("UPDATE benchdog_migration_events SET actor_id = 'eve' WHERE to_phase = 'cut_over'")
      expect(runtime.ledger.events_valid?(id)).to be(false)
      expect(RuntimeSupport.cli("status", id, "--json").first).to eq(0)
    end

    it "stops the backfill after three failures, and a person starts it again" do
      runtime
      customer.insert_all([{ name: "A B" }, { name: "C D" }])
      control.register(ana)
      RuntimeSupport.migrate("#{id}/expected/db/migrate/20261212070000_benchdog_split_customer_name_expand.rb")
      runtime.heartbeat!
      3.times { control.advance(actor: ana) }
      allow(RuntimeSupport::SplitName).to receive(:call).and_raise("no")
      expect(Benchdog::Migrate.backfill_runner(id, sleeper: ->(_) {}).run).to eq(:failed)
      expect(phase(id)).to eq(%w[backfilling failed])
      expect(runtime.ledger.job(id, "backfill")["last_error"]).to eq("RuntimeError: no")
      expect(customer.where.not(first_name: nil).count).to eq(0)
      allow(RuntimeSupport::SplitName).to receive(:call).and_call_original
      refused("person_required") { control.change("retry", actor: Benchdog::Migrate::Control::AUTOMATION) }
      control.change("retry", actor: ana)
      expect(Benchdog::Migrate.backfill_runner(id, sleeper: ->(_) {}).run).to eq(:done)
      expect(customer.where(first_name: nil).count).to eq(0)
    end

    it "pauses the backfill when the Observe guard shows harm" do
      runtime.config.signals = ->(_) { { "observeGuard" => "harm" } }
      customer.create!(name: "A B")
      control.register(ana)
      RuntimeSupport.migrate("#{id}/expected/db/migrate/20261212070000_benchdog_split_customer_name_expand.rb")
      runtime.heartbeat!
      3.times { control.advance(actor: ana) }
      expect(Benchdog::Migrate.backfill_runner(id, sleeper: ->(_) {}).run).to eq(:paused)
      expect(phase(id)).to eq(%w[backfilling paused])
      expect(Benchdog::Migrate.backfill_runner(id).run).to eq(:stopped)
    end

    it "does not count a writer that has no hooks, and rolls back" do
      runtime
      control.register(ana)
      RuntimeSupport.migrate("#{id}/expected/db/migrate/20261212070000_benchdog_split_customer_name_expand.rb")
      control.advance(actor: ana)
      runtime.ledger.heartbeat(id, "app", "b0", ready: false)
      runtime.heartbeat!
      refused("gate_failed", ["writers_ready"]) { control.advance(actor: ana) }
      control.rollback(actor: ana, reason: "not now")
      expect(phase(id)).to eq(%w[rolled_back active])
      expect(customer.create!(name: "A B").reload.first_name).to be_nil
      refused("terminal") { control.advance(actor: ana) }
    end
  end

  describe "normalize_email: expressions in both directions" do
    let(:id) { "normalize_email" }
    let(:manifest) { RuntimeSupport.manifest(id, model: "RuntimeSupport::User", policy: { "shadowReads" => false }) }
    let(:runtime) { RuntimeSupport.runtime(manifest, offset) }
    let(:control) { Benchdog::Migrate.control(id) }

    before do
      runtime
      user.insert_all([{ email: " Ana@Example.com " }, { email: "ben@example.com" }])
      control.register(ana)
      RuntimeSupport.migrate("#{id}/expected/db/migrate/20261212070000_benchdog_normalize_email_expand.rb")
      runtime.heartbeat!
      2.times { control.advance(actor: ana) }
    end

    it "writes both sides in the database, and finds a row that breaks an invariant" do
      eve = user.create!(email: " EVE@example.com")
      expect(eve.email_normalized).to eq("eve@example.com")
      expect(eve.changed?).to be(false)
      user.where(id: eve.id).update_all("email = upper(email)")
      expect(eve.reload.email_normalized).to eq("eve@example.com")

      control.advance(actor: ana)
      expect(Benchdog::Migrate.backfill_runner(id, sleeper: ->(_) {}).run).to eq(:done)
      expect(user.order(:id).pluck(:email_normalized)).to eq(%w[ana@example.com ben@example.com eve@example.com])
      control.advance(actor: ana)

      bad = user.create!(email: "N/A")
      checks = Benchdog::Migrate.verifier(id).run
      expect(checks.map { |check| check["mismatches"] }).to eq([0, 1, 0])
      expect(checks[1]["sampleKeys"]).to eq([bad.id])
      refused("gate_failed", %w[invariants_passed offline_mismatches]) { control.advance(actor: ana) }

      # Back to the backfill: a new job, and the old checks do not count.
      bad.destroy!
      control.retreat(to: "backfilling", actor: ana)
      expect(runtime.ledger.jobs(id, "backfill").map { |job| job["status"] }).to eq(%w[cancelled pending])
      expect(Benchdog::Migrate.backfill_runner(id, sleeper: ->(_) {}).run).to eq(:done)
      control.advance(actor: ana)
      refused("gate_failed", ["invariants_passed"]) { control.advance(actor: ana) }
      Benchdog::Migrate.verifier(id).run
      control.advance(actor: ana)
      expect(phase(id)).to eq(%w[reads_ramping active])
    end

    it "keeps the dual write and refuses an advance while the migration is paused" do
      expect(phase(id)).to eq(%w[dual_writing active])
      control.change("pause", actor: ana)
      expect(user.create!(email: "X@y.z").email_normalized).to eq("x@y.z")
      refused("not_active") { control.advance(actor: ana) }
      control.change("resume", actor: ana)
      expect(phase(id)).to eq(%w[dual_writing active])
    end
  end
end
