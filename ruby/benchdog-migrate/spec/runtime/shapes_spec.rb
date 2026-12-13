# frozen_string_literal: true

require_relative "support"

# The plans with two tables: a field that moves to a different table, and a table rewrite.
module ShapeModels
  class User < ActiveRecord::Base
    self.table_name = "users"
  end

  class Profile < ActiveRecord::Base
    self.table_name = "profiles"
  end

  class Customer < ActiveRecord::Base
    self.table_name = "customers"
  end

  class Client < ActiveRecord::Base
    self.table_name = "clients"
  end

  # The forward hook of a spec: the same result as the expression of the plan.
  module CleanEmail
    def self.call(row) = { "email" => row["email"]&.strip&.downcase }
  end
end

RSpec.describe "the runtime with two tables", skip: RuntimeSupport::SKIP do
  let(:ana) { { "kind" => "person", "id" => "ana" } }
  let(:offset) { { seconds: 0 } }
  let(:db) { ActiveRecord::Base.connection }
  let(:control) { Benchdog::Migrate.control(id) }
  let(:models) { [ShapeModels::User, ShapeModels::Profile, ShapeModels::Customer, ShapeModels::Client] }

  def phase(id) = Benchdog::Migrate.runtime.ledger.find(id).values_at("phase", "status")

  def refused(code)
    yield
    raise "The control did not refuse."
  rescue Benchdog::Migrate::Refused => e
    expect(e.code).to eq(code)
  end

  def manifest_of(id, host, hook: nil)
    data = JSON.parse(File.read(File.join(RuntimeSupport::GOLDEN, id, "expected/benchdog/migrate/#{id}.lock.json")))
    data["host"] = host
    data["policy"] = data["policy"].merge("shadowReads" => false)
    data["forwardHook"] = hook
    Benchdog::Migrate::Manifest.new(data)
  end

  def migrate(id, step)
    version = step == "expand" ? "20261212070000" : "20261212070001"
    RuntimeSupport.migrate("#{id}/expected/db/migrate/#{version}_benchdog_#{id}_#{step}.rb")
    models.each(&:reset_column_information)
  end

  # From planned to dual_writing.
  def to_dual_writing(id)
    control.register(ana)
    migrate(id, "expand")
    control.advance(actor: ana)
    Benchdog::Migrate.runtime.heartbeat!
    control.advance(actor: ana)
  end

  # From dual_writing to soaking, with the cut over.
  def to_soaking(id)
    control.advance(actor: ana)
    expect(Benchdog::Migrate.backfill_runner(id, sleeper: ->(_) {}).run).to eq(:done)
    control.advance(actor: ana)
    expect(Benchdog::Migrate.verifier(id).run.sum { |check| check["mismatches"] }).to eq(0)
    control.advance(actor: ana)
    control.ramp(100, actor: ana)
    control.advance(actor: ana, approval: "ben")
  end

  before do
    RuntimeSupport.connect
    db.create_table(:profiles) { |t| t.bigint :user_id, null: false, index: { unique: true } }
    models.each do |model|
      model.benchdog_migrate_syncs = [] if model.respond_to?(:benchdog_migrate_syncs)
      model.ignored_columns = []
      model.reset_column_information
    end
  end

  after { ActiveRecord::Base.connection_pool.disconnect! }

  describe "move_field: users.email goes to profiles.email" do
    let(:id) { "move_email" }
    let(:host) { { "model" => "ShapeModels::User", "targetModel" => "ShapeModels::Profile" } }
    let(:user) { ShapeModels::User }
    let(:profile) { ShapeModels::Profile }

    def emails
      db.select_rows("SELECT u.id, u.email, p.email FROM users u LEFT JOIN profiles p ON p.user_id = u.id ORDER BY 1")
    end

    it "goes from planned to closed" do
      RuntimeSupport.runtime(manifest_of(id, host), offset)
      old = user.create!(email: " Old@Example.com ")
      profile.create!(user_id: old.id)
      alone = user.create!(email: "No@Profile.io")
      to_dual_writing(id)

      # The old table has the authority: a write to it goes to the profile.
      ada = user.create!(email: " Ada@Example.com")
      expect(profile.create!(user_id: ada.id).reload.email).to eq("ada@example.com")
      ada.update!(email: "Ada@King.io")
      expect(profile.find_by(user_id: ada.id).email).to eq("ada@king.io")
      user.where(id: ada.id).update_all(email: "BULK@King.io")
      expect(profile.find_by(user_id: ada.id).email).to eq("bulk@king.io")
      ada.reload.update_columns(email: "Cols@King.io")
      expect(profile.find_by(user_id: ada.id).email).to eq("cols@king.io")
      expect(profile.find_by(user_id: old.id).email).to be_nil

      to_soaking(id)
      expect(emails).to eq([[old.id, " Old@Example.com ", "old@example.com"], [alone.id, "No@Profile.io", nil],
                            [ada.id, "Cols@King.io", "cols@king.io"]])

      # The new table has the authority: a write to the profile goes to the user.
      profile.find_by(user_id: ada.id).update!(email: "new@side.io")
      expect(ada.reload.email).to eq("new@side.io")
      profile.where(user_id: old.id).update_all(email: "bulk@side.io")
      expect(old.reload.email).to eq("bulk@side.io")
      expect(Benchdog::Migrate.verifier(id).run("reverse").sum { |check| check["mismatches"] }).to eq(0)
      expect(control.auto_advance).to include("phase" => "soaking")

      # The cleanup and the contract migration.
      offset[:seconds] = 25 * 3600
      Benchdog::Migrate.verifier(id).run("reverse")
      user.ignored_columns = ["email"]
      user.reset_column_information
      control.advance(actor: ana, approval: "ben", attest: { "referenceCount" => 0 })
      migrate(id, "contract")
      expect(db.column_exists?(:users, :email)).to be(false)
      expect(phase(id)).to eq(%w[contracted active])
      control.advance(actor: Benchdog::Migrate::Control::AUTOMATION,
                      attest: { "flagArchived" => true, "scaffoldingRemoved" => true })
      expect(phase(id)).to eq(%w[closed active])
      expect(Benchdog::Migrate.runtime.ledger.events_valid?(id)).to be(true)
    end

    it "runs a hook transform, and the diff finds a row that is not equal" do
      RuntimeSupport.runtime(manifest_of(id, host, hook: "ShapeModels::CleanEmail"), offset)
      ada = user.create!(email: " Ada@Example.com")
      profile.create!(user_id: ada.id)
      to_dual_writing(id)
      ada.update!(email: "Ada@Hook.io ")
      expect(profile.find_by(user_id: ada.id).email).to eq("ada@hook.io")
      ben = user.create!(email: "BEN@Example.com")
      db.execute("INSERT INTO profiles (user_id) VALUES (#{ben.id})")
      control.advance(actor: ana)
      expect(Benchdog::Migrate.backfill_runner(id, sleeper: ->(_) {}).run).to eq(:done)
      expect(profile.find_by(user_id: ben.id).email).to eq("ben@example.com")
      control.advance(actor: ana)
      db.execute("UPDATE profiles SET email = 'wrong@x.y' WHERE user_id = #{ben.id}")
      diff = Benchdog::Migrate.verifier(id).run.find { |check| check["kind"] == "full_diff" }
      expect(diff).to include("mismatches" => 1, "sampleKeys" => [ben.id])
    end
  end

  describe "table_rewrite: customers becomes clients" do
    let(:id) { "rewrite_customers" }
    let(:host) { { "model" => "ShapeModels::Customer", "targetModel" => "ShapeModels::Client" } }
    let(:customer) { ShapeModels::Customer }
    let(:client) { ShapeModels::Client }

    it "goes from planned to closed" do
      RuntimeSupport.runtime(manifest_of(id, host), offset)
      customer.insert_all((1..120).map { |n| { name: " Name #{n} " } })
      refused("gate_failed") { control.register(ana) && control.advance(actor: ana) }
      to_dual_writing(id)
      expect(client.count).to eq(0)

      # Each write to the old table goes to the new table, with the same key.
      ada = customer.create!(name: " Ada Lovelace ")
      expect(client.find(ada.id).attributes.values_at("display_name", "name_key"))
        .to eq(["Ada Lovelace", "ada lovelace"])
      ada.update!(name: "Ada King")
      expect(client.find(ada.id).name_key).to eq("ada king")
      customer.where(id: ada.id).update_all(name: "Grace Hopper")
      expect(client.find(ada.id).display_name).to eq("Grace Hopper")

      # A delete goes to the new table too, and a deleted row does not come back.
      gone = customer.create!(name: "Gone Soon")
      gone.destroy!
      bulk = customer.create!(name: "Gone In Bulk")
      customer.where(id: bulk.id).delete_all
      expect(client.where(id: [gone.id, bulk.id]).count).to eq(0)
      expect(Benchdog::Migrate.runtime.ledger.tombstones(id)).to eq([gone.id.to_s, bulk.id.to_s])

      to_soaking(id)
      expect(client.count).to eq(121)
      expect(client.find(1).attributes.values_at("display_name", "name_key")).to eq(["Name 1", "name 1"])

      # A target row with no source row is a mismatch.
      db.execute("INSERT INTO clients (id, display_name) VALUES (9999, 'Orphan')")
      diff = Benchdog::Migrate.verifier(id).run.find { |check| check["kind"] == "full_diff" }
      expect(diff).to include("mismatches" => 1, "sampleKeys" => [9999])
      db.execute("DELETE FROM clients WHERE id = 9999")

      # The new table has the authority.
      client.find(ada.id).update!(display_name: "Ada Again")
      expect(ada.reload.name).to eq("Ada Again")
      client.find(2).destroy!
      expect(customer.where(id: 2).count).to eq(0)
      expect(Benchdog::Migrate.verifier(id).run("reverse").sum { |check| check["mismatches"] }).to eq(0)
      expect(control.auto_advance).to include("phase" => "soaking")

      # The cleanup: the app does not have the model of the old table.
      offset[:seconds] = 25 * 3600
      Benchdog::Migrate.verifier(id).run("reverse")
      refused("gate_failed") { control.advance(actor: ana, approval: "ben", attest: { "referenceCount" => 0 }) }
      hide_const("ShapeModels::Customer")
      control.advance(actor: ana, approval: "ben", attest: { "referenceCount" => 0 })
      migrate(id, "contract")
      expect(db.table_exists?(:customers)).to be(false)
      expect(phase(id)).to eq(%w[contracted active])
      control.advance(actor: Benchdog::Migrate::Control::AUTOMATION,
                      attest: { "flagArchived" => true, "scaffoldingRemoved" => true })
      expect(phase(id)).to eq(%w[closed active])
    end
  end
end
