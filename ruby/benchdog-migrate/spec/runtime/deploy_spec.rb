# frozen_string_literal: true

require_relative "support"
require "tmpdir"

RSpec.describe Benchdog::Migrate::Deploy, skip: RuntimeSupport::SKIP do
  let(:dir) { Dir.mktmpdir }
  let(:out) { StringIO.new }
  let(:context) { ActiveRecord::MigrationContext.new(dir) }
  let(:connection) { ActiveRecord::Base.connection }

  def migration(version, name, body, header = "")
    File.write(File.join(dir, "#{version}_#{name}.rb"), <<~RUBY)
      #{header}
      class #{name.split('_').map(&:capitalize).join} < ActiveRecord::Migration[7.1]
        def change
          #{body}
        end
      end
    RUBY
  end

  before do
    RuntimeSupport.connect
    migration(1, "add_locale", "add_column :customers, :locale, :string")
    migration(2, "drop_name", "remove_column :customers, :name, :text", "# benchdog:phase post")
    migration(3, "add_notes", "add_column :customers, :notes, :text")
  end

  it "runs only the pre-deploy migrations in the pre phase" do
    described_class.run("pre", out:, context:)
    expect(out.string).to eq("ran 1 AddLocale\nskipped (post-deploy) 2 DropName\nran 3 AddNotes\n")
    expect(connection.columns(:customers).map(&:name)).to include("locale", "notes", "name")
    expect(described_class.pending(context).map(&:version)).to eq([2])
  end

  it "runs each pending migration in the post phase" do
    described_class.run("pre", out:, context:)
    described_class.run("post", out:, context:)
    expect(out.string).to end_with("ran 2 DropName\n")
    expect(connection.column_exists?(:customers, :name)).to be(false)
    expect(described_class.pending(context)).to be_empty
  end

  it "reads the header of a contract migration that the compiler wrote" do
    golden = File.join(RuntimeSupport::GOLDEN, "split_customer_name/expected/db/migrate")
    expect(described_class.post?(File.join(golden,
                                           "20261212070001_benchdog_split_customer_name_contract.rb"))).to be(true)
    expect(described_class.post?(File.join(golden,
                                           "20261212070000_benchdog_split_customer_name_expand.rb"))).to be(false)
  end

  it "refuses a phase that it does not know" do
    expect { described_class.run("now", out:, context:) }.to raise_error(Benchdog::Migrate::Error)
  end
end
