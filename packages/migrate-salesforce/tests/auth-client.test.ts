import { generateKeyPairSync } from 'node:crypto'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  SANDBOX_LOGIN_URL,
  SalesforceClient,
  SalesforceError,
  jwtAssertion,
  jwtBearerAuth,
} from '../src/index.js'
import type { FakeSalesforce } from './fake-salesforce.js'
import { API_VERSION, CLIENT_ID, TEST_PRIVATE_KEY, USERNAME } from './fake-salesforce.js'
import { FAST, openOrg } from './support.js'

describe('auth', () => {
  let org: FakeSalesforce
  let client: SalesforceClient

  beforeEach(async () => {
    ;({ org, client } = await openOrg())
  })
  afterEach(() => org.stop())

  it('gets a token with a signed assertion and keeps it', async () => {
    await client.limits()
    await client.limits()
    expect(org.count('POST', /oauth2\/token/)).toBe(1)
    const form = new URLSearchParams(org.requests[0]!.body)
    expect(form.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer')
    expect(form.get('assertion')!.split('.')).toHaveLength(3)
  })

  it('makes the sandbox host the default login URL and audience', () => {
    const now = new Date('2026-12-12T00:00:00Z')
    const assertion = jwtAssertion({
      clientId: CLIENT_ID,
      username: USERNAME,
      privateKey: TEST_PRIVATE_KEY,
      assertionLifetimeSeconds: 60,
      now: () => now,
    })
    const [header, claims] = assertion
      .split('.')
      .slice(0, 2)
      .map(part => JSON.parse(Buffer.from(part, 'base64url').toString()) as Record<string, unknown>)
    expect(header).toEqual({ alg: 'RS256', typ: 'JWT' })
    expect(claims).toEqual({
      iss: CLIENT_ID,
      sub: USERNAME,
      aud: 'https://test.salesforce.com',
      exp: now.getTime() / 1000 + 60,
    })
    expect(SANDBOX_LOGIN_URL).toBe('https://test.salesforce.com')
  })

  it('sends the token request to the sandbox host by default', async () => {
    const urls: string[] = []
    const auth = jwtBearerAuth({
      clientId: CLIENT_ID,
      username: USERNAME,
      privateKey: TEST_PRIVATE_KEY,
      fetch: url => {
        urls.push(url)
        return Promise.resolve(
          Response.json({ access_token: 'a', instance_url: 'https://x.example.invalid/' }),
        )
      },
    })
    expect(await auth.session()).toEqual({
      accessToken: 'a',
      instanceUrl: 'https://x.example.invalid',
    })
    expect(urls).toEqual(['https://test.salesforce.com/services/oauth2/token'])
  })

  it('fails when the org does not know the key', async () => {
    const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey
    const auth = jwtBearerAuth({
      clientId: CLIENT_ID,
      username: USERNAME,
      privateKey: other,
      loginUrl: org.url,
    })
    const error = await auth.session().catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(SalesforceError)
    expect((error as SalesforceError).errorCode).toBe('invalid_grant')
    expect((error as SalesforceError).status).toBe(400)
  })

  it('gets a new token after a 401, one time', async () => {
    await client.limits()
    org.tokens.clear()
    expect(await client.limits()).toHaveProperty('DailyApiRequests')
    expect(org.count('POST', /oauth2\/token/)).toBe(2)
    expect(org.count('GET', /\/limits$/)).toBe(3)
  })

  it('stops after the second 401', async () => {
    org.fault = request => (request.path.endsWith('/limits') ? 401 : null)
    const error = await client.limits().catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(SalesforceError)
    expect((error as SalesforceError).status).toBe(401)
    expect(org.count('GET', /\/limits$/)).toBe(2)
    expect(org.count('POST', /oauth2\/token/)).toBe(2)
  })

  it('takes a function that gives a ready session, and calls it again after a 401', async () => {
    await client.limits()
    const tokens = ['stale', [...org.tokens][0]!]
    let calls = 0
    const ready = new SalesforceClient({
      apiVersion: API_VERSION,
      auth: () => ({ accessToken: tokens[calls++]!, instanceUrl: org.url }),
    })
    expect(await ready.limits()).toHaveProperty('DailyApiRequests')
    expect(calls).toBe(2)
  })
})

describe('client', () => {
  let org: FakeSalesforce
  let client: SalesforceClient

  beforeEach(async () => {
    ;({ org, client } = await openOrg())
  })
  afterEach(() => org.stop())

  it('reads the describe result of an object', async () => {
    org.insert('Account', { Name: 'A' })
    const result = await client.describe('Account')
    expect(result.name).toBe('Account')
    expect(org.requests.at(-1)!.path).toBe(
      `/services/data/v${API_VERSION}/sobjects/Account/describe`,
    )
  })

  it('runs an ingest job and reads the three result lists', async () => {
    org.processOnly = 2
    const job = await client.createIngestJob({
      object: 'Account',
      operation: 'upsert',
      externalIdFieldName: 'App_Key__c',
    })
    expect(JSON.parse(org.requests.at(-1)!.body)).toEqual({
      object: 'Account',
      operation: 'upsert',
      externalIdFieldName: 'App_Key__c',
      contentType: 'CSV',
      lineEnding: 'LF',
    })
    expect(job.state).toBe('Open')
    await client.uploadIngestData(job.id, 'App_Key__c,Name\n1,One\n2,FAIL\n3,Three\n')
    await client.closeIngestJob(job.id)
    const done = await client.waitForIngestJob(job.id, FAST)
    expect(done.state).toBe('JobComplete')
    expect(done.numberRecordsFailed).toBe(1)
    const ok = await client.ingestResults(job.id, 'successfulResults')
    expect(ok).toEqual([
      { sf__Id: ok[0]!.sf__Id, sf__Created: 'true', App_Key__c: '1', Name: 'One' },
    ])
    expect(await client.ingestResults(job.id, 'failedResults')).toEqual([
      {
        sf__Id: '',
        sf__Error: 'FIELD_CUSTOM_VALIDATION_EXCEPTION:The value FAIL is not valid:--',
        App_Key__c: '2',
        Name: 'FAIL',
      },
    ])
    expect(await client.ingestResults(job.id, 'unprocessedrecords')).toEqual([
      { App_Key__c: '3', Name: 'Three' },
    ])
  })

  it('pages a query job by locator to the null locator', async () => {
    for (const name of ['A', 'B', 'C', 'D', 'E']) org.insert('Account', { Name: name })
    const job = await client.createQueryJob('SELECT Id, Name FROM Account')
    expect(JSON.parse(org.requests.at(-1)!.body)).toEqual({
      operation: 'query',
      query: 'SELECT Id, Name FROM Account',
    })
    expect((await client.waitForQueryJob(job.id, FAST)).state).toBe('JobComplete')
    const first = await client.queryResults(job.id, { maxRecords: 2 })
    expect(first.numberOfRecords).toBe(2)
    expect(first.locator).not.toBeNull()
    const second = await client.queryResults(job.id, { locator: first.locator, maxRecords: 2 })
    const third = await client.queryResults(job.id, { locator: second.locator, maxRecords: 2 })
    expect(third.locator).toBeNull()
    expect(third.numberOfRecords).toBe(1)
    expect(org.requests.at(-1)!.path).toMatch(/results\?locator=\w+&maxRecords=2$/)
    const names: string[] = []
    for await (const record of client.queryRecords('SELECT Id, Name FROM Account', FAST)) {
      names.push(record.Name!)
    }
    expect(names).toEqual(['A', 'B', 'C', 'D', 'E'])
  })

  it('gives the error code of the org', async () => {
    const error = await client.getIngestJob('750000000000000999').catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(SalesforceError)
    expect((error as SalesforceError).status).toBe(404)
    expect((error as SalesforceError).errorCode).toBe('NOT_FOUND')
  })
})
