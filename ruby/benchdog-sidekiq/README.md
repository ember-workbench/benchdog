# benchdog-sidekiq

Benchdog Authz for Sidekiq. A job carries the principal of the code that enqueued it, and a
server middleware can check it before the job runs (decision 5: workers).

```ruby
require "benchdog/sidekiq"

Benchdog::Sidekiq.configure do |config|
  config.authz = AUTHZ # Benchdog::Authz.create(...)
  config.current_principal = -> { Benchdog::Rails::Authz::Current.principal }
end

Sidekiq.configure_client { |c| c.client_middleware { |chain| chain.add Benchdog::Sidekiq::ClientMiddleware } }
Sidekiq.configure_server do |c|
  c.client_middleware { |chain| chain.add Benchdog::Sidekiq::ClientMiddleware }
  c.server_middleware { |chain| chain.add Benchdog::Sidekiq::ServerMiddleware }
end

class ExportJob
  include Sidekiq::Job
  sidekiq_options benchdog_authz: { "action" => "export", "kind" => "report" }

  def perform
    Benchdog::Sidekiq.principal # the principal of the job
  end
end
```

A job that the check does not allow, or that has no principal, raises `Benchdog::Sidekiq::Denied`. For
an Active Job, put `sidekiq_options` on the job class: the middleware reads the class that the Sidekiq
wrapper runs.
