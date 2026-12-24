import '@harnessed-ts/should/register'

import { readFileSync } from 'node:fs'

import { ComponentHarness, Harness, testId } from '@harnessed-ts/core'
import type { EnvConfig, Selector } from '@harnessed-ts/core'
import type { EventsFile } from '@benchdog-ts/core'
import { describe, it } from 'vitest'

import { eventsCodegen } from '../src/index.js'
import type { CodegenLanguage } from '../src/index.js'

const root = new URL('../../../', import.meta.url)
const read = (path: string) => readFileSync(new URL(path, root), 'utf8')
const fixture = JSON.parse(read('packages/cli/tests/fixtures/benchdog.events.json')) as EventsFile

/** `eventsCodegen`, as a harness. */
class CodegenHarness extends ComponentHarness {
  static create(): CodegenHarness {
    return new CodegenHarness({ driver: 'none' })
  }

  async generate(file: EventsFile, language: CodegenLanguage): Promise<string> {
    return eventsCodegen(file, language)
  }

  /** The error message of the generator, or `''`. */
  async error(file: EventsFile, language: CodegenLanguage): Promise<string> {
    try {
      eventsCodegen(file, language)
      return ''
    } catch (e) {
      return (e as Error).message
    }
  }
}
Harness({ host: testId('benchdog-codegen') as Selector })(
  CodegenHarness as abstract new (env: EnvConfig, parentScope?: readonly Selector[]) => unknown,
  undefined as never,
)

const codegen = CodegenHarness.create()

// The Ruby and Python test suites load these files and send the events with a Tracker.
describe('the generated files that the tests use', () => {
  it('TypeScript', async () => {
    await codegen
      .generate(fixture, 'ts')
      .should.equal(read('packages/cli/tests/fixtures/benchdog-events.ts'))
  })
  it('Ruby', async () => {
    await codegen
      .generate(fixture, 'ruby')
      .should.equal(read('ruby/benchdog/spec/fixtures/benchdog_events.rb'))
  })
  it('Python', async () => {
    await codegen
      .generate(fixture, 'python')
      .should.equal(read('python/benchdog/tests/benchdog_events.py'))
  })
})

describe('names', () => {
  it('refuses a property name that is not a Ruby and Python name', async () => {
    const file: EventsFile = { events: { e: { properties: { 'a/b': { type: 'string' } } } } }
    await codegen.generate(file, 'ts').should.match(/'a\/b'\?: string/)
    await codegen
      .error(file, 'ruby')
      .should.equal(
        'The property "a/b" of the event "e" is not a name in Ruby and Python. Use a-z, 0-9 and _.',
      )
    await codegen
      .error({ events: { e: { properties: { class: {} } } } }, 'python')
      .should.equal(
        'The property "class" of the event "e" is a keyword in Ruby or Python. Use another name.',
      )
  })

  it('makes a class name from the event name', async () => {
    await codegen
      .generate({ events: { '2fa.sent-now': {} } }, 'python')
      .should.match(/class Event2faSentNow:/)
  })
})

describe('enums in Python', () => {
  it('writes the values of an enum as Python literals', async () => {
    const file: EventsFile = {
      events: {
        e: { properties: { mode: { enum: ['a', 1, true, false, null] } }, required: ['mode'] },
      },
    }
    await codegen
      .generate(file, 'python')
      .should.contain('mode: Literal["a", 1, True, False, None]')
  })
})

describe('a type that the spec does not name, in Python', () => {
  // Each unknown type is an object type, also a name that is on Object.prototype.
  it.each(['object', 'unknown', 'constructor', 'toString', 'valueOf', '__proto__'])(
    'writes dict[str, Any] for the type %s',
    async type => {
      const file = JSON.parse(
        `{"events":{"e":{"properties":{"p":{"type":"${type}"}},"required":["p"]}}}`,
      ) as EventsFile
      await codegen.generate(file, 'python').should.contain('    p: dict[str, Any]\n')
    },
  )
})

describe('a type that is not a text, in Python', () => {
  const python = (json: string) => codegen.generate(JSON.parse(json) as EventsFile, 'python')

  it('writes dict[str, Any] for a type that is null', async () => {
    await python(
      '{"events":{"e":{"properties":{"p":{"type":null}},"required":["p"]}}}',
    ).should.contain('    p: dict[str, Any]\n')
    await python(
      '{"events":{"e":{"properties":{"p":{"type":["string",null]}},"required":["p"]}}}',
    ).should.contain('    p: str | dict[str, Any]\n')
  })

  it('throws a TypeError for an enum value that JSON cannot write', async () => {
    const file = { events: { e: { properties: { p: { enum: [undefined, 1] } } } } } as EventsFile
    await codegen.error(file, 'python').should.match(/reading 'replace'/)
  })
})
