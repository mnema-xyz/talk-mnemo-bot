import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { Client, Intents } from '@mnema-xyz/bot-sdk'
import { ConfigError, loadConfig } from '../src/config.ts'
import { clientAllowInsecure, isPrivateHttp } from '../src/private-host.ts'

// Mirrors the Client construction in src/main.ts.
function build(url: string, allowInsecureHttp = false): Client {
  return new Client({ baseUrl: url, token: 't', intents: Intents.GuildMessages, allowInsecure: clientAllowInsecure(url, allowInsecureHttp) })
}

const minimal = { MNEMA_URL: 'https://talk.example', MNEMA_TOKEN: 'tok', MNEMO_API_KEY: 'k', MNEMO_PROVIDER: 'openai', MNEMO_MODEL: 'm' }

describe('SDK client with plain http', () => {
  it('constructs for a private-network http:// URL', () => {
    assert.doesNotThrow(() => build('http://mnema-talk:8080'))
    assert.doesNotThrow(() => build('HTTP://mnema-talk:8080'))
  })
  it('refuses a public http:// URL without the opt-in', () => {
    assert.throws(() => build('http://public.example.com'))
    assert.throws(() => build('HTTP://public.example.com'))
    assert.throws(() => build('Http://public.example.com'))
  })
  it('accepts a public http:// URL only with MNEMO_ALLOW_INSECURE_HTTP', () => {
    assert.doesNotThrow(() => build('http://public.example.com', true))
  })
  it('never relaxes https', () => {
    assert.equal(clientAllowInsecure('https://public.example.com', true), false)
    assert.doesNotThrow(() => build('https://public.example.com'))
  })
})

describe('scheme case', () => {
  it('isPrivateHttp matches any scheme case', () => {
    assert.equal(isPrivateHttp('HTTP://mnema-talk:8080'), true)
    assert.equal(isPrivateHttp('Http://10.0.0.5'), true)
    assert.equal(isPrivateHttp('HTTP://public.example.com'), false)
  })
  for (const url of ['HTTP://public.example.com', 'Http://public.example.com']) {
    it(`config refuses ${url} unless opted in`, () => {
      assert.throws(() => loadConfig({ ...minimal, MNEMA_URL: url }), ConfigError)
      assert.doesNotThrow(() => loadConfig({ ...minimal, MNEMA_URL: url, MNEMO_ALLOW_INSECURE_HTTP: 'true' }))
    })
  }
})
