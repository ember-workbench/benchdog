# frozen_string_literal: true

RSpec.describe Benchdog::Migrate do
  describe "spec/vectors/migrate/phases.json" do
    let(:doc) { MigrateVectors.read("phases") }

    it "has the phases, the gates and the edges of the core" do
      expect(doc.fetch("phases")).to eq(described_class::PHASES)
      expect(doc.fetch("statuses")).to eq(described_class::STATUSES)
      expect(doc.fetch("terminal")).to eq(described_class::TERMINAL)
      expect(doc.fetch("gates")).to eq(described_class::GATES)
      expect(doc.fetch("automationOk")).to eq(described_class::AUTOMATION_OK.sort)
      expect(doc.fetch("approval")).to eq(described_class::APPROVAL.sort)
      expect(doc.fetch("retreats")).to eq(described_class::RETREATS)
      expect(doc.fetch("rollbackFrom")).to eq(described_class::ROLLBACK_FROM)
    end

    it "gives the phase after each phase" do
      phases = doc.fetch("phases")
      expect(phases.map { |phase| described_class.next_phase(phase) }).to eq([*phases.drop(1), nil])
      expect(described_class.next_phase("rolled_back")).to be_nil
    end
  end

  describe "spec/vectors/migrate/transitions.json" do
    let(:doc) { MigrateVectors.read("transitions") }

    MigrateVectors.read("transitions").fetch("cases").each do |c|
      it c.fetch("name") do
        request = c.fetch("request")
        request = request.merge("facts" => doc.fetch("facts")) if request["facts"] == "good"
        got = described_class.transition(c.fetch("state"), request, c.fetch("policy", doc.fetch("policy")))
        expect(got).to eq(c.fetch("expect"))
      end
    end
  end

  describe "spec/vectors/migrate/behaviour.json" do
    MigrateVectors.read("behaviour").fetch("cases").each do |c|
      it c.fetch("name") do
        expect(described_class.behaviour(c.fetch("phase"), c.fetch("status"), c.fetch("variant")))
          .to eq(c.fetch("expect"))
      end
    end
  end

  describe "spec/vectors/migrate/capabilities.json" do
    it "has the capabilities of the core" do
      expect(MigrateVectors.read("capabilities").fetch("stores")).to eq(described_class::CAPABILITIES)
    end
  end

  describe "spec/vectors/migrate/plan.json" do
    MigrateVectors.read("plan").fetch("cases").each do |c|
      it "validate_plan: #{c.fetch('name')}" do
        expect(described_class.validate_plan(c.fetch("plan"))).to eq(c.fetch("expect"))
      end
    end

    MigrateVectors.read("plan").fetch("config").each do |c|
      it "backfill_config: #{c.fetch('name')}" do
        expect(described_class.backfill_config(c.fetch("plan"))).to eq(c.fetch("expect"))
      end
    end

    MigrateVectors.read("plan").fetch("policy").each do |c|
      it "verify_policy: #{c.fetch('name')}" do
        expect(described_class.verify_policy(c.fetch("plan"))).to eq(c.fetch("expect"))
      end
    end
  end

  describe "spec/vectors/migrate/backfill.json" do
    MigrateVectors.read("backfill").fetch("cases").each do |c|
      it c.fetch("name") do
        expect(described_class.next_batch(c.fetch("job"), c.fetch("config"), c.fetch("signals")))
          .to eq(c.fetch("expect"))
      end
    end
  end

  describe "spec/vectors/migrate/compare.json" do
    MigrateVectors.read("compare").fetch("cases").each do |c|
      it c.fetch("name") do
        expected, actual, rules = c.values_at("expected", "actual", "rules")
        expect(described_class.compare_values(expected, actual, rules)).to be(c.fetch("match"))
        expect(described_class.compare_values(actual, expected, rules)).to be(c.fetch("match"))
      end
    end
  end
end
