// The daily budget with PDFs, whose tokens only the provider can count, and
// with a model whose price depends on the length of the prompt.
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { loadConfig } from '../src/config.ts'
import { Engine } from '../src/engine/engine.ts'
import { Budget, RateLimiter } from '../src/engine/limits.ts'
import { silentLogger } from '../src/log.ts'
import { anthropicProvider } from '../src/providers/anthropic.ts'
import { fakeProvider } from '../src/providers/fake.ts'
import { ProviderError, type ChatRequest, type ChatResponse, type Provider } from '../src/providers/types.ts'

const ENV = { MNEMA_URL: 'https://t.example', MNEMA_TOKEN: 'x', MNEMO_API_KEY: 'k' }
const PDF = { type: 'document' as const, mediaType: 'application/pdf', data: 'JVBERi0xLjQK' }

function budgetFor(env: Record<string, string> = {}, stateFile?: string): Budget {
  const c = loadConfig({ ...ENV, ...env })
  return new Budget({
    dailyTokens: c.dailyTokenBudget, dailyCostUsd: c.dailyCostBudgetUsd, inputUsdPerMTok: c.priceInputPerMTok, outputUsdPerMTok: c.priceOutputPerMTok, longPrompt: c.priceLongPrompt, stateFile,
  }, () => new Date('2026-12-23T10:00:00Z'))
}

function setup(budget: Budget, count: (() => Promise<number>) | undefined, answer: Partial<ChatResponse>[]) {
  const fake = fakeProvider(answer)
  let counts = 0
  const provider: Provider = count
    ? { ...fake, chat: (r: ChatRequest) => fake.chat(r), countTokens: () => { counts++; return count() } }
    : fake
  const engine = new Engine({
    provider, tools: [], budget, log: silentLogger, memberLimit: new RateLimiter(0, 1), channelLimit: new RateLimiter(0, 1),
    settings: { persona: 'p', maxToolCalls: 2, maxOutputTokens: 1000, providerTimeoutMs: 1000, toolTimeoutMs: 1000, sendDisplayName: false, userAgent: 't' },
  })
  const ask = (attachments = [PDF]) => engine.ask({ question: 'sum it up', history: [], userId: 'u', channelId: 'c', attachments })
  return { ask, requests: fake.requests, counts: () => counts }
}

const usage = (inputTokens: number, outputTokens = 500) => ({ text: 'ok', usage: { inputTokens, outputTokens } })

describe('budget: questions with a PDF', () => {
  it('several at the same time stay inside the day together', async () => {
    const budget = budgetFor()
    const t = setup(budget, () => Promise.resolve(300_000), [usage(300_000)])
    const results = await Promise.all(Array.from({ length: 6 }, () => t.ask()))
    assert.equal(results.filter((r) => r.kind === 'answer').length, 3)
    assert.ok(budget.snapshot().inputTokens <= 1_000_000)
    const refused = results.find((r) => r.kind === 'refused')
    assert.match(refused?.kind === 'refused' ? refused.text : '', /PDF needs more than is left/)
    assert.equal(budget.hasRoom(), true, 'short questions are still answered')
  })

  it('a dollar budget refuses one that costs more than the day', async () => {
    const t = setup(budgetFor({ MNEMO_MODEL: 'claude-opus-5-5', MNEMO_DAILY_COST_BUDGET_USD: '1' }), () => Promise.resolve(900_000), [usage(900_000)])
    assert.equal((await t.ask()).kind, 'refused')
    assert.equal(t.requests.length, 0)
  })

  it('without a count it is only sent when a full context window fits', async () => {
    const failing = () => Promise.reject(new ProviderError('down', 500, true))
    for (const count of [failing, undefined]) {
      const t = setup(budgetFor(), count, [usage(900_000)])
      const r = await t.ask()
      assert.match(r.kind === 'refused' ? r.text : '', /could not check how much of the budget/)
      assert.equal(t.requests.length, 0)
      assert.equal((await setup(budgetFor({ MNEMO_DAILY_TOKEN_BUDGET: '2000000' }), count, [usage(900_000)]).ask()).kind, 'answer')
    }
  })

  it('is counted once per question, and not at all without a PDF or a budget', async () => {
    const twoRounds = [{ toolCalls: [{ id: 't', name: 'none', input: {} }], usage: { inputTokens: 1000, outputTokens: 10 } }, usage(1100)]
    const t = setup(budgetFor(), () => Promise.resolve(1000), twoRounds)
    assert.equal((await t.ask()).kind, 'answer')
    assert.equal(t.requests.length, 2)
    assert.equal(t.counts(), 1)
    await t.ask([])
    assert.equal(t.counts(), 1)
    const free = setup(budgetFor({ MNEMO_DAILY_TOKEN_BUDGET: '0' }), () => Promise.resolve(1000), [usage(1000)])
    assert.equal((await free.ask()).kind, 'answer')
    assert.equal(free.counts(), 0)
  })

  it('Anthropic counts the same prompt as the call', async () => {
    const sent: { path: string; body: Record<string, unknown> }[] = []
    const fetchStub = (url: string | URL | Request, init?: RequestInit) => {
      const path = new URL(url instanceof Request ? url.url : url).pathname
      sent.push({ path, body: JSON.parse(init?.body as string) as Record<string, unknown> })
      const body = path.endsWith('count_tokens')
        ? { input_tokens: 4321 }
        : { id: 'm', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content: [], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }
      return Promise.resolve(new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } }))
    }
    const p = anthropicProvider({ apiKey: 'k', model: 'claude-haiku-5-5', effort: 'low', timeoutMs: 1000, fetch: fetchStub })
    const req: ChatRequest = { system: 's', context: 'c', turns: [{ role: 'user', text: 'q', attachments: [PDF] }], tools: [{ name: 't', description: 'd', inputSchema: { type: 'object' } }], maxOutputTokens: 10, signal: AbortSignal.timeout(1000) }
    assert.equal(await p.countTokens?.(req), 4321)
    await p.chat(req)
    const [count, call] = sent
    assert.equal(count?.path, '/v1/messages/count_tokens')
    assert.deepEqual({ ...count.body, max_tokens: 10 }, call?.body)
  })
})

describe('budget: the price of long prompts', () => {
  it('Haiku costs five times as much for every token of a call over 100,000 prompt tokens', () => {
    const b = budgetFor()
    assert.equal(b.costUsd({ inputTokens: 100_000, outputTokens: 1000 }).toFixed(4), '0.0105')
    assert.equal(b.costUsd({ inputTokens: 200_000, outputTokens: 1000, cacheReadTokens: 100_000 }).toFixed(4), '0.0575')
  })

  it('the day adds up call by call, also over a restart', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'mnemo-')), 'budget.json')
    const b = budgetFor({}, file)
    for (let n = 0; n < 3; n++) b.add({ inputTokens: 90_000, outputTokens: 0 })
    assert.equal(b.snapshot().costUsd.toFixed(4), '0.0270')
    b.add({ inputTokens: 200_000, outputTokens: 0 })
    assert.equal(b.snapshot().costUsd.toFixed(4), '0.1270')
    assert.equal(budgetFor({}, file).snapshot().costUsd.toFixed(4), '0.1270')
  })

  it('a state file from before the cost was kept is priced by its sums', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'mnemo-')), 'budget.json')
    writeFileSync(file, JSON.stringify({ day: '2026-12-23', inputTokens: 500_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }))
    assert.equal(budgetFor({}, file).snapshot().costUsd.toFixed(4), '0.0500')
  })

  it('an answer shows the sum of its calls', async () => {
    const t = setup(budgetFor(), () => Promise.resolve(90_000), [{ toolCalls: [{ id: 't', name: 'none', input: {} }], usage: { inputTokens: 90_000, outputTokens: 0 } }, usage(90_000, 0)])
    const r = await t.ask()
    assert.equal(r.kind === 'answer' && r.costUsd.toFixed(4), '0.0180')
  })

  it('a configured price holds for every length', () => {
    const b = budgetFor({ MNEMO_PRICE_INPUT_PER_MTOK: '1', MNEMO_PRICE_OUTPUT_PER_MTOK: '2' })
    assert.equal(b.costUsd({ inputTokens: 1_000_000, outputTokens: 0 }), 1)
  })
})
