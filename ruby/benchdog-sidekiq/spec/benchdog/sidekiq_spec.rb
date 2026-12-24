# frozen_string_literal: true

# A job that needs a check: `benchdog_authz` names the action and the kind.
class ExportJob
  include Sidekiq::Job

  sidekiq_options benchdog_authz: { "action" => "export", "kind" => "report" }

  def perform(*) = nil
end

# A job with no check.
class PlainJob
  include Sidekiq::Job

  def perform(*) = nil
end

# The class that Sidekiq runs for each Active Job. The payload names the real class in `wrapped`.
class JobWrapper
  include Sidekiq::Job

  def perform(*) = nil
end

RSpec.describe Benchdog::Sidekiq do
  let(:policy) { { "roles" => { "analyst" => { "permissions" => ["report.export"] } }, "rules" => [] } }
  let(:analyst) { { "id" => "ana", "kind" => "user", "roles" => ["analyst"], "attributes" => {} } }
  let(:guest) { { "id" => "gus", "kind" => "user", "roles" => [], "attributes" => {} } }

  before do
    described_class.configure do |config|
      config.authz = Benchdog::Authz.create(engine: Benchdog::Authz::MemoryEngine.new(policy))
      config.current_principal = -> { Thread.current[:test_principal] }
    end
  end

  def enqueue(principal, worker = "ExportJob")
    Thread.current[:test_principal] = principal
    job = { "class" => worker, "args" => [] }
    Benchdog::Sidekiq::ClientMiddleware.new.call(worker, job, "default", nil) { job }
  ensure
    Thread.current[:test_principal] = nil
  end

  def run(job, worker)
    seen = nil
    Benchdog::Sidekiq::ServerMiddleware.new.call(worker, job, "default") { seen = described_class.principal }
    seen
  end

  it "puts the principal of the enqueuer in the job payload" do
    expect(enqueue(analyst)["benchdog_principal"]).to eq(analyst)
  end

  it "runs the job with the principal, when the check allows" do
    expect(run(enqueue(analyst), ExportJob.new)).to eq(analyst)
    expect(described_class.principal).to be_nil
  end

  it "stops the job when the check denies, or when the job has no principal" do
    expect { run(enqueue(guest), ExportJob.new) }.to raise_error(Benchdog::Sidekiq::Denied, /NO_MATCH/)
    expect { run(enqueue(nil), ExportJob.new) }.to raise_error(Benchdog::Sidekiq::Denied, /no principal/)
  end

  it "does not check a job with no benchdog_authz option" do
    expect(run(enqueue(nil, "PlainJob"), PlainJob.new)).to be_nil
  end

  it "checks the class that a wrapper runs" do
    denied = enqueue(guest, "JobWrapper").merge("wrapped" => "ExportJob")
    expect { run(denied, JobWrapper.new) }.to raise_error(Benchdog::Sidekiq::Denied, /NO_MATCH/)
    allowed = enqueue(analyst, "JobWrapper").merge("wrapped" => "ExportJob")
    expect(run(allowed, JobWrapper.new)).to eq(analyst)
  end

  it "runs a wrapped job with no option, and a job whose wrapped value is no class" do
    ["PlainJob", "NoSuchJob", "a label", nil].each do |name|
      job = enqueue(guest, "JobWrapper").merge("wrapped" => name)
      expect(run(job, JobWrapper.new)).to eq(guest)
    end
  end

  it "needs config.authz for a job with the option" do
    described_class.config.authz = nil
    expect { run(enqueue(analyst), ExportJob.new) }.to raise_error(ArgumentError, /config\.authz/)
  end
end
