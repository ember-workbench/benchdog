# frozen_string_literal: true

# The authz store contract (SPEC 11.10), as packages/authz-tests runs it on the TS stores.
RSpec.describe Benchdog::Authz::MemoryGrantStore do
  subject(:store) { described_class.new }

  let(:by) { { "actor" => { "id" => "user:1", "name" => "Ana" }, "source" => "dashboard", "reason" => "test" } }

  def grant(**over)
    { "subject" => "u1", "role" => "viewer" }.merge(over.transform_keys(&:to_s))
  end

  it "keeps grants of each scope, and gives them by subject" do
    store.grant(grant, by)
    store.grant(grant(tenant: "t1", role: "admin"), by)
    store.grant(grant(resource: { "kind" => "invoice", "id" => "i1" }, effect: "deny"), by)
    store.grant(grant(subject: "u2"), by)
    own = [grant, grant(tenant: "t1", role: "admin"),
           grant(resource: { "kind" => "invoice", "id" => "i1" }, effect: "deny")]
    expect(store.grants_for("u1")).to eq(own)
    expect(store.list).to eq([*own, grant(subject: "u2")])
  end

  it "does not keep the same grant twice, and revokes one grant" do
    store.grant(grant, by)
    store.grant(grant(effect: "allow"), by)
    store.grant(grant(tenant: "t1"), by)
    store.revoke(grant, by)
    expect(store.grants_for("u1")).to eq([grant(tenant: "t1")])
  end

  it "keeps, changes and deletes roles" do
    store.put_role("auditor", { "permissions" => ["invoice.read"] }, by)
    store.put_role("auditor", { "permissions" => ["audit.*"], "description" => "Reads" }, by)
    store.put_role("ops", { "permissions" => ["*"] }, by)
    store.delete_role("ops", by)
    expect(store.roles).to eq("auditor" => { "permissions" => ["audit.*"], "description" => "Reads" })
  end

  it "writes one audit entry for each change, in a valid chain" do
    store.put_role("auditor", { "permissions" => ["invoice.read"] }, by)
    store.put_role("auditor", { "permissions" => ["audit.*"] }, by)
    2.times { store.grant(grant(role: "auditor"), by) }
    2.times { store.revoke(grant(role: "auditor"), by) }
    store.delete_role("auditor", by)
    log = store.audit_log
    expect(log.map { |e| e["action"] }).to eq(%w[authz.role.create authz.role.update authz.grant.create
                                                 authz.grant.delete authz.role.delete])
    expect(log[2]["after"]).to eq("subject" => "u1", "role" => "auditor", "effect" => "allow")
    expect(Benchdog::Audit.verify_chain(log)).to eq("valid" => true)
  end

  it "gives a gapless, valid chain under concurrent changes" do
    Array.new(8) { |i| Thread.new { store.grant(grant(subject: "c#{i}"), by) } }.each(&:join)
    expect(store.audit_log.map { |e| e["seq"] }).to eq((1..8).to_a)
    expect(Benchdog::Audit.verify_chain(store.audit_log)).to eq("valid" => true)
  end
end
