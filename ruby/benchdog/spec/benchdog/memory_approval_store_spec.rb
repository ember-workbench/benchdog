# frozen_string_literal: true

# Console API data PRD, DEC-7: the store keeps the time of the decision.
RSpec.describe Benchdog::MemoryApprovalStore do
  let(:request) do
    { "id" => "a1", "environment" => "production", "state" => "pending", "requestedBy" => "eve",
      "requestedAt" => "2026-12-01T00:00:00.000Z", "reason" => "Staging is clean", "decidedBy" => nil,
      "change" => { "kind" => "deleteFlag", "key" => "a" } }
  end
  let(:decision) do
    { "state" => "rejected", "decidedBy" => "amy", "decisionReason" => "not now",
      "decidedAt" => "2026-12-01T01:00:00.000Z" }
  end

  it "keeps the decision time, and decides a request once" do
    store = described_class.new
    store.create(request)
    expect(store.decide("production", "a1", decision)).to eq(request.merge(decision))
    expect(store.decide("production", "a1", decision)).to be_nil
    expect(store.list("production", "rejected")).to eq([request.merge(decision)])
    expect(store.list("production", "pending")).to eq([])
  end
end
