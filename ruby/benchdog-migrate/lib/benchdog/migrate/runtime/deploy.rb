# frozen_string_literal: true

module Benchdog
  module Migrate
    # The deploy phases of the schema migrations. A pre-deploy migration runs before the new
    # code is live. A post-deploy migration runs after it: the contract migrations of Benchdog,
    # and each migration that has the comment `benchdog:phase post`.
    #
    #   bin/rails benchdog:migrate:pre    # before the deploy
    #   bin/rails benchdog:migrate:post   # after the deploy
    module Deploy
      POST = /\(post-deploy\)|benchdog:phase\s+post\b/

      module_function

      # True when the comments of the file make it a post-deploy migration.
      def post?(path)
        File.foreach(path).any? { |line| line.lstrip.start_with?("#") && line.match?(POST) }
      end

      def context
        pool = ::ActiveRecord::Base.connection_pool
        pool.respond_to?(:migration_context) ? pool.migration_context : ::ActiveRecord::Base.connection.migration_context
      end

      # The migrations that did not run, in the order of their versions.
      def pending(context = self.context)
        done = context.get_all_versions
        context.migrations.reject { |migration| done.include?(migration.version) }
      end

      # Runs the pending migrations of a phase. The `post` phase also runs a pre-deploy
      # migration that is pending, so that no migration stays behind.
      def run(phase, out: $stdout, context: self.context)
        raise Error, "The phase is pre or post." unless %w[pre post].include?(phase)

        pending(context).each do |migration|
          if phase == "pre" && post?(migration.filename)
            out.puts("skipped (post-deploy) #{migration.version} #{migration.name}")
          else
            context.run(:up, migration.version)
            out.puts("ran #{migration.version} #{migration.name}")
          end
        end
      end
    end
  end
end
