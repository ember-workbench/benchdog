# frozen_string_literal: true

RSpec.describe Benchdog::Rails do
  let(:store) { Benchdog::MemoryStore.new }
  let(:dashboard) { Dir.mktmpdir.tap { |dir| File.write("#{dir}/index.html", "<title>dashboard</title>") } }

  before do
    described_class.configure do |config|
      config.store = store
      config.environment = "production"
      config.environments = [{ name: "production" }]
      config.authenticate = ->(env) { env["HTTP_AUTHORIZATION"] == "Bearer joe" ? { "id" => "joe" } : nil }
      config.role_for = ->(_user, _environment) { "admin" }
      config.dashboard_dir = dashboard
    end
  end

  def get(path, headers = {}) = Rack::MockRequest.new(TestApp).get(path, headers)

  def put(flag)
    who = { "actor" => { "id" => "test" }, "source" => "code" }
    store.write("production", { "kind" => "putFlag", "flag" => flag }, who)
  end

  it "mounts the admin API under the engine" do
    response = get("/benchdog/api/capabilities", "HTTP_AUTHORIZATION" => "Bearer joe")
    expect(response.status).to eq(200)
    expect(JSON.parse(response.body)["capabilities"]).to include("write")
    expect(get("/benchdog/api/capabilities").status).to eq(401)
  end

  it "answers 404 for the Migrate API when the app does not have the benchdog-migrate gem" do
    response = get("/benchdog/api/migrate/migrations", "HTTP_AUTHORIZATION" => "Bearer joe")
    expect(response.status).to eq(404)
    expect(JSON.parse(response.body)).to include("code" => "NOT_FOUND")
  end

  it "mounts the Migrate API of the benchdog-migrate gem" do
    seen = []
    app = lambda do |env|
      seen << env["PATH_INFO"]
      [200, { "content-type" => "application/json" }, ['{"migrations":[]}']]
    end
    stub_const("Benchdog::Migrate::AdminApi", Class.new { define_singleton_method(:for_rails) { app } })
    response = get("/benchdog/api/migrate/migrations")
    expect([response.status, response.body, seen]).to eq([200, '{"migrations":[]}', ["/migrations"]])
  end

  it "serves the dashboard files, and adds the slash to the mount path" do
    expect(get("/benchdog/").body).to include("<title>dashboard</title>")
    expect(get("/benchdog").location).to eq("/benchdog/")
  end

  it "serves the dashboard that the gem bundles when dashboard_dir is not set" do
    described_class.config.dashboard_dir = nil
    stub_const("Benchdog::Rails::Dashboard::BUNDLED", dashboard)
    expect(get("/benchdog/").body).to include("<title>dashboard</title>")
  end

  it "gives the actor to the concern and the helper" do
    put({ "key" => "beta", "gates" => { "actors" => ["user:7"] }, "tags" => ["client"] })
    body = get("/page").body
    expect(body).to include("beta on")
    payload = body[%r{<script type="application/json" id="benchdog-payload">(.*?)</script>}, 1]
    expect(JSON.parse(payload)["flags"]).to eq("beta" => { "value" => true, "variation" => "on" })
  end

  it "keeps one snapshot for each request" do
    put({ "key" => "beta", "gates" => { "boolean" => true } })
    controller = PagesController.new
    expect(controller.send(:benchdog_enabled?, "beta")).to be(true)
    put({ "key" => "beta" })
    expect([controller, PagesController.new].map { |c| c.send(:benchdog_enabled?, "beta") }).to eq([true, false])
  end
end
