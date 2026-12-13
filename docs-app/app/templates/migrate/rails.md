# Rails

Add the gem, then make the ledger.

```ruby
# Gemfile
gem "benchdog-migrate"
```

```bash
npx benchdog migrate init --dir .
bin/rails db:migrate
```

The Railtie loads each manifest in `benchdog/migrate/`. It adds the dual write to the model of
each manifest, and it sends a heartbeat while the app runs.

## Read the field

```ruby
value = Benchdog::Migrate.read("normalize_email", key: user.id,
                               old: -> { user.email.strip.downcase },
                               new: -> { user.email_normalized })
```

`read` returns the old side or the new side for the phase and the percent of the ramp. In the
shadow phase it reads the two sides, compares them and counts the mismatches.

## A hook

```ruby
module Customers
  module SplitName
    def self.call(row)
      first, last = row["name"].to_s.strip.split(" ", 2)
      { "first_name" => first, "last_name" => last }
    end
  end
end
```

## Bulk writes

With `sync.bulkGuard: patch`, the runtime covers `update_all`, `update_columns`, `insert_all`,
`upsert_all` and `delete_all` in the dual-write phases. A raw SQL write is not covered: use
`sync.mode: trigger` or `sync.triggerNet` for it.

## The backfill

```ruby
Benchdog::Migrate::BackfillJob.perform_async("normalize_email")   # Sidekiq
```

```bash
bundle exec benchdog-migrate backfill normalize_email             # no job system
```

The backfill uses keyset batches. It keeps a checkpoint, so it can stop and start. It changes
the batch size to hold a target time, and it waits when the database reports lag, lock waits
or load.

## Deploy

```bash
bin/rails benchdog:migrate:pre     # before the new code
bin/rails benchdog:migrate:post    # after the new code
```

A migration is post-deploy when it has the comment `benchdog:phase post`.

## The dashboard

The Benchdog engine mounts the admin API of Migrate at `/benchdog/api/migrate` when the app has
the gem. The Migrations page of the dashboard uses it.

## Configuration

```ruby
Benchdog::Migrate.configure do |config|
  config.service = "web"
  config.build = ENV["GIT_SHA"]
  config.on_shadow = ->(id, compared, mismatches) { }
end
```
