# frozen_string_literal: true

module Benchdog
  module Migrate
    # The database of the app, through the ActiveRecord connection. The ledger SQL of this gem
    # uses `?` for each parameter. A manifest statement has the placeholders of its driver.
    class Db
      def initialize(connection = nil, &block)
        @connection = block || -> { connection || ::ActiveRecord::Base.connection }
      end

      def connection = @connection.call

      def numbered? = connection.adapter_name.match?(/postg/i)

      # The MySQL adapters do not send parameters apart from the SQL. The values go into the text.
      def inline? = connection.adapter_name.match?(/mysql|trilogy/i)

      # Rows as hashes with string keys.
      def select(sql, binds = [])
        query(prepare(sql), binds).to_a
      end

      def value(sql, binds = [])
        select(sql, binds).first&.values&.first
      end

      # The number of rows that the statement changed.
      def exec(sql, binds = [])
        update(prepare(sql), binds)
      end

      # Runs a statement of a manifest. `values` has a value for each parameter name.
      def run(statement, values = {})
        binds = statement.fetch("binds").map { |name| values.fetch(name) { values.fetch(name.to_sym) } }
        query(statement.fetch("sql"), binds)
      end

      def run_update(statement, values = {})
        binds = statement.fetch("binds").map { |name| values.fetch(name) { values.fetch(name.to_sym) } }
        update(statement.fetch("sql"), binds)
      end

      def transaction(&) = connection.transaction(requires_new: true, &)

      def table?(name) = connection.table_exists?(name)
      def column?(table, column) = connection.column_exists?(table, column)

      private

      # `?` becomes `$1`, `$2` on PostgreSQL.
      def prepare(sql)
        return sql unless numbered?

        index = 0
        sql.gsub("?") { "$#{index += 1}" }
      end

      def query(sql, binds)
        return connection.exec_query(inline(sql, binds), "Benchdog Migrate") if inline?

        connection.exec_query(sql, "Benchdog Migrate", cast(binds))
      end

      def update(sql, binds)
        return connection.exec_update(inline(sql, binds), "Benchdog Migrate") if inline?

        connection.exec_update(sql, "Benchdog Migrate", cast(binds))
      end

      # A string, a quoted name or a comment stays as it is. Each other `?` becomes a quoted value.
      INLINE_TOKEN = %r{'(?:[^'\\]|\\.|'')*'|"(?:[^"\\]|\\.|"")*"|`(?:[^`]|``)*`|--[^\n]*|/\*.*?\*/|\?}m
      private_constant :INLINE_TOKEN

      def inline(sql, binds)
        values = cast(binds)
        index = 0
        text = sql.gsub(INLINE_TOKEN) do |token|
          next token unless token == "?"
          raise ArgumentError, "the statement has more parameters than values" if index >= values.length

          connection.quote(values[index]).tap { index += 1 }
        end
        raise ArgumentError, "the statement has fewer parameters than values" unless index == values.length

        text
      end

      def cast(binds)
        binds.map { |value| value.is_a?(Time) ? value.utc.strftime("%Y-%m-%d %H:%M:%S.%6N") : value }
      end
    end
  end
end
