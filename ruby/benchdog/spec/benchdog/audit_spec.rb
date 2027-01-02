# frozen_string_literal: true

RSpec.describe Benchdog::Audit do
  doc = Vectors.read("vectors/audit.json")

  doc.fetch("entries").each do |e|
    it "makes the canonical JSON of #{e.fetch('name')}" do
      expect(described_class.canonical_json(e.fetch("entry"))).to eq(e.fetch("canonical"))
    end

    it "makes the hash of #{e.fetch('name')}" do
      expect(described_class.hash_entry(e.fetch("entry"))).to eq(e.fetch("hash"))
    end
  end

  doc.fetch("chains").each do |c|
    it "verifies the chain: #{c.fetch('name')}" do
      expect(described_class.verify_chain(c.fetch("entries"))).to eq(c.fetch("expect"))
    end
  end

  {
    '=HYPERLINK("https://evil.example","Open")' => %q("'=HYPERLINK(""https://evil.example"",""Open"")"),
    "+1" => "'+1", "-1" => "'-1", "@A1" => "'@A1", "\t=1" => "'\t=1", "\r=1" => "\"'\r=1\"",
    "50% - a=b" => "50% - a=b", "a\n=1" => "\"a\n=1\""
  }.each do |reason, cell|
    it "writes the reason #{reason.inspect} to the CSV as text, not as a formula" do
      entry = { "seq" => 1, "actor" => { "id" => "u" }, "reason" => reason, "hash" => "h" }
      expect(described_class.csv([entry]).split("\r\n").last).to eq("1,,,,,,u,,#{cell},h")
    end
  end
end
