# frozen_string_literal: true

require "benchdog/authz"

# The fixture of the authz host contract (packages/authz-tests/src/host.ts), in Ruby.
module AuthzContractFixture
  POLICY = {
    "roles" => {
      "viewer" => { "permissions" => ["invoice.read"] },
      "approver" => { "permissions" => ["invoice.read", "invoice.approve"] }
    },
    "rules" => [
      { "name" => "mfa-for-approve", "effect" => "deny", "permissions" => ["invoice.approve"],
        "when" => { "not" => { "in" => ["mfa", { "ref" => "principal.attributes.amr" }] } } },
      { "name" => "owner-reads-own", "effect" => "allow", "permissions" => ["invoice.read"],
        "when" => { "eq" => [{ "ref" => "resource.attributes.ownerId" }, { "ref" => "principal.id" }] } },
      { "name" => "freeze", "effect" => "deny", "permissions" => ["invoice.*"],
        "when" => { "eq" => [{ "ref" => "context.freeze" }, true] } }
    ]
  }.freeze

  USERS = {
    "val" => { "roles" => ["viewer"], "attributes" => {} },
    "olga" => { "roles" => [], "attributes" => {} },
    "amy" => { "roles" => ["approver"], "attributes" => {} },
    "mia" => { "roles" => ["approver"], "attributes" => { "amr" => ["mfa"] } },
    "broken" => { "roles" => ["viewer"], "attributes" => {} }
  }.freeze

  INVOICES = [
    { "kind" => "invoice", "id" => "i1", "attributes" => { "ownerId" => "val" } },
    { "kind" => "invoice", "id" => "i2", "attributes" => { "ownerId" => "olga" } },
    { "kind" => "invoice", "id" => "i3", "attributes" => { "ownerId" => "zed" } }
  ].freeze

  # A grant store that fails for the subject "broken", to test that a failure denies.
  class Grants < Benchdog::Authz::MemoryGrantStore
    def grants_for(subject)
      raise "the grant store is down" if subject == "broken"

      super
    end
  end

  module_function

  def authz
    Benchdog::Authz.create(engine: Benchdog::Authz::MemoryEngine.new(POLICY), grants: Grants.new)
  end

  def principal(header)
    id = header.to_s[/\ABearer (\S+)\z/, 1]
    user = id && USERS[id]
    user && { "id" => id, "kind" => "user", **user }
  end

  # The context for an X-Freeze header: "1" is a freeze.
  def context(freeze) = { "freeze" => freeze == "1" }

  def invoice(id)
    INVOICES.find { |i| i["id"] == id } || { "kind" => "invoice", "id" => id, "attributes" => {} }
  end
end
