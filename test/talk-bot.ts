// The bot with the SDK's real Interaction over a REST stub that records what
// goes to the server. Shared by the privacy tests.
import { EventEmitter } from 'node:events'
import { Interaction, Permissions, type Client } from '@mnema-xyz/bot-sdk'
import { MnemoBot, type BotSettings } from '../src/bot/bot.ts'
import { Engine } from '../src/engine/engine.ts'
import { Budget, RateLimiter } from '../src/engine/limits.ts'
import { silentLogger } from '../src/log.ts'
import { fakeProvider } from '../src/providers/fake.ts'
import { ProviderError, type ChatResponse } from '../src/providers/types.ts'
import type { Tool } from '../src/tools/types.ts'
import { makeStream, SETTINGS } from './attachment-bot.ts'

export const EPHEMERAL = 64
export const READER = Permissions.ViewChannel
export const WRITER = Permissions.ViewChannel | Permissions.SendMessages
/** Lets the bot's promise chains run: every stub answers at once. */
export const wait = async () => {
  for (let n = 0; n < 50; n++) await new Promise((r) => setImmediate(r))
}

/** The file on a message, and on every message the server is asked for. */
export const FILE = { id: 'a1', filename: 'a.txt', mime_type: 'text/plain', size_bytes: 5 }

export interface Call {
  route: string
  body: { type?: number; data?: { flags?: number }; content?: string }
}

type Route = 'addReaction' | 'getMessage' | 'callback' | 'edit' | 'followup' | 'message' | 'editMessage' | 'download'
/** Runs before the server's answer to a request comes back, with the id that
 * answer has; it may throw instead. */
export type Hooks = Partial<Record<Route, (id: string, body: Call['body']) => unknown>>

export function start(steps: Parameters<typeof fakeProvider>[0] = [], hooks: Hooks = {}, settings: Partial<BotSettings> = {}, limits: { member?: number; tokens?: number; tools?: Tool[] } = {}) {
  const calls: Call[] = []
  let ids = 0
  const log = (route: Route) => async (...a: unknown[]) => {
    const body = a.at(-1) as Call['body']
    calls.push({ route, body })
    const id = `sent${++ids}`
    await hooks[route]?.(id, body)
    return { id }
  }
  const nothing = () => Promise.resolve()
  const rest = { createInteractionResponse: log('callback'), editOriginalResponse: log('edit'), createFollowup: log('followup'), createMessage: log('message'), editMessage: log('editMessage'), getMessage: async (_c: string, id: string) => {
    await hooks.getMessage?.(id, {})
    return { ...message(id, 'look', { parent_id: undefined, user_id: 'bob', username: 'bob', display_name: 'Bob' }), attachments: [FILE] }
  }, addReaction: async (_c: string, id: string) => { await hooks.addReaction?.(id, {}) }, removeReaction: nothing, downloadAttachment: async (id: string) => {
    await hooks.download?.(id, {})
    return { contentType: 'text/plain', size: 5, filename: 'a.txt', stream: makeStream([Buffer.from('hello')]) }
  } }
  const events = new EventEmitter()
  const client = Object.assign(events, { rest, commands: { set: nothing }, setPresence: () => undefined }) as unknown as Client
  const budget = new Budget({ dailyTokens: limits.tokens ?? 0, dailyCostUsd: 0, inputUsdPerMTok: 0, outputUsdPerMTok: 0 })
  const provider = fakeProvider(steps)
  const engine = new Engine({
    provider, tools: limits.tools ?? [], budget, log: silentLogger, memberLimit: new RateLimiter(limits.member ?? 0, 60_000), channelLimit: new RateLimiter(0, 1),
    settings: { persona: 'p', maxToolCalls: limits.tools?.length ?? 0, maxOutputTokens: 256, providerTimeoutMs: 1000, toolTimeoutMs: 1000, sendDisplayName: false, userAgent: 't' },
  })
  const bot = new MnemoBot(client, engine, { ...SETTINGS, replyInThread: true, ...settings }, silentLogger)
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
  /** An event in the middle of something else: nothing waits for it. */
  const fire = (event: string, data: object) => void events.emit(event, data)
  const emit = async (event: string, data: object) => {
    fire(event, data)
    await wait()
  }
  events.emit('ready', { user: { id: 'bot', username: 'mnemo', handle: 'mnemo' }, session_id: 's' })
  /** What the provider got with the last question. */
  const lastRequest = () => JSON.stringify(provider.requests.at(-1))
  return { bot, budget, calls, send, emit, fire, provider, answeredPrivately, lastRequest }
}

export const ask = (isPrivate: boolean) => ({ type: 2, data: { id: 'x', name: 'ask', options: [{ name: 'question', type: 3, value: 'Q' }, { name: 'private', type: 5, value: isPrivate }] } })
export const followUp = (calls: Call[], message: object) => {
  const id = /mnemo:follow:([\w-]+)/.exec(JSON.stringify(calls))?.[1] ?? ''
  return { type: 5, message, data: { custom_id: `mnemo:followup:${id}`, components: [{ type: 1, components: [{ type: 4, custom_id: 'question', value: 'And then?' }] }] } }
}

export const message = (id: string, content: string, over: object = {}) => ({
  id, channel_id: 'c1', user_id: 'anna', username: 'anna', display_name: 'anna', content, mentions: ['bot'], is_bot: false, is_edited: false, parent_id: 'root', ...over,
})
export const click = (kind: string, calls: Call[]) => {
  const id = new RegExp(`mnemo:${kind}:([\\w-]+)`).exec(JSON.stringify(calls))?.[1] ?? ''
  return { type: 3, message: { id: 'answer' }, data: { custom_id: `mnemo:${kind}:${id}`, component_type: 2 } }
}

/** The calls with these numbers (from 1) run until they are stopped, as a real
 * provider's do; `then` happens once such a call runs, and may let it finish. */
export function hang(t: ReturnType<typeof start>, then: Record<number, () => unknown>) {
  const chat = t.provider.chat.bind(t.provider)
  const stopped: number[] = []
  t.provider.chat = async (req) => {
    const answer = chat(req)
    const n = t.provider.requests.length
    const act = then[n]
    if (!act) return answer
    return new Promise<ChatResponse>((resolve, reject) => {
      req.signal.addEventListener('abort', () => {
        stopped.push(n)
        reject(new ProviderError('the request was cancelled'))
      })
      setImmediate(() => { if (act() === 'finish') resolve(answer) })
    })
  }
  return stopped
}
