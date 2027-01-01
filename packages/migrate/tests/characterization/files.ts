// The input of the characterization test of the explainer: one migration file for each way that
// `explainMigration` reads the code of a migrator.

import type { ExplainMigrationOptions } from '../../src/explain.js'

interface MigrationFile {
  migrator?: NonNullable<ExplainMigrationOptions['migrator']>
  text: string
}

const rails = (body: string): MigrationFile => ({
  text: `class A < ActiveRecord::Migration[7.1]\n${body}\nend\n`,
})
const django = (body: string): MigrationFile => ({
  text: `from django.db import migrations, models\n\nclass Migration(migrations.Migration):\n${body}\n`,
})
const alembic = (body: string): MigrationFile => ({
  text: `from alembic import op\n\n\ndef upgrade() -> None:\n${body}\n`,
})
const kysely = (body: string): MigrationFile => ({
  text: `import { sql } from 'kysely'\n\nexport async function up(db) {\n${body}\n}\n`,
})

export const FILES: Readonly<Record<string, MigrationFile>> = {
  'rails: the calls with a rule': rails(`  disable_ddl_transaction!

  def up
    # A comment
    Benchdog::Migrate.guard!("a", phase: "cleanup_merged", plan_hash: "b")
    add_column :users, :a, :string
    add_column :users, :b, :string, null: false, limit: 8
    add_column :users, :c, :string, null: false, default: "it's"
    add_column :users, :d, :integer, default: 1.5, null: true
    add_column :users, :e, :boolean, default: true
    add_column :users, :f, :uuid, default: -> { "gen_random_uuid()" }
    add_column :users, :g, :uuid, default: nil
    add_column("users", 'h', :string, :null => false, "default" => 'x')
    add_column :users, :i, type
    add_column :users, :j, :string, **options
    add_column :users, :k, :string, null: maybe
    add_check_constraint :users, "a IS NOT NULL", name: "c", validate: false
    add_check_constraint :users, "a > 0"
    add_check_constraint :users, "a > 0", options
    add_check_constraint :users, "a > #{b}", name: "c"
    add_check_constraint :users
    validate_check_constraint :users, name: "c"
    validate_check_constraint :users, name: 'c'
    change_column_null :users, :a, false
    change_column_null :users, :a, true
    change_column_null :users, :a, maybe
    change_column_null :users, :a, false, 0
    remove_check_constraint :users, name: "c"
    add_index :users, :a
    safety_assured do
      remove_column :users, :b
    end
    create_table :notes, id: false do |t|
      t.string :a
    end
    create_table :copies, force: true do |t|
      t.string :a
    end
    create_table :plain
    drop_table :notes
    drop_table name
    User.update_all(a: 1)
    Benchdog::Migrate.contracted!("a")
  end

  def down
    drop_table :lost
  end`),
  'rails: execute': rails(`  def change
    execute "DROP TABLE a; DROP TABLE b;"
    execute('UPDATE users SET a = 1')
    execute "DROP TABLE #{name}"
    execute sql
    execute <<~SQL
      DROP TABLE c;
      INSERT INTO t VALUES (1);
    SQL
    execute(<<~'SQL')
      INSERT INTO t VALUES ('#{a}');
    SQL
    execute <<-SQL
      DROP TABLE #{name};
    SQL
    reversible do |dir|
      dir.down do
        execute <<~SQL
DROP TABLE lost;
        SQL
        execute <<~SQL
      end
    end
    execute <<~SQL
      DROP TABLE the_end_is_lost
  end`),
  'rails: lines that are not one call': rails(`  def up; drop_table :a; end
  def change
    add_column :a, :b, :string; drop_table :users
    add_column :a, :b,
      :string
    drop_table(:a) if old
    a = 1
    reversible do |dir|
      dir.up do
        drop_table :b
      end
      dir.down do
        drop_table :lost
      end
      dir.down do # lost
    drop_table :c
    end
    create_table :d do |t|
      t.string :b
        end
    drop_table :e
  end

  private

  def helper
    drop_table :lost
  end`),
  'rails: a block with no end': rails('  def up\n    create_table :a do |t|\n      t.string :b'),
  'rails: a block at the end of the file': {
    migrator: 'rails',
    text: 'def up\n  create_table :a do |t|\n    t.string :b',
  },
  'rails: no up step': rails('  def down\n    drop_table :a\n  end'),
  'rails: a comment that permits a finding': rails(
    '  # benchdog:allow destructive_pre_deploy\n  def change\n    drop_table :a\n  end',
  ),
  'django: the operations with a rule': django(`    operations = [
        migrations.RunPython(check_ledger),
        migrations.AddField(model_name="User", name="a", field=models.TextField(null=True)),
        migrations.AddField("user", "a", models.TextField()),
        migrations.AddField(model_name="user", name="b", field=models.TextField()),
        migrations.AddField(model_name="user", name="c", field=models.TextField(default="it's")),
        migrations.AddField(model_name="user", name="d", field=models.IntegerField(default=1, null=True)),
        migrations.AddField(model_name="user", name="e", field=models.IntegerField(db_default=2)),
        migrations.AddField(model_name="user", name="f", field=models.IntegerField(default=1, db_default=2)),
        migrations.AddField(model_name="user", name="g", field=models.UUIDField(default=uuid.uuid4)),
        migrations.AddField(model_name="user", name="h", field=models.TextField),
        migrations.AddField(model_name="user", name="i", field=own()),
        migrations.AddField(model_name="user", name="j"),
        migrations.AddField(model_name='user', name='k', field=models.TextField("a", null=True)),
        migrations.RemoveField(model_name="user", name="a"),
        migrations.CreateModel(name="Note", fields=[("id", models.BigAutoField(primary_key=True))]),
        migrations.DeleteModel(name="Note"),
        migrations.DeleteModel(NAME),
        migrations.AlterField(model_name="user", name="a", field=models.TextField()),
        migrations.RunPython(fill, migrations.RunPython.noop),
        migrations.RunPython(),
        migrations.RunPython(mark_contracted),
    ]

def check_ledger(apps, schema_editor):
    guard("a")

def mark_contracted(apps, schema_editor):
    contracted("a")`),
  'django: a guard with no ledger call': django(
    '    operations = [migrations.RunPython(check_ledger), migrations.RunPython(mark_contracted)]',
  ),
  'django: RunSQL': django(`    operations = [
        migrations.RunSQL("DROP TABLE a; DROP TABLE b", migrations.RunSQL.noop),
        migrations.RunSQL(sql="""DROP TABLE c""", reverse_sql="SELECT 1"),
        migrations.RunSQL(["DROP TABLE d", 'DROP TABLE e']),
        migrations.RunSQL("DROP TABLE " "f"),
        migrations.RunSQL(f"DROP TABLE {name}"),
        migrations.RunSQL(SQL),
        migrations.RunSQL(r"DROP TABLE raw"),
        migrations.RunSQL(reverse_sql="SELECT 1"),
        migrations.RunSQL(),
        migrations.RunSQL("SELECT 'a\\tb\\n'"),
        migrations.SeparateDatabaseAndState(
            database_operations=[migrations.RunSQL("DROP TABLE g"), own()],
            state_operations=[migrations.RunSQL("DROP TABLE lost")],
        ),
        migrations.SeparateDatabaseAndState([migrations.RunSQL("DROP TABLE h")], []),
        migrations.SeparateDatabaseAndState(state_operations=[]),
        migrations.SeparateDatabaseAndState(None, []),
    ]`),
  'django: the list of operations':
    django(`    operations = [migrations.RunSQL("DROP TABLE a")] + more
    operations += [RunSQL("DROP TABLE b"), *others, own(migrations.RunSQL("DROP TABLE c"))]
    operations: list = operations + [RunSQL("DROP TABLE d")]  # don't
    operations[0:0] = [RunSQL("DROP TABLE e")]
    operations.append(RunSQL("DROP TABLE f"))
    operations.insert(0, RunSQL("DROP TABLE g"))
    operations.extend([RunSQL("DROP TABLE h")])
    operations.append(a, b)
    operations.pop()
    operations == []
    migrations.RunSQL("DROP TABLE i"); "migrations.RunSQL('DROP TABLE lost')"
    from operations import (a,
        b)
    from = a
    operations = [RunSQL("DROP TABLE j")] + \\
        [RunSQL("DROP TABLE k"), 'text'] if a else "b"
    operations = [RunSQL("DROP TABLE l")] own
    x = operations.append
    operations = own(
    migrations.RunSQL("DROP TABLE no_end"`),
  'django: a list that the file does not show': django(
    '    Base.operations += [migrations.RunSQL("DROP TABLE a")]',
  ),
  'django: no list of operations': django('    dependencies = []'),
  'alembic: the calls': alembic(`    bind = op.get_bind()
    bind.exec_driver_sql("DROP TABLE a")
    op.execute("ALTER TABLE t ADD COLUMN a int " "NOT NULL")  # don't (
    op.execute(text)
    op.execute()
    op.add_column("t", sa.Column("a", sa.Text()))
    op.get_bind().execute("DROP TABLE b")
    meta.tables["a"].drop(bind)
    with op.batch_alter_table("t") as batch:
        pass


def downgrade() -> None:
    op.execute("DROP TABLE lost")`),
  'alembic: an empty up step': alembic('    """Nothing."""\n    pass'),
  'alembic: no call that it can read': alembic('    helper()'),
  'alembic: a call with no end': alembic('    op.execute("DROP TABLE a"'),
  'alembic: no up step': { migrator: 'alembic', text: 'x = 1' },
  'kysely: the calls': kysely(`  // don't (
  await sql.raw('DROP TABLE a').execute(db)
  await sql.raw<number>("DROP TABLE \\"b\\"").execute(db)
  await sql.raw(\`DROP TABLE c\`).execute(db)
  await sql.raw(\`DROP TABLE \${name}\`).execute(db)
  await sql\`DROP TABLE d\`.execute(db)
  await db.schema.dropTable('e').execute()
  await db.insertInto('f').values({ a: 1 }).execute()
  await db.executeQuery(query)
  await db.executeQuery(sql.raw('DROP TABLE g').compile(db))
}

export async function down(db) {
  await sql.raw('DROP TABLE lost').execute(db)`),
  'kysely: an empty up step': {
    text: "import { Kysely } from 'kysely'\nexport const up = () => {}",
  },
  'kysely: no call that it can read': kysely('  await helper(db)'),
  'kysely: no up step': { migrator: 'kysely', text: 'export const a = 1' },
  'sql: the format from the text': { text: 'DROP TABLE a;\nDROP TABLE b;' },
  'sql: the format from the migrator': {
    migrator: 'prisma',
    text: '-- ActiveRecord::Migration\nDROP TABLE a;',
  },
}
