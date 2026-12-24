# frozen_string_literal: true

# An error message or an attribute can have bytes that are no UTF-8 text.
RSpec.describe Benchdog::Observe do
  let(:rules) { { "redact" => [{ "id" => "mail", "detect" => ["email"], "action" => "mask" }] } }

  it "redacts a text with bytes that are not UTF-8" do
    expect(described_class.redact({ "a" => "\xFF joe@example.com" }, rules)).to eq("a" => "\uFFFD [REDACTED]")
  end

  it "keeps a correct text as it is" do
    expect(described_class.redact({ "a" => "é", "b" => "é joe@example.com" }, rules))
      .to eq("a" => "é", "b" => "é [REDACTED]")
  end

  it "gives a fingerprint for a message with bytes that are not UTF-8" do
    expect(described_class.fingerprint_text("type" => "E", "message" => "\xFF 42")).to eq("E\n\uFFFD <n>")
  end
end
