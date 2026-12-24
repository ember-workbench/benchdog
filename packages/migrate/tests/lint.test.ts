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
