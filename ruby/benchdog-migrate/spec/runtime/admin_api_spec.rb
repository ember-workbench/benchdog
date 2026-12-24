# frozen_string_literal: true

require_relative "support"
require "json_schemer"

RSpec.describe Benchdog::Migrate::AdminApi, skip: RuntimeSupport::SKIP do
  let(:id) { "normalize_email" }
  let(:manifest) do
    RuntimeSupport.manifest(id, model: "RuntimeSupport::User",
                                policy: { "shadowReads" => true, "minSamples" => 4, "shadowRate" => 0.25 })
  end
  let(:offset) { { seconds: 0 } }
  let(:runtime) { RuntimeSupport.runtime(manifest, offset) }
  let(:roles) { { "ana" => "editor", "ben" => "approver", "vic" => "viewer" } }
  let(:api) do
    described_class.new(authenticate: ->(env) { env["HTTP_X_USER"] && { id: env["HTTP_X_USER"] } },
                        role_for: ->(user, _environment) { roles[user["id"]] })
  end
  let(:control) { Benchdog::Migrate.control(id) }
  let(:ana) { { "kind" => "person", "id" => "ana" } }

  # Each answer must match spec/schema/migrate/admin.schema.json.
  def check_shape(method, path, status, body)
    schema = JSON.parse(File.read(File.join(MigrateVectors::DIR, "schema/migrate/admin.schema.json")))
    name = if status == 409 then "refusal"
           elsif status != 200 then return
           elsif method == "GET" && path == "/migrations" then "list"
           else "detail"
           end
    errors = JSONSchemer.schema(schema).ref("#/$defs/#{name}").validate(body).map { |error| error["error"] }
    expect(errors).to eq([])
  end

  def call(method, path, user: "ana", body: nil)
    env = { "REQUEST_METHOD" => method, "PATH_INFO" => path, "HTTP_X_USER" => user,
            "rack.input" => StringIO.new(body ? JSON.generate(body) : "") }
    status, _headers, chunks = api.call(env)
    body = JSON.parse(chunks.join)
    check_shape(method, path, status, body)
    [status, body]
  end

  def act(action, user: "ana", **extra)
    call("POST", "/migrations/#{id}/actions", user:, body: { action:, reason: "spec" }.merge(extra))
  end

  # From planned to verifying, with the checks that the next gate needs.
  def to_verifying
    RuntimeSupport.migrate("#{id}/expected/db/migrate/20261212070000_benchdog_normalize_email_expand.rb")
    runtime.heartbeat!
    3.times { control.advance(actor: ana) }
    Benchdog::Migrate.backfill_runner(id, sleeper: ->(_) {}).run
    control.advance(actor: ana)
    Benchdog::Migrate.verifier(id).run
    runtime.ledger.bump(id, kind: "shadow", direction: "forward", compared: 4, mismatches: 0)
  end

  before do
    RuntimeSupport.connect
    runtime
    RuntimeSupport::User.insert_all([{ email: "A@b.c" }, { email: "d@e.f" }])
    control.register(ana)
  end

  it "lists the migrations with the gates of the next phase" do
    status, body = call("GET", "/migrations", user: "vic")
    expect(status).to eq(200)
    expect(body["migrations"].first).to include(
      "id" => id, "phase" => "planned", "status" => "active", "next" => "expanded", "table" => "users",
      "gates" => [{ "name" => "expand_applied", "open" => false }], "needsApproval" => false,
      "pendingRequest" => nil, "backfill" => nil
    )
  end

  it "gives the detail of one migration" do
    status, body = call("GET", "/migrations/#{id}", user: "vic")
    expect(status).to eq(200)
    expect(body).to include("planHash" => manifest.plan_hash, "auditValid" => true, "canRollback" => true,
                            "permissions" => { "operate" => false, "approve" => false })
    expect(body["facts"]).to include("expandApplied" => false)
    expect(body["events"].map { |event| event["action"] }).to eq(["create"])
    expect(body["behaviour"]).to include("write" => "old", "read" => "old")
  end

  it "refuses a person with no session, with no role, or with a role that is too low" do
    expect(call("GET", "/migrations", user: nil).first).to eq(401)
    expect(call("GET", "/migrations", user: "zed").first).to eq(403)
    expect(act("advance", user: "vic").first).to eq(403)
    expect(act("approve", user: "ana").first).to eq(403)
  end

  it "gives the refusal of the phase machine with the closed gates" do
    status, body = act("advance")
    expect(status).to eq(409)
    expect(body).to include("code" => "REFUSED", "refusal" => "gate_failed", "missing" => ["expand_applied"])
  end

  it "needs a reason and a known action" do
    expect(call("POST", "/migrations/#{id}/actions",
                body: { action: "advance" })).to match([422, include("code" => "INVALID")])
    expect(act("explode").first).to eq(422)
    expect(call("GET", "/migrations/none").first).to eq(404)
    expect(call("GET", "/nothing").first).to eq(404)
  end

  it "moves a migration, and cuts over with the approval of a second person" do
    to_verifying
    expect(act("verify").first).to eq(200)
    status, body = act("advance")
    expect([status, body["phase"]]).to eq([200, "reads_ramping"])
    expect(act("ramp", percent: 100).last).to include("readPercent" => 100, "needsApproval" => true)

    # The cut over: ana asks, and ana cannot approve. Ben approves.
    expect(act("advance").last).to include("refusal" => "approval_required")
    expect(act("request").last["pendingRequest"]).to include("by" => "ana", "to" => "cut_over")
    roles["ana"] = "approver"
    expect(act("approve", user: "ana").last).to include("refusal" => "self_approval")
    status, body = act("approve", user: "ben")
    expect([status, body["phase"], body["pendingRequest"]]).to eq([200, "cut_over", nil])
    event = body["events"].last
    expect(event).to include("action" => "advance", "actorId" => "ana", "approvedBy" => "ben")
    expect(body["auditValid"]).to be(true)
    expect(act("retreat", to: "verifying").last).to include("phase" => "verifying", "readPercent" => 0)
  end

  it "withdraws a request, and a request does not stay after a phase change" do
    to_verifying
    control.advance(actor: ana)
    expect(act("approve", user: "ben").last).to include("refusal" => "no_request")
    act("request")
    expect(act("request").last).to include("refusal" => "request_pending")
    expect(act("withdraw").last["pendingRequest"]).to be_nil
    act("request")
    control.retreat(to: "verifying", actor: ana)
    expect(control.pending_request).to be_nil
    expect(act("request").last).to include("refusal" => "no_approval_needed")
  end

  it "starts the backfill on the job system of the host" do
    expect(act("backfill")).to match([422, include("title" => /no job system/)])
    started = []
    with_jobs = described_class.new(authenticate: ->(_) { { id: "ana" } }, role_for: ->(*) { "admin" },
                                    enqueue: ->(migration) { started << migration })
    env = { "REQUEST_METHOD" => "POST", "PATH_INFO" => "/migrations/#{id}/actions",
            "rack.input" => StringIO.new(JSON.generate(action: "backfill", reason: "go")) }
    expect(with_jobs.call(env).first).to eq(200)
    expect(started).to eq([id])
  end

  describe "the guard of the reads" do
    before do
      to_verifying
      control.advance(actor: ana)
      control.ramp(50, actor: ana)
    end

    it "moves the reads back when the shadow mismatch rate is over the budget" do
      runtime.ledger.bump(id, kind: "shadow", direction: "forward", compared: 3, mismatches: 3)
      expect(control.guard_reads).to be_nil
      runtime.ledger.bump(id, kind: "shadow", direction: "forward", compared: 5, mismatches: 0)
      runtime.heartbeat!
      row = runtime.ledger.find(id)
      expect(row.values_at("phase", "read_percent")).to eq(["verifying", 0])
      event = runtime.ledger.events(id).last
      expect(event.values_at("action", "actor_kind",
                             "reason")).to eq(["retreat", "automation", "read guard: shadow mismatch rate 0.375"])
    end

    it "does not move the reads when the rate is in the budget" do
      runtime.ledger.bump(id, kind: "shadow", direction: "forward", compared: 8, mismatches: 2)
      expect(control.guard_reads).to be_nil
      expect(runtime.ledger.find(id)["phase"]).to eq("reads_ramping")
    end

    it "moves the reads back on harm from the Observe guard, also after the cut over" do
      control.ramp(100, actor: ana)
      control.advance(actor: ana, approval: "ben")
      runtime.config.signals = ->(_) { { "observeGuard" => "harm" } }
      expect(control.guard_reads).to include("phase" => "verifying")
    end
  end

  it "gives each batch of shadow reads to the on_shadow setting" do
    seen = []
    runtime.config.on_shadow = ->(*args) { seen << args }
    to_verifying
    2.times { Benchdog::Migrate.read(id, old: -> { "a" }, new: -> { "b" }) }
    runtime.flush_shadow!
    expect(seen).to eq([[id, 2, 2]])
  end
end
