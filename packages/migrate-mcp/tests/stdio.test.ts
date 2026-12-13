import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { TOOL_NAMES } from '../src/index.js'
import { expectNoSecret, sqliteMain } from './support.js'

const bin = fileURLToPath(new URL('../dist/bin.js', import.meta.url))

/** The built server over stdio, with the client of the MCP SDK. */
describe('the server over stdio', () => {
  const main = sqliteMain()
  let client: Client

  beforeAll(async () => {
    if (!existsSync(bin)) {
      throw new Error(
        'dist/bin.js is not there. Run `pnpm --filter @benchdog-ts/migrate-mcp build`.',
      )
    }
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        (entry): entry is [string, string] => entry[1] !== undefined,
      ),
    )
    delete env.BENCHDOG_MIGRATE_SHADOW_URL
    client = new Client({ name: 'benchdog-migrate-mcp-test', version: '0.0.0' })
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [bin],
        env: { ...env, BENCHDOG_MIGRATE_DATABASE_URL: main.url },
        stderr: 'ignore',
      }),
    )
  })

  afterAll(async () => {
    await client?.close()
  })

  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args })
    const content = result.content as { type: string; text: string }[]
    return {
      isError: result.isError === true,
      value: JSON.parse(content[0]!.text) as Record<string, unknown>,
    }
  }

  it('answers initialize with its name and its safety rules', () => {
    expect(client.getServerVersion()).toMatchObject({ name: 'benchdog-migrate' })
    const instructions = client.getInstructions() ?? ''
    expect(instructions).toMatch(/No tool changes the phase of a migration/)
    expect(instructions).toMatch(/No tool writes to the database of the app/)
  })

  it('lists the seven tools, with the plan guide in propose_plan', async () => {
    const { tools } = await client.listTools()
    expect(tools.map(tool => tool.name)).toEqual([...TOOL_NAMES])
    const propose = tools.find(tool => tool.name === 'propose_plan')!
    expect(propose.description).toMatch(/How to write a plan/)
    expect(propose.inputSchema).toMatchObject({ type: 'object', required: ['plan'] })
    // No tool has a name or an argument for a phase change.
    expect(JSON.stringify(tools.map(tool => [tool.name, tool.inputSchema]))).not.toMatch(
      /advance|phase|approve/i,
    )
  })

  it('runs explain', async () => {
    const { isError, value } = await call('explain', {
      sql: 'ALTER TABLE users ADD COLUMN nick text',
      dialect: 'postgres',
    })
    expect(isError).toBe(false)
    expect(value).toMatchObject({
      ok: true,
      explanation: {
        statements: [
          {
            kind: 'add_column',
            table: 'users',
            locks: { level: 'ACCESS EXCLUSIVE', source: 'rule' },
          },
        ],
      },
    })
  })

  it('runs inspect_schema and statistics on the database of the environment', async () => {
    const schema = await call('inspect_schema', { tables: ['users'] })
    expect(schema.value).toMatchObject({
      dialect: 'sqlite',
      tables: [{ name: 'users', primaryKey: ['id'] }],
    })
    const stats = await call('statistics', { table: 'users' })
    expect(stats.value).toMatchObject({ table: 'users', rowEstimate: 41 })
    expectNoSecret([schema.value, stats.value])
  })

  it('gives a tool problem as an error result with a code', async () => {
    const shadow = await call('shadow_apply', { plan: 'id: x' })
    expect(shadow).toMatchObject({
      isError: true,
      value: { ok: false, error: { code: 'no_shadow' } },
    })
    const table = await call('statistics', { table: 'nothing' })
    expect(table).toMatchObject({ isError: true, value: { error: { code: 'table_missing' } } })
  })
})
