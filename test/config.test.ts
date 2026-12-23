import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { ConfigError, insecureHttpWarnings, loadConfig } from '../src/config.ts'

const minimal = { MNEMA_URL: 'https://talk.example.org/', MNEMA_TOKEN: 'mnb_test', MNEMO_API_KEY: 'sk-test' }

function problems(env: Record<string, string>): string[] {
  try {
    loadConfig(env)
  } catch (err) {
    if (err instanceof ConfigError) return err.problems
    throw err
  }
  return []
}

describe('plain http (L23)', () => {
  const accepted = [
    'http://localhost:8080',
    'http://127.0.0.1:8080',
    'http://[::1]:8080',
    'http://10.1.2.3:8080',
    'http://172.16.0.5',
    'http://172.31.255.255',
    'http://192.168.1.20:8080',
    'http://100.64.0.1',
    'http://100.127.255.254',
    'http://169.254.10.10',
    'http://[fd12:3456::1]:8080',
    'http://[fc00::1]',
    'http://[fe80::1]',
    'http://mnema-talk:8080',
    'http://talk',
    'http://talk.local',
    'http://talk.internal:8080',
    'http://nas.lan',
    'http://talk.home.arpa',
  ]
  const refused = [
    'http://talk.example.org:8080',
    'http://example.org',
    'http://8.8.8.8',
    'http://172.15.0.1',
    'http://172.32.0.1',
    'http://100.63.0.1',
    'http://100.128.0.1',
    'http://192.169.1.1',
    'http://[2001:db8::1]',
    'http://[2606:4700::1111]',
    'http://notlocal.example.org',
    'http://evil.local.example.org',
  ]
  for (const url of accepted) {
    it(`accepts ${url} without the opt-in`, () => {
      assert.deepEqual(problems({ ...minimal, MNEMA_URL: url }), [])
    })
  }
  for (const url of refused) {
    it(`refuses ${url} unless opted in`, () => {
      const env = { ...minimal, MNEMA_URL: url }
      assert.ok(problems(env).some((x) => x.startsWith('MNEMA_URL: http://')))
      assert.deepEqual(problems({ ...env, MNEMO_ALLOW_INSECURE_HTTP: 'true' }), [])
    })
  }
  it('warns once per setting for http:// to a private host, never for https or an opt-in', () => {
    const c = loadConfig({ ...minimal, MNEMA_URL: 'http://mnema-talk:8080' })
    assert.equal(insecureHttpWarnings(c).length, 1)
    assert.match(insecureHttpWarnings(c)[0] as string, /^MNEMA_URL uses plain http:\/\//)
    assert.deepEqual(insecureHttpWarnings(loadConfig(minimal)), [])
    assert.deepEqual(insecureHttpWarnings(loadConfig({ ...minimal, MNEMA_URL: 'http://mnema-talk:8080', MNEMO_ALLOW_INSECURE_HTTP: 'true' })), [])
  })
  it('refuses http:// for the provider only when an API key would travel with it', () => {
    const env = { ...minimal, MNEMO_PROVIDER: 'openai-compatible', MNEMO_MODEL: 'm', MNEMO_BASE_URL: 'http://llm.example.org:11434/v1' }
    assert.ok(problems(env).some((x) => x.startsWith('MNEMO_BASE_URL: http://')))
    assert.deepEqual(problems({ ...env, MNEMO_API_KEY: '' }), [])
  })
})

describe('config', () => {
  it('applies defaults: Anthropic, a cheap model, all key-free tools', () => {
    const c = loadConfig(minimal)
    assert.equal(c.mnemaUrl, 'https://talk.example.org')
    assert.equal(c.provider, 'anthropic')
    assert.equal(c.model, 'claude-haiku-5-5')
    assert.equal(c.sendDisplayName, false)
    assert.equal(c.priceInputPerMTok, 0.1)
    assert.ok(c.tools.includes('weather'))
    assert.deepEqual(c.allowedChannels, [])
    assert.equal(c.dataDir, 'data', 'the budget survives restarts by default')
  })

  it('names every missing or wrong variable at once', () => {
    const p = problems({ MNEMO_PROVIDER: 'openai', MNEMO_MAX_TOOL_CALLS: 'lots', MNEMO_TOOLS: 'weather,shell' })
    assert.ok(p.some((x) => x.startsWith('MNEMA_URL: is required')), p.join('\n'))
    assert.ok(p.some((x) => x.startsWith('MNEMO_MAX_TOOL_CALLS:')))
    assert.ok(p.some((x) => x.startsWith('MNEMO_TOOLS:')))
    assert.ok(p.some((x) => x.startsWith('MNEMA_TOKEN')))
  })

  it('checks what each provider needs', () => {
    assert.ok(problems({ ...minimal, MNEMO_PROVIDER: 'openai' }).some((p) => p.startsWith('MNEMO_MODEL is required')))
    assert.ok(problems({ ...minimal, MNEMO_PROVIDER: 'openai-compatible', MNEMO_MODEL: 'llama3.2' }).some((p) => p.startsWith('MNEMO_BASE_URL is required')))
    const { MNEMO_API_KEY, ...noKey } = minimal
    assert.ok(problems(noKey).some((p) => p.startsWith('MNEMO_API_KEY')))
    // A local server needs no key.
    const c = loadConfig({ ...noKey, MNEMO_PROVIDER: 'openai-compatible', MNEMO_MODEL: 'llama3.2', MNEMO_BASE_URL: 'http://localhost:11434/v1' })
    assert.equal(c.apiKey, '')
  })

  it('reads secrets from *_FILE and refuses both forms at once', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mnemo-'))
    writeFileSync(join(dir, 'token'), 'mnb_from_file\n')
    const { MNEMA_TOKEN, ...rest } = minimal
    assert.equal(loadConfig({ ...rest, MNEMA_TOKEN_FILE: join(dir, 'token') }).mnemaToken, 'mnb_from_file')
    assert.ok(problems({ ...minimal, MNEMA_TOKEN_FILE: join(dir, 'token') }).some((p) => p.includes('both set')))
  })

  it('takes a JSON config file, lets the environment win, and refuses secrets in it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mnemo-'))
    const file = join(dir, 'mnemo.config.json')
    writeFileSync(file, JSON.stringify({ $schema: './x.json', maxToolCalls: 2, allowedChannels: ['a', 'b'], memberLimitPerMinute: 9 }))
    const c = loadConfig({ ...minimal, MNEMO_CONFIG: file, MNEMO_MEMBER_LIMIT_PER_MINUTE: '3' })
    assert.equal(c.maxToolCalls, 2)
    assert.deepEqual(c.allowedChannels, ['a', 'b'])
    assert.equal(c.memberLimitPerMinute, 3)

    writeFileSync(file, JSON.stringify({ apiKey: 'sk-oops', colour: 'blue' }))
    const p = problems({ ...minimal, MNEMO_CONFIG: file })
    assert.ok(p.some((x) => x.includes('"apiKey" looks like a secret')))
    assert.ok(p.some((x) => x.includes('unknown setting "colour"')))
  })
})

describe('config: combinations and attachments', () => {
  it('needs prices for a cost budget on an unknown model', () => {
    const p = problems({ ...minimal, MNEMO_MODEL: 'some-new-model', MNEMO_DAILY_COST_BUDGET_USD: '1' })
    assert.ok(p.some((x) => x.startsWith('MNEMO_DAILY_COST_BUDGET_USD needs prices')))
  })

  it('needs both prices for a cost budget, not only one', () => {
    const base = { ...minimal, MNEMO_MODEL: 'some-new-model', MNEMO_DAILY_COST_BUDGET_USD: '1' }
    for (const [set, other] of [['MNEMO_PRICE_INPUT_PER_MTOK', 'MNEMO_PRICE_OUTPUT_PER_MTOK'], ['MNEMO_PRICE_OUTPUT_PER_MTOK', 'MNEMO_PRICE_INPUT_PER_MTOK']] as const) {
      assert.ok(problems({ ...base, [set]: '4' }).some((x) => x.includes('needs prices')), set)
      assert.equal(loadConfig({ ...base, [set]: '4', [other]: '0' }).dailyCostBudgetUsd, 1, 'a side that is free on purpose')
    }
    assert.equal(loadConfig({ ...base, MNEMO_MODEL: 'claude-opus-5-5', MNEMO_PRICE_INPUT_PER_MTOK: '3' }).priceOutputPerMTok, 20)
  })

  it('pairs the search provider with its key', () => {
    assert.ok(problems({ ...minimal, MNEMO_SEARCH_PROVIDER: 'brave' }).some((p) => p.includes('MNEMO_SEARCH_API_KEY is missing')))
    assert.equal(loadConfig({ ...minimal, MNEMO_SEARCH_PROVIDER: 'brave', MNEMO_SEARCH_API_KEY: 'b' }).searchApiKey, 'b')
  })

  it('configures attachments and enforces the 10 MB upper bound', () => {
    const c = loadConfig(minimal)
    assert.equal(c.attachments.enabled, true)
    assert.equal(c.attachments.maxBytes, 10 * 1024 * 1024)
    assert.equal(c.attachments.askConsent, true)
    assert.equal(c.vision, true)

    const over = problems({ ...minimal, MNEMO_ATTACHMENTS_MAX_BYTES: '20000000' })
    assert.ok(over.some((p) => p.includes('attachments') || p.includes('10485760')))

    const customized = loadConfig({
      ...minimal,
      MNEMO_ATTACHMENTS_ENABLED: 'false',
      MNEMO_ATTACHMENTS_MAX_BYTES: '5000000',
      MNEMO_ATTACHMENTS_ASK_CONSENT: 'false',
      MNEMO_ATTACHMENTS_PROVIDER_NAME: 'CustomAI',
      MNEMO_ATTACHMENTS_LOCAL: 'true',
      MNEMO_VISION: 'false',
    })
    assert.equal(customized.attachments.enabled, false)
    assert.equal(customized.attachments.maxBytes, 5_000_000)
    assert.equal(customized.attachments.askConsent, false)
    assert.equal(customized.attachments.providerName, 'CustomAI')
    assert.equal(customized.attachments.local, true)
    assert.equal(customized.vision, false)
  })
})
