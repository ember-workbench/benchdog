# frozen_string_literal: true

RSpec.describe Benchdog::Migrate do
  it "follows spec/MIGRATE_VERSION" do
    expect(described_class::SPEC_VERSION).to eq(MigrateVectors.spec_version)
  end
end
