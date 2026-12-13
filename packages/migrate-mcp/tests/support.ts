import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

export const VECTORS = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../spec/vectors/migrate/compile',
)

export const vector = (path: string): string => readFileSync(join(VECTORS, path), 'utf8')

/** Values that are only in the rows of the database of the app. No tool result can have them. */
export const SECRETS = ['Zed.Secret@Private.example', 'secret-note-7f3a', 'Private Person']

export const tempDir = (): string => mkdtempSync(join(tmpdir(), 'benchdog-migrate-mcp-test-'))

export const SQLITE_SETUP = [
  `CREATE TABLE teams (id integer PRIMARY KEY, name varchar(80) NOT NULL)`,
  `CREATE TABLE users (
     id integer PRIMARY KEY AUTOINCREMENT,
     email varchar(320) NOT NULL,
     name text,
     team_id integer REFERENCES teams (id),
     score decimal(10, 2) DEFAULT 0,
     created_at datetime(6)
   )`,
  `CREATE UNIQUE INDEX idx_users_email ON users (email)`,
  `CREATE INDEX idx_users_team ON users (team_id)`,
  `CREATE TRIGGER users_touch AFTER UPDATE ON users FOR EACH ROW BEGIN UPDATE users SET created_at = created_at WHERE id = new.id; END`,
  `CREATE TABLE profiles (id integer PRIMARY KEY, user_id integer NOT NULL, bio text)`,
  `CREATE TABLE customers (id integer PRIMARY KEY, name varchar(255))`,
]

/** A SQLite file with the tables of the vectors and rows that have the secret values. */
export function sqliteMain(): { url: string; path: string } {
  const path = join(tempDir(), 'app.db')
  const db = new DatabaseSync(path)
  for (const sql of SQLITE_SETUP) db.exec(sql)
  db.exec(`INSERT INTO teams (id, name) VALUES (1, 'core')`)
  const insert = db.prepare('INSERT INTO users (email, name, team_id) VALUES (?, ?, ?)')
  insert.run(SECRETS[0]!, SECRETS[2]!, 1)
  for (let i = 0; i < 40; i++)
    insert.run(`${SECRETS[1]}-${i}@example.com`, i % 4 === 0 ? null : SECRETS[2]!, 1)
  db.exec(`INSERT INTO customers (id, name) VALUES (1, '${SECRETS[2]}')`)
  db.exec('ANALYZE')
  db.close()
  return { url: `sqlite:${path}`, path }
}

export function expectNoSecret(value: unknown): void {
  const text = JSON.stringify(value)
  for (const secret of SECRETS) {
    if (text.includes(secret) || text.toLowerCase().includes(secret.toLowerCase())) {
      throw new Error(`The result has the row value ${secret}.`)
    }
  }
}
