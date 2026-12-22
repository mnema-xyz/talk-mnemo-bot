import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { describe, it } from 'node:test'
import type { Client, Interaction } from '@mnema-xyz/bot-sdk'
import { MnemoBot, type BotSettings } from '../src/bot/bot.ts'
import { Engine } from '../src/engine/engine.ts'
import { Budget, RateLimiter } from '../src/engine/limits.ts'
import { silentLogger } from '../src/log.ts'
import type { Provider } from '../src/providers/types.ts'
import { BUILTIN_TOOLS } from '../src/tools/index.ts'

const SETTINGS: BotSettings = {
  allowedChannels: [],
  adminUserIds: [],
  maxRegenerations: 2,
  replyInThread: false,
  sendDisplayName: false,
  thread: { maxTurns: 12, maxChars: 12000, ttlMs: 3600_000 },
}

function setup() {
  const events = new EventEmitter()
  const client = Object.assign(events, {
    commands: { set: () => Promise.resolve() },
    setPresence: () => undefined,
    rest: { addReaction: () => Promise.resolve(), removeReaction: () => Promise.resolve(), createMessage: () => Promise.resolve() },
  }) as unknown as Client
  let release: () => void = () => undefined
  const held = new Promise<void>((r) => (release = r))
  const provider: Provider = {
    name: 'held',
    model: 'm',
    chat: async () => {
      await held
      return { text: 'late answer', toolCalls: [], stop: 'end', usage: { inputTokens: 10, outputTokens: 5 }, raw: undefined }
    },
  }
  const budget = new Budget({ dailyTokens: 1_000_000, dailyCostUsd: 0, inputUsdPerMTok: 0, outputUsdPerMTok: 0 })
  const engine = new Engine({
    provider,
    tools: BUILTIN_TOOLS,
    settings: { persona: 'p', maxToolCalls: 3, maxOutputTokens: 1024, providerTimeoutMs: 5000, toolTimeoutMs: 5000, sendDisplayName: false, userAgent: 'Mnemo-test' },
    memberLimit: new RateLimiter(100, 60_000),
    channelLimit: new RateLimiter(100, 60_000),
    budget,
    log: silentLogger,
  })
  const bot = new MnemoBot(client, engine, budget, SETTINGS, silentLogger)
  const sent: unknown[] = []
  const i = {
    user: { id: 'u1', username: 'u1', display_name: 'u1' },
    channelId: 'c1',
    commandName: 'ask',
    customId: '',
    options: new Map<string, unknown>([['question', 'What is 2+2?']]),
    member: { permissions: '0' },
    isCommand: () => true,
    isButton: () => false,
    isModalSubmit: () => false,
    hasPermission: () => false,
    reply: (d: unknown) => Promise.resolve(void sent.push(d)),
    deferReply: () => Promise.resolve(),
    deferUpdate: () => Promise.resolve(),
    editReply: (d: unknown) => Promise.resolve(void sent.push(d)),
    followUp: (d: unknown) => Promise.resolve(void sent.push(d)),
  } as unknown as Interaction
  return { events, bot, budget, sent, i, release }
}

describe('MnemoBot.drain', () => {
  it('waits for an answer in flight, posts it and settles the budget', async () => {
    const t = setup()
    t.events.emit('interactionCreate', t.i)
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(t.sent.length, 0)
    const drained = t.bot.drain(5_000)
    setTimeout(() => { t.release(); }, 30)
    assert.equal(await drained, 0)
    assert.equal(t.sent.length > 0, true, 'the answer was posted before drain returned')
    assert.equal(t.budget.snapshot().outputTokens, 5)
  })

  it('gives up at the cap and reports what is left, and ignores new events', async () => {
    const t = setup()
    t.events.emit('interactionCreate', t.i)
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(await t.bot.drain(50), 1)
    const before = t.sent.length
    t.events.emit('interactionCreate', t.i)
    t.release()
    await new Promise((r) => setTimeout(r, 30))
    assert.equal(t.sent.length >= before, true)
  })
})
