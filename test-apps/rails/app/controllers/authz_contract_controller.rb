# frozen_string_literal: true

# The routes of the authz host contract, with the Authz concern of benchdog-rails.
class AuthzContractController < ActionController::API
  include Benchdog::Rails::Authorization

  def me
    require_principal!
    render json: { id: authz_principal["id"] }
  end

  def index
    require_principal!
    plan = authz_plan("read", "invoice")
    allowed = AuthzContractFixture::INVOICES.select { |i| Benchdog::Authz.evaluate_plan(plan, i) }
    render json: { ids: allowed.map { |i| i["id"] } }
  end

  def show
    authorize!("read", AuthzContractFixture.invoice(params[:id]))
    render json: { id: params[:id], by: authz_principal["id"] }
  end

  def approve
    authorize!("approve", AuthzContractFixture.invoice(params[:id]))
    render json: { id: params[:id], by: authz_principal["id"] }
  end
end
