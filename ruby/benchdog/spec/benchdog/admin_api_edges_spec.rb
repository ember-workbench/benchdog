# frozen_string_literal: true

require "stringio"

RSpec.describe Benchdog::AdminApi do
  let(:store) { Benchdog::MemoryStore.new }
  let(:roles) { { "alice" => "admin", "carol" => "approver" } }
  let(:api) do
    described_class.new(store: store,
                        environments: [{ name: "production" }, { name: "locked", protected: true }],
                        authenticate: ->(env) { { id: env["HTTP_X_USER"] || "alice", name: "Name", mail: "x" } },
                        role_for: ->(user, _) { roles[user["id"]] }, cron_secret: "s3cret")
  end

  def who = { "actor" => { "id" => "x" }, "source" => "api" }

  def call(method, path, body: "", headers: {})
    status, _headers, parts = api.call({ "REQUEST_METHOD" => method, "PATH_INFO" => path.b, "QUERY_STRING" => "",
                                         "rack.input" => StringIO.new(body.b) }.merge(headers))
    [status, parts.empty? ? nil : JSON.parse(parts.join)]
  end

  def put_flag(env, flag)
    call("PUT", "/environments/#{env}/flags/a", body: JSON.generate("reason" => "r", "flag" => flag))
  end

  it "answers 422 for a path that is no text" do
    ["/environments/%zz/flags", "/environments/%FF/flags", "/environments/production/flags/%FF"].each do |path|
      expect(call("GET", path)).to match([422, include("code" => "INVALID", "title" => "The path is not valid")])
    end
  end

  it "answers 422 for a body that is not UTF-8" do
    body = "{\"reason\":\"\xFF\",\"flag\":{\"key\":\"a\"}}"
    expect(call("PUT", "/environments/production/flags/a", body: body)).to match([422, include("code" => "INVALID")])
  end

  it "decodes the parts of the path" do
    store.write("production", { "kind" => "putFlag", "flag" => { "key" => "é a" } },
                { "actor" => { "id" => "x" }, "source" => "api" })
    expect(call("GET", "/environments/production/flags/%C3%A9%20a")).to eq([200, { "key" => "é a" }])
  end

  it "answers 403 for a role that the API does not know" do
    roles["alice"] = "owner"
    expect(call("GET", "/environments/production/flags")).to match([403, include("code" => "FORBIDDEN")])
  end

  it "accepts only the full cron secret" do
    cron = ->(value) { call("POST", "/cron/schedules", headers: { "HTTP_AUTHORIZATION" => value }.compact).first }
    expect([cron["Bearer s3cret"], cron["Bearer s3cre"], cron["Bearer s3cret "], cron["s3cret"], cron[nil]])
      .to eq([200, 401, 401, 401, 401])
  end

  it "writes a change with the actor, the source and the reason" do
    expect(put_flag("production", { "key" => "a" })).to eq([200, { "key" => "a" }])
    expect(store.audit_log("production").last)
      .to include("actor" => { "id" => "alice", "name" => "Name" }, "source" => "api", "reason" => "r",
                  "action" => "flag.create")
  end

  it "finds an audit entry that changed after the write" do
    %w[a b].each { |key| store.write("production", { "kind" => "putFlag", "flag" => { "key" => key } }, who) }
    path = "/environments/production/audit/verify"
    expect(call("GET", path)).to eq([200, { "valid" => true }])

    first, second = store.audit_log("production")
    allow(store).to receive(:audit_log).and_return([first, second.merge("actor" => { "id" => "mallory" })])
    expect(call("GET", path)).to eq([200, { "valid" => false, "seq" => 2, "error" => "HASH_MISMATCH" }])
  end

  it "keeps a change of a protected environment until a second person approves it" do
    status, approval = put_flag("locked", { "key" => "a" })
    expect([status, approval]).to match([202, include("state" => "pending", "requestedBy" => "alice", "reason" => "r",
                                                      "environment" => "locked", "decidedBy" => nil)])
    expect(store.load("locked")["flags"]).to eq({})

    path = "/environments/locked/approvals/#{approval['id']}/approve"
    body = JSON.generate("reason" => "ok")
    expect(call("POST", path, body: body).first).to eq(403)
    expect(call("POST", path, body: body, headers: { "HTTP_X_USER" => "carol" }).first).to eq(200)
    expect(store.audit_log("locked").last).to include("action" => "approval.approve",
                                                      "reason" => "r (asked by alice; approved: ok)")
  end
end
