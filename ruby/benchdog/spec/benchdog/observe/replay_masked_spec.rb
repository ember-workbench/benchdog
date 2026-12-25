# frozen_string_literal: true

RSpec.describe Benchdog::Observe, ".replay_masked?" do
  def element(tag, attrs = {}) = { "tag" => tag, "attrs" => attrs }

  it "masks with no path, a password and a card field, also when the page unmasks them" do
    masked = lambda do |tag, attrs|
      described_class.replay_masked?([], [element(tag, attrs.merge("data-benchdog-unmask" => ""))])
    end
    expect(described_class.replay_masked?([], [])).to be(true)
    expect(masked["INPUT", { "type" => "Password" }]).to be(true)
    expect(masked["input", { "autocomplete" => "cc-number" }]).to be(true)
    expect(masked["div", { "type" => "password" }]).to be(false)
  end

  it "uses the nearest element that masks or unmasks" do
    mask = element("div", "data-benchdog-mask" => "")
    price = element("p", "class" => "price")
    expect(described_class.replay_masked?([".price"], [mask, price])).to be(false)
    expect(described_class.replay_masked?([".price"], [price, mask])).to be(true)
    expect(described_class.replay_masked?([], [element("body"), price])).to be(true)
  end
end
