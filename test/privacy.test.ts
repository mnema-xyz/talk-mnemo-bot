// Who sees an answer: the bot with the SDK's real Interaction over a REST
// stub that records what goes to the server.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { describe, it } from 'node:test'
import { Interaction, Permissions, type Client } from '@mnema-xyz/bot-sdk'
import { MnemoBot } from '../src/bot/bot.ts'
import { Engine } from '../src/engine/engine.ts'
import { Budget, RateLimiter } from '../src/engine/limits.ts'
import { silentLogger } from '../src/log.ts'
import { fakeProvider } from '../src/providers/fake.ts'
import { SETTINGS } from './attachment-bot.ts'

const EPHEMERAL = 64
const READER = Permissions.ViewChannel
const WRITER = Permissions.ViewChannel | Permissions.SendMessages
const wait = () => new Promise((r) => setTimeout(r, 30))

interface Call {
  route: string
  body: { type?: number; data?: { flags?: number }; content?: string }
}

function start() {
  const calls: Call[] = []
  const log = (route: string) => (...a: unknown[]) => {
    calls.push({ route, body: a.at(-1) as Call['body'] })
    return Promise.resolve({ id: `sent${calls.length}` })
  }
  const nothing = () => Promise.resolve()
  const rest = { createInteractionResponse: log('callback'), editOriginalResponse: log('edit'), createFollowup: log('followup'), createMessage: log('message'), addReaction: nothing, removeReaction: nothing }
  const events = new EventEmitter()
  const client = Object.assign(events, { rest, commands: { set: nothing }, setPresence: () => undefined }) as unknown as Client
  const budget = new Budget({ dailyTokens: 0, dailyCostUsd: 0, inputUsdPerMTok: 0, outputUsdPerMTok: 0 })
  const provider = fakeProvider()
  const engine = new Engine({
    provider, tools: [], budget, log: silentLogger, memberLimit: new RateLimiter(0, 1), channelLimit: new RateLimiter(0, 1),
    settings: { persona: 'p', maxToolCalls: 0, maxOutputTokens: 256, providerTimeoutMs: 1000, toolTimeoutMs: 1000, sendDisplayName: false, userAgent: 't' },
  })
  new MnemoBot(client, engine, budget, { ...SETTINGS, replyInThread: true }, silentLogger)
  let n = 0
  const send = async (user: string, permissions: bigint, over: object) => {
    const member = { user: { id: user, username: user, display_name: user, avatar_url: '' }, permissions: permissions.toString() }
    events.emit('interactionCreate', new Interaction({ id: `i${++n}`, token: 't', channel_id: 'c1', application_id: 'b', member, ...over } as never, rest as never))
    await wait()
  }
  /** Whether the answer was announced as private; undefined without one. */
  const answeredPrivately = () => {
    const deferral = calls.find((c) => c.route === 'callback' && c.body.type === 5)
    return deferral && deferral.body.data?.flags === EPHEMERAL
  }
  return { calls, send, events, provider, answeredPrivately }
}

const ask = (isPrivate: boolean) => ({ type: 2, data: { id: 'x', name: 'ask', options: [{ name: 'question', type: 3, value: 'Q' }, { name: 'private', type: 5, value: isPrivate }] } })
const followUp = (calls: Call[], message: object) => {
  const id = /mnemo:follow:([\w-]+)/.exec(JSON.stringify(calls))?.[1] ?? ''
  return { type: 5, message, data: { custom_id: `mnemo:followup:${id}`, components: [{ type: 1, components: [{ type: 4, custom_id: 'question', value: 'And then?' }] }] } }
}

describe('who sees the answer to a follow-up', () => {
  const cases = [
    { who: 'a member who may write', permissions: WRITER, isPrivate: false, expected: false },
    { who: 'a member who may only read the channel', permissions: READER, isPrivate: false, expected: true },
    { who: 'a member who asked privately', permissions: WRITER, isPrivate: true, expected: true },
  ]
  for (const c of cases) {
    it(`${c.who}: ${c.expected ? 'only they' : 'the channel'}`, async () => {
      const t = start()
      await t.send('admin', Permissions.Administrator, ask(c.isPrivate))
      const submit = followUp(t.calls, { id: 'm1' })
      t.calls.length = 0
      await t.send('member', c.permissions, submit)
      assert.equal(t.answeredPrivately(), c.expected)
      assert.equal(t.provider.requests.length, 2, 'the question is answered')
    })
  }

  it('stays private when Mnemo restarted while the form was open', async () => {
    const before = start()
    await before.send('u1', WRITER, ask(true))
    const after = start()
    await after.send('u1', WRITER, followUp(before.calls, { id: 'note', flags: EPHEMERAL }))
    assert.equal(after.answeredPrivately(), true)
  })
})
