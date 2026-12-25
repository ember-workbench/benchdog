import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { WRAPPED_LINTERS, lintMigration } from '../src/lint.js'

const golden = (path: string): string =>
  readFileSync(
    fileURLToPath(new URL(`../../../spec/vectors/migrate/compile/${path}`, import.meta.url)),
    'utf8',
  )

const codes = (text: string, migrator: 'rails' | 'django'): string[] =>
  lintMigration(text, migrator)
    .findings.filter(finding => !finding.allowed)
    .map(finding => finding.code)

const rails = (body: string, header = ''): string => `${header}
class Change < ActiveRecord::Migration[7.1]
  def change
${body}
  end
end
`

const django = (operations: string, header = ''): string => `${header}
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = []
    operations = [
${operations}
    ]
`

describe('lintMigration for Rails', () => {
  it('passes a migration that only adds', () => {
    const report = lintMigration(rails('    add_column :users, :locale, :string'), 'rails')
    expect(report).toMatchObject({ phase: 'pre', schema: ['add_column'], data: [], findings: [] })
  })

  it('refuses a data change in the chain', () => {
    expect(codes(rails('    User.where(locale: nil).update_all(locale: "en")'), 'rails')).toEqual([
      'data_in_chain',
    ])
    expect(codes(rails('    execute "UPDATE users SET locale = \'en\'"'), 'rails')).toEqual([
      'data_in_chain',
    ])
  })

  it('reads SQL in lowercase', () => {
    expect(codes(rails('    execute "update users set locale = 1"'), 'rails')).toEqual([
      'data_in_chain',
    ])
    expect(codes(rails('    execute "alter table users drop column a"'), 'rails')).toEqual([
      'destructive_pre_deploy',
    ])
  })

  it.each<[string, string]>([
    [
      'a heredoc',
      "execute <<~SQL.squish\n      -- it's\n      update users\n      set a = 1\n    SQL",
    ],
    [
      'a heredoc in parentheses',
      "execute(<<-'STATEMENT', 'Fill')\n      delete from users\n    STATEMENT",
    ],
    ['a call on a connection', "User.connection.exec_update('delete from users') # don't"],
    ['two strings', 'execute "update users " \\\n      "set a = 1"'],
    ['a sum of strings', 'execute("\\nupdate \\"users\\" " +\n      "set a = 1")'],
    [
      'a string with a percent sign',
      'safety_assured { execute %q{delete from users where a = (1)} }',
    ],
    ['a variable', 'drop_sql = <<~EOS\n      delete from users\n    EOS\n    execute drop_sql'],
    ['mixed case', "execute 'Delete From users'"],
  ])('reads SQL in lowercase in %s', (_name, body) => {
    expect(codes(rails(`    ${body}`), 'rails')).toEqual(['data_in_chain'])
  })

  it.each([
    'add_column :users, :email2, :string # drop column email in the next release',
    'add_column :users, :a, :string, comment: "The column to rename to"',
    "add_column :users, :a, :string, comment: 'We drop table users, then insert into logs'",
    'add_index :users, :a # execute "drop table users" later',
    `execute "select 1" # don't drop table users`,
    `execute("select 1", "a"); say "We drop column a later"`,
    `execute "select 1"\n    say "We drop column a later"`,
    `execute "comment on column users.a is 'We drop column b, it''s old'"`,
    'execute <<~SQL\n      -- We drop table users later\n      /* delete from users */\n      select 1\n    SQL',
    "say <<~TEXT\n      We drop column a. Don't insert into users.\n    TEXT",
  ])('does not read English text as SQL: %s', body => {
    expect(codes(rails(`    ${body}`), 'rails')).toEqual([])
  })

  it('refuses a schema change and a data change in one migration', () => {
    const text = rails('    add_column :users, :locale, :string\n    User.find_each(&:save!)')
    const report = lintMigration(text, 'rails')
    expect(report.findings.map(finding => finding.code)).toEqual(['mixed_ddl_data'])
    expect(report.findings[0]!.message).toContain('add_column')
    expect(report.findings[0]!.message).toContain('find_each')
  })

  it('refuses a removal that is not a post-deploy migration', () => {
    expect(codes(rails('    remove_column :users, :locale'), 'rails')).toEqual([
      'destructive_pre_deploy',
    ])
    expect(codes(rails('    rename_column :users, :a, :b'), 'rails')).toEqual([
      'destructive_pre_deploy',
    ])
    expect(
      codes(rails('    remove_column :users, :locale', '# benchdog:phase post'), 'rails'),
    ).toEqual([])
  })

  it('permits a finding that a comment allows', () => {
    const text = rails('    User.update_all(locale: "en")', '# benchdog:allow data_in_chain')
    const report = lintMigration(text, 'rails')
    expect(report.findings).toHaveLength(1)
    expect(report.findings[0]!.allowed).toBe(true)
  })

  it('does not read a comment as code', () => {
    expect(
      codes(rails('    # User.update_all(locale: "en")\n    add_index :users, :locale'), 'rails'),
    ).toEqual([])
  })

  it('passes the migrations that the compiler writes', () => {
    const base = 'split_customer_name/expected/db/migrate/'
    const expand = lintMigration(
      golden(`${base}20261212070000_benchdog_split_customer_name_expand.rb`),
      'rails',
    )
    expect(expand).toMatchObject({ phase: 'pre', generated: true, findings: [] })
    const contract = lintMigration(
      golden(`${base}20261212070001_benchdog_split_customer_name_contract.rb`),
      'rails',
    )
    expect(contract).toMatchObject({ phase: 'post', generated: true, findings: [] })
    expect(contract.destructive).toEqual(['remove_column'])
  })
})

describe('lintMigration for Django', () => {
  it('passes a migration that only adds', () => {
    const text = django(
      '        migrations.AddField("user", "locale", models.TextField(null=True)),',
    )
    expect(lintMigration(text, 'django')).toMatchObject({
      phase: 'pre',
      schema: ['AddField'],
      findings: [],
    })
  })

  it('refuses RunPython and data SQL in the chain', () => {
    expect(codes(django('        migrations.RunPython(fill),'), 'django')).toEqual([
      'data_in_chain',
    ])
    expect(
      codes(django('        migrations.RunSQL("DELETE FROM accounts_user"),'), 'django'),
    ).toEqual(['data_in_chain'])
  })

  it.each([
    'migrations.RunSQL("delete from users"),',
    'migrations.RunSQL(  # don\'t lock :(\n            sql=[("update users "\n             "set a = %s", [1])]),',
    'migrations.RunSQL("""\n            insert into users values (1)\n        """),',
    'migrations.RunSQL(FILL),\n    ]\n\nFILL_SQL = """\nupdate users set a = 1"""\nx = [',
  ])('reads SQL in lowercase: %s', operation => {
    expect(codes(django(`        ${operation}`), 'django')).toEqual(['data_in_chain'])
  })

  it.each([
    'migrations.AddField("user", "a", models.TextField(help_text="We drop column email later")),',
    'migrations.AddField("user", "a", models.TextField(null=True)),  # then drop table users',
    `migrations.RunSQL("select 1"),  # don't rename to b`,
    `migrations.RunSQL("select 1", migrations.RunSQL.noop, hints={}),\n        own("We drop table a"),`,
  ])('does not read English text as SQL: %s', operation => {
    const header = '"""We drop column email later, and we insert into logs."""'
    expect(codes(django(`        ${operation}`, header), 'django')).toEqual([])
  })

  it('refuses a schema change and a data change in one migration', () => {
    const text = django(
      '        migrations.AddField("user", "locale", models.TextField(null=True)),\n        migrations.RunPython(fill),',
    )
    expect(codes(text, 'django')).toEqual(['mixed_ddl_data'])
  })

  it('refuses a removal that is not a post-deploy migration', () => {
    const remove = '        migrations.RemoveField(model_name="user", name="locale"),'
    expect(codes(django(remove), 'django')).toEqual(['destructive_pre_deploy'])
    expect(codes(django(remove, '# benchdog:phase post'), 'django')).toEqual([])
    expect(
      codes(django('        migrations.RunSQL("ALTER TABLE t DROP COLUMN c"),'), 'django'),
    ).toEqual(['destructive_pre_deploy'])
  })

  it('passes the migrations that the compiler writes', () => {
    const base = 'django_normalize_email/expected/apps/accounts/migrations/'
    const expand = lintMigration(
      golden(`${base}0004_benchdog_django_normalize_email_expand.py`),
      'django',
    )
    expect(expand).toMatchObject({ phase: 'pre', generated: true, findings: [] })
    const contract = lintMigration(
      golden(`${base}0005_benchdog_django_normalize_email_contract.py`),
      'django',
    )
    expect(contract).toMatchObject({ phase: 'post', generated: true, findings: [] })
  })
})

describe('WRAPPED_LINTERS', () => {
  it('finds strong_migrations in a Gemfile.lock', () => {
    const [linter] = WRAPPED_LINTERS.rails
    expect(linter!.evidence.test('GEM\n  specs:\n    strong_migrations (2.1.0)\n')).toBe(true)
    expect(linter!.evidence.test('GEM\n  specs:\n    rails (8.0.0)\n')).toBe(false)
  })

  it('finds django-migration-linter in a dependency file', () => {
    const [linter] = WRAPPED_LINTERS.django
    expect(linter!.evidence.test('django==5.2\ndjango-migration-linter==5.2.0\n')).toBe(true)
  })
})
