# frozen_string_literal: true

module Benchdog
  module Migrate
    # The dual write of one migration: it keeps the side without the authority equal to the
    # side with the authority, in the transaction of the write.
    class Sync
      attr_reader :runtime, :manifest

      def initialize(runtime, manifest)
        @runtime = runtime
        @manifest = manifest
      end

      # "forward" when the old side has the authority, "reverse" when the new side has it, and
      # nil when the app writes one side only.
      def direction
        return nil if manifest.trigger_sync?

        mode = runtime.mode(manifest.id)
        return nil unless mode["write"] == "both"

        mode["authority"] == "old" ? "forward" : "reverse"
      end

      # The column of the model that has the key of the migration.
      def key_column = manifest.key

      def after_destroy(_record) = nil

      # The rows of the keys went away with a write that did not run the callbacks.
      def removed(_keys) = nil

      def touches?(names)
        dir = direction
        !dir.nil? && names.map(&:to_s).intersect?(manifest.reads(dir) + manifest.writes(dir))
      end

      # A hook transform runs in Ruby, before the write.
      def before_save(record)
        dir = direction or return
        hook = manifest.hook(dir) or return

        values = hook.call(record.attributes.slice(manifest.key, *manifest.reads(dir)))
        manifest.writes(dir).each do |column|
          record[column] = pick(values, column) if record.has_attribute?(column)
        end
      end

      # An expression transform runs in the database, after the write.
      def after_save(record)
        dir = direction or return
        return if manifest.hook(dir) || !touches?(record.saved_changes.keys)

        name = "sync#{dir.capitalize}"
        return unless manifest.statement?(name)

        key = record[manifest.key]
        runtime.db.run_update(manifest.statement(name), "key" => key)
        row = runtime.db.run(manifest.statement("selectKey"), "key" => key).first or return
        columns = manifest.writes(dir).select { |column| record.has_attribute?(column) }
        columns.each { |column| record[column] = row[column] }
        record.clear_attribute_changes(columns)
      end

      # Makes the rows of the keys equal again, after a write that did not run the callbacks.
      def resync(keys, dir = direction)
        return 0 if dir.nil? || keys.empty?

        hook = manifest.hook(dir)
        name = "sync#{dir.capitalize}"
        return 0 if hook.nil? && !manifest.statement?(name)

        runtime.db.transaction do
          keys.each do |key|
            hook ? resync_hook(key, hook, dir) : runtime.db.run_update(manifest.statement(name), "key" => key)
          end
        end
        keys.size
      end

      # Writes the result of a hook to one row. `row` has the key and the columns of both sides.
      def write_hook(row, hook, dir)
        values = hook.call(manifest.hook_input(row, dir))
        binds = manifest.writes(dir).to_h { |column| [column, pick(values, column)] }
        statement = manifest.statement(dir == "forward" ? "writeTarget" : "writeSource")
        runtime.db.run_update(statement, binds.merge("key" => row[manifest.key]))
      end

      def pick(values, column)
        values.fetch(column) do
          values.fetch(column.to_sym) { raise Error, "The hook of #{manifest.id} gave no value for #{column}." }
        end
      end

      private

      def resync_hook(key, hook, dir)
        row = runtime.db.run(manifest.statement("lockKey"), "key" => key).first
        write_hook(row, hook, dir) if row
      end
    end

    # The dual write of a plan with two tables. One of these is on the model of each table.
    # The side :source is active while the old table has the authority. The side :target is
    # active after the cut over. The database runs the transform, after the write.
    class TableSync < Sync
      attr_reader :side

      def initialize(runtime, manifest, side)
        super(runtime, manifest)
        @side = side
      end

      def key_column = side == :source ? manifest.key : manifest.link

      # The direction of the dual write of the plan, for the two models.
      alias plan_direction direction

      def direction
        dir = plan_direction
        (dir == "forward") == (side == :source) ? dir : nil
      end

      def before_save(_record) = nil

      def after_save(record)
        if (dir = direction)
          resync([record[key_column]], dir) if record.previously_new_record? || touches?(record.saved_changes.keys)
        elsif side == :target && record.previously_new_record? && plan_direction == "forward"
          # A new target row of a move_field plan gets the value of its source row.
          resync([record[key_column]], "forward")
        end
      end

      def touches?(names)
        dir = direction
        !dir.nil? && names.map(&:to_s).intersect?(manifest.reads(dir) + [key_column])
      end

      def after_destroy(record) = removed([record[key_column]])

      # A delete goes to the other table of a table rewrite, and the ledger keeps a tombstone.
      def removed(keys)
        name = side == :source ? "deleteTarget" : "deleteSource"
        return unless direction && manifest.statement?(name)

        keys.each do |key|
          runtime.db.run_update(manifest.statement(name), "key" => key)
          runtime.ledger.tombstone(manifest.id, key)
        end
      end
    end

    # The ActiveRecord side of the dual write: the callbacks and the bulk-write guards.
    module Model
      module_function

      def syncs(model)
        model.respond_to?(:benchdog_migrate_syncs) ? model.benchdog_migrate_syncs : []
      end

      def installed?(manifest)
        names = [manifest.model_name, (manifest.target_model_name if manifest.two_tables?)].compact
        names.all? do |name|
          Object.const_defined?(name) && syncs(Object.const_get(name)).any? { |sync| sync.manifest.id == manifest.id }
        end
      end

      def install(runtime, manifest, model, side: :source)
        prepare(model)
        model.benchdog_migrate_syncs.reject! { |sync| sync.manifest.id == manifest.id }
        sync = manifest.two_tables? ? TableSync.new(runtime, manifest, side) : Sync.new(runtime, manifest)
        model.benchdog_migrate_syncs << sync
        patch(model) if manifest.sync["bulkGuard"] == "patch"
      end

      def prepare(model)
        return if model.singleton_class.method_defined?(:benchdog_migrate_syncs)

        model.singleton_class.attr_accessor(:benchdog_migrate_syncs)
        model.benchdog_migrate_syncs = []
        model.before_save { |record| Model.syncs(record.class.base_class).each { |sync| sync.before_save(record) } }
        model.after_save { |record| Model.syncs(record.class.base_class).each { |sync| sync.after_save(record) } }
        model.after_destroy { |record| Model.syncs(record.class.base_class).each { |sync| sync.after_destroy(record) } }
      end

      # The writes that do not run the callbacks: update_all, update_columns, insert_all and
      # upsert_all. After each of them the guard makes the rows equal again.
      def patch(model)
        return if model.singleton_class.include?(BulkClass)

        model.singleton_class.prepend(BulkClass)
        model.prepend(BulkRecord)
        [model, *model.descendants].each do |klass|
          [::ActiveRecord::Relation, ::ActiveRecord::AssociationRelation,
           ::ActiveRecord::Associations::CollectionProxy].each do |kind|
            klass.relation_delegate_class(kind).prepend(BulkRelation)
          end
        end
      end

      def active?(model)
        syncs(model.base_class).any?(&:direction)
      end

      # The keys of the rows of a relation, for each sync of the model.
      def keys_of(relation)
        syncs(relation.klass.base_class).to_h { |sync| [sync, relation.unscope(:order).pluck(sync.key_column)] }
      end

      def resync(keys_by_sync, names = nil)
        keys_by_sync.each { |sync, keys| sync.resync(keys) if names.nil? || sync.touches?(names) }
      end

      # Relation#update_all and Relation#delete_all.
      module BulkRelation
        def update_all(updates)
          return super unless Model.active?(klass)

          klass.transaction do
            keys = Model.keys_of(self)
            count = super
            Model.resync(keys, updates.is_a?(Hash) ? updates.keys : nil)
            count
          end
        end

        def delete_all
          return super unless Model.active?(klass)

          klass.transaction do
            keys = Model.keys_of(self)
            count = super
            keys.each { |sync, gone| sync.removed(gone) }
            count
          end
        end
      end

      # Record#update_columns (update_column calls it).
      module BulkRecord
        def update_columns(attributes)
          return super unless Model.active?(self.class)

          self.class.transaction do
            result = super
            keys = Model.syncs(self.class.base_class).to_h { |sync| [sync, [self[sync.key_column]]] }
            Model.resync(keys, attributes.keys)
            reload
            result
          end
        end
      end

      # Model.insert_all, insert_all! and upsert_all.
      module BulkClass
        %i[insert_all insert_all! upsert_all].each do |name|
          define_method(name) do |attributes, **options|
            return super(attributes, **options) unless Model.active?(self)

            transaction do
              result = super(attributes, **options)
              keys = Model.syncs(base_class).to_h do |sync|
                index = result.columns.index(sync.key_column) or
                  raise Error, "Benchdog Migrate: #{name} on #{self.name} must return the " \
                               "#{sync.key_column} column in a dual-write phase."
                [sync, result.rows.map { |row| row[index] }]
              end
              Model.resync(keys)
              result
            end
          end
        end
      end
    end
  end
end
