# frozen_string_literal: true

require_relative "support"

# The same plan on each engine, with the sync triggers of the compiler.
PLANS = { "postgres" => "trigger_normalize_email", "sqlite" => "sqlite_normalize_email",
          "mysql" => "mysql_normalize_email" }.freeze

PLANS.each do |engine, id|
  skip = RuntimeSupport::ENGINES[engine] ? false : "No database for #{engine}"

  RSpec.describe "the runtime on #{engine}, with sync triggers", skip: do
    let(:ana) { { "kind" => "person", "id" => "ana" } }
    let(:manifest) { RuntimeSupport.manifest(id, model: "RuntimeSupport::User", policy: { "shadowReads" => false }) }
    let(:runtime) { RuntimeSupport.runtime(manifest, {}) }
    let(:control) { Benchdog::Migrate.control(id) }
    let(:user) { RuntimeSupport::User }
    let(:db) { ActiveRecord::Base.connection }
    let(:dir) { "#{id}/expected/db/migrate" }

    def row(key) = db.select_one("SELECT email, email_normalized FROM users WHERE id = #{Integer(key)}").values

    before do
      RuntimeSupport.connect(engine)
      runtime
      db.execute("INSERT INTO users (email) VALUES (' Old@Example.com ')")
      control.register(ana)
      RuntimeSupport.migrate("#{dir}/20261212070000_benchdog_#{id}_expand.rb")
      runtime.heartbeat!
    end

    after { ActiveRecord::Base.connection_pool.disconnect! }

    it "keeps the two sides equal for a write that does not go through the app" do
      db.execute("INSERT INTO users (id, email) VALUES (102, ' New@Example.com')")
      expect(row(102)).to eq([" New@Example.com", "new@example.com"])
      db.execute("UPDATE users SET email = 'Next@Example.com' WHERE id = 102")
      expect(row(102)).to eq(["Next@Example.com", "next@example.com"])
      # A write to the new side only: the old side follows it.
      db.execute("UPDATE users SET email_normalized = 'only@new.side' WHERE id = 102")
      expect(row(102)).to eq(["only@new.side", "only@new.side"])
      db.execute("INSERT INTO users (id, email_normalized) VALUES (103, 'new@code.io')")
      expect(row(103)).to eq(["new@code.io", "new@code.io"])
      # A write to both sides stays as it is.
      db.execute("UPDATE users SET email = 'A@b.c', email_normalized = 'x@y.z' WHERE id = 102")
      expect(row(102)).to eq(["A@b.c", "x@y.z"])
    end

    it "does not change the old side when the backfill sets the new side" do
      3.times { control.advance(actor: ana) }
      expect(Benchdog::Migrate.backfill_runner(id, sleeper: ->(_) {}).run).to eq(:done)
      expect(row(1)).to eq([" Old@Example.com ", "old@example.com"])
      control.advance(actor: ana)
      checks = Benchdog::Migrate.verifier(id).run
      expect(checks.map { |check| check["mismatches"] }).to eq([0, 0, 0])
      expect(control.advance(actor: ana)).to include("phase" => "reads_ramping")
    end

    it "writes through the model in each phase" do
      2.times { control.advance(actor: ana) }
      eve = user.create!(email: " EVE@example.com")
      expect(eve.reload.email_normalized).to eq("eve@example.com")
      eve.update!(email: "Eva@example.com")
      expect(eve.reload.email_normalized).to eq("eva@example.com")
    end

    it "removes the triggers on a rollback" do
      control.rollback(actor: ana)
      db.execute("INSERT INTO users (id, email) VALUES (109, 'No@Sync.io')")
      expect(row(109)).to eq(["No@Sync.io", nil])
    end

    it "removes the triggers and the old column in the contract migration" do
      3.times { control.advance(actor: ana) }
      Benchdog::Migrate.backfill_runner(id, sleeper: ->(_) {}).run
      control.advance(actor: ana)
      Benchdog::Migrate.verifier(id).run
      control.advance(actor: ana)
      control.ramp(100, actor: ana)
      control.advance(actor: ana, approval: "ben")
      # After the cut over, a write to the new side with a wrong old side is a mismatch.
      db.execute("UPDATE users SET email = 'wrong@old.side', email_normalized = 'right@new.side' WHERE id = 1")
      expect(Benchdog::Migrate.verifier(id).run("reverse").last).to include("mismatches" => 1, "sampleKeys" => [1])
      db.execute("UPDATE users SET email = ' Old@Example.com ', email_normalized = 'old@example.com' WHERE id = 1")
      Benchdog::Migrate.verifier(id).run("reverse")
      control.auto_advance
      runtime.config.clock = -> { Time.now.utc + (25 * 3600) }
      Benchdog::Migrate.verifier(id).run("reverse")
      user.ignored_columns = ["email"]
      user.reset_column_information
      control.advance(actor: ana, approval: "ben", attest: { "referenceCount" => 0 })
      RuntimeSupport.migrate("#{dir}/20261212070001_benchdog_#{id}_contract.rb")
      expect(runtime.ledger.find(id)["phase"]).to eq("contracted")
      expect(db.column_exists?(:users, :email)).to be(false)
      db.execute("INSERT INTO users (id, email_normalized) VALUES (107, 'after@contract.io')")
      expect(db.select_value("SELECT email_normalized FROM users WHERE id = 107")).to eq("after@contract.io")
    end
  end
end
