import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { describe, it } from 'node:test'
import { Permissions, type Client, type Interaction } from '@mnema-xyz/bot-sdk'
import { MnemoBot, type BotSettings } from '../src/bot/bot.ts'
import { commandsFor } from '../src/bot/commands.ts'
import { Engine } from '../src/engine/engine.ts'
import { Budget, RateLimiter } from '../src/engine/limits.ts'
import { silentLogger } from '../src/log.ts'
import { fakeProvider } from '../src/providers/fake.ts'
import { ProviderError, type Provider } from '../src/providers/types.ts'
import { BUILTIN_TOOLS } from '../src/tools/index.ts'

interface Sent {
  content?: string
  ephemeral?: boolean
  components?: { components: { custom_id?: string; customId?: string; label?: string }[] }[]
}

const SETTINGS: BotSettings = {
  allowedChannels: [],
  adminUserIds: ['admin'],
  maxRegenerations: 2,
  replyInThread: false,
  sendDisplayName: false,
  thread: { maxTurns: 12, maxChars: 12000, ttlMs: 3600_000 },
}

function setup(over: Partial<BotSettings> = {}, budget = new Budget({ dailyTokens: 0, dailyCostUsd: 0, inputUsdPerMTok: 0, outputUsdPerMTok: 0 }), provider: Provider = fakeProvider()) {
  const events = new EventEmitter()
  const registered: string[][] = []
  const posted: Sent[] = []
  const client = Object.assign(events, {
    commands: {
      set: (c: { name: string }[]) => {
        registered.push(c.map((x) => x.name))
        return Promise.resolve()
      },
    },
    setPresence: () => undefined,
    rest: { addReaction: () => Promise.resolve(), removeReaction: () => Promise.resolve(), createMessage: (_c: string, body: Sent) => Promise.resolve({ id: `p${posted.push(body)}` }) },
  }) as unknown as Client
  const engine = new Engine({
    provider,
    tools: BUILTIN_TOOLS,
    settings: {
      persona: 'You are Mnemo.',
      maxToolCalls: 3,
      maxOutputTokens: 1024,
      providerTimeoutMs: 5000,
      toolTimeoutMs: 5000,
      sendDisplayName: false,
      userAgent: 'Mnemo-test',
    },
    memberLimit: new RateLimiter(100, 60_000),
    channelLimit: new RateLimiter(100, 60_000),
    budget,
    log: silentLogger,
  })
  new MnemoBot(client, engine, { ...SETTINGS, ...over }, silentLogger)
  const run = (i: object) => {
    events.emit('interactionCreate', i)
    return new Promise<void>((resolve) => setTimeout(resolve, 20))
  }
  return { events, registered, posted, run }
}

/** A fake interaction that records what it sent. */
function fake(
  kind: { command: string; options?: Record<string, string | boolean>; permissions?: bigint } | { customId: string; permissions?: bigint },
  userId = 'u1',
  channelId = 'c1',
) {
  const sent: Sent[] = []
  const command = 'command' in kind
  const perms = ('permissions' in kind && kind.permissions !== undefined) ? kind.permissions : 0n
  const i = {
    user: { id: userId, username: userId, display_name: userId },
    channelId,
    commandName: command ? kind.command : '',
    customId: command ? '' : kind.customId,
    options: new Map(Object.entries(command ? (kind.options ?? {}) : {})),
    fields: new Map<string, string>(),
    member: {
      permissions: perms.toString(),
    },
    isCommand: () => command,
    isButton: () => !command,
    isModalSubmit: () => false,
    hasPermission: (perm: bigint) => (perms & Permissions.Administrator) === Permissions.Administrator || (perms & perm) === perm,
    reply: (d: Sent) => Promise.resolve(void sent.push(d)),
    deferReply: () => Promise.resolve(),
    deferUpdate: () => Promise.resolve(),
    editReply: (d: Sent) => Promise.resolve(void sent.push(d)),
    followUp: (d: Sent) => Promise.resolve(void sent.push(d)),
  }
  return { i: i as unknown as Interaction, sent }
}

/** The last message with a text; an edit that only takes old buttons away has none. */
const lastText = (sent: Sent[]) => sent.findLast((m) => m.content !== undefined)
const buttonsOf = (s: Sent | undefined) => (s?.components ?? []).flatMap((r) => r.components.map((c) => c.label))

/** Runs /ask and returns the custom id of the Regenerate button, if any. */
async function ask(t: ReturnType<typeof setup>, over: { private?: boolean; channel?: string } = {}) {
  const a = fake({ command: 'ask', options: { question: 'What is 2+2?', private: over.private ?? false } }, 'u1', over.channel ?? 'c1')
  await t.run(a.i)
  const last = a.sent.at(-1)
  const regen = last?.components?.[0]?.components.find((c) => c.label === 'Regenerate')
  return { last, regen: regen?.custom_id ?? regen?.customId }
}

describe('answer buttons', () => {
  it('never offer Details; Regenerate and Follow up remain', async () => {
    const t = setup()
    const { last } = await ask(t)
    assert.deepEqual(buttonsOf(last), ['Regenerate', 'Follow up'])
  })

  it('offer no Regenerate when MNEMO_MAX_REGENERATIONS is 0', async () => {
    const t = setup({ maxRegenerations: 0 })
    const { last } = await ask(t)
    assert.deepEqual(buttonsOf(last), ['Follow up'])
  })
})

describe('/details', () => {
  it('is registered with default_member_permissions restricting it to administrators', async () => {
    assert.deepEqual(commandsFor().map((c) => c.name), ['ask', 'details'])
    const details = commandsFor().find((c) => c.name === 'details')
    assert.equal(details?.default_member_permissions, Permissions.Administrator.toString())
    const t = setup()
    t.events.emit('ready', { user: { id: 'bot', username: 'mnemo' }, session_id: 's' })
    await new Promise((r) => setTimeout(r, 20))
    assert.deepEqual(t.registered, [['ask', 'details']])
  })

  it('shows an admin how the last public answer was made, privately', async () => {
    const t = setup()
    await ask(t)
    const d = fake({ command: 'details' }, 'admin')
    await t.run(d.i)
    assert.equal(d.sent.length, 1)
    assert.equal(d.sent[0]?.ephemeral, true)
    assert.match(d.sent[0]?.content ?? '', /How this answer was made/)
    assert.match(d.sent[0]?.content ?? '', /fake-model/)
  })

  it('refuses a member privately and leaks nothing', async () => {
    const t = setup()
    await ask(t)
    const d = fake({ command: 'details' }, 'u1')
    await t.run(d.i)
    assert.equal(d.sent[0]?.ephemeral, true)
    assert.equal(d.sent.length, 1)
    assert.equal(d.sent[0]?.content, 'Only Mnemo admins can see how an answer was made.')
    assert.equal(d.sent[0]?.components, undefined)
  })

  it('refuses members when no admin is configured and user is not an administrator', async () => {
    const t = setup({ adminUserIds: [] })
    await ask(t)
    const d = fake({ command: 'details' }, 'regular-user')
    await t.run(d.i)
    assert.match(d.sent[0]?.content ?? '', /Only Mnemo admins/)
  })

  it('allows a server administrator even when adminUserIds is empty', async () => {
    const t = setup({ adminUserIds: [] })
    await ask(t)
    const d = fake({ command: 'details', permissions: Permissions.Administrator }, 'admin-member')
    await t.run(d.i)
    assert.equal(d.sent.length, 1)
    assert.equal(d.sent[0]?.ephemeral, true)
    assert.match(d.sent[0]?.content ?? '', /How this answer was made/)
    assert.match(d.sent[0]?.content ?? '', /fake-model/)
  })

  it('does not show details of a private answer', async () => {
    const t = setup()
    await ask(t, { private: true })
    const d = fake({ command: 'details' }, 'admin')
    await t.run(d.i)
    assert.match(d.sent[0]?.content ?? '', /no recent public answer/)
  })
})

describe('after connecting', () => {
  const ready = { user: { id: 'bot', username: 'mnemo' }, session_id: 's' }

  it('shows its presence also when the commands could not be registered', async () => {
    const t = setup()
    const shown: unknown[] = []
    Object.assign(t.events, { commands: { set: () => Promise.reject(new Error('503')) }, setPresence: (p: unknown) => shown.push(p) })
    t.events.emit('ready', ready)
    await new Promise((r) => setImmediate(r))
    assert.equal(shown.length, 1)
    assert.match(JSON.stringify(shown[0]), /Ask me: \/ask or @mention/)
  })

  it('registers its commands also when the presence could not be set', async () => {
    const t = setup()
    Object.assign(t.events, { setPresence: () => { throw new Error('closed') } })
    t.events.emit('ready', ready)
    await new Promise((r) => setImmediate(r))
    assert.deepEqual(t.registered, [['ask', 'details']])
  })
})

describe('regeneration limit', () => {
  it('lets the asker regenerate twice, then the button is gone', async () => {
    const t = setup()
    const first = await ask(t)
    assert.ok(first.regen)

    const r1 = fake({ customId: first.regen }, 'u1')
    await t.run(r1.i)
    const second = lastText(r1.sent)
    assert.deepEqual(buttonsOf(second), ['Regenerate', 'Follow up'])
    const regen2 = second?.components?.[0]?.components[0]
    const r2 = fake({ customId: regen2?.custom_id ?? regen2?.customId ?? '' }, 'u1')
    await t.run(r2.i)
    const third = lastText(r2.sent)
    assert.deepEqual(buttonsOf(third), ['Follow up'])
  })

  it('removes the button after the only allowed regeneration, and the old button is dead', async () => {
    const t = setup({ maxRegenerations: 1 })
    const first = await ask(t)
    const r1 = fake({ customId: first.regen ?? '' }, 'u1')
    await t.run(r1.i)
    assert.deepEqual(buttonsOf(lastText(r1.sent)), ['Follow up'])
    const stale = fake({ customId: first.regen ?? '' }, 'u1')
    await t.run(stale.i)
    assert.match(stale.sent[0]?.content ?? '', /too old/)
  })

  it('charges every regeneration to the daily budget', async () => {
    const budget = new Budget({ dailyTokens: 1_000_000, dailyCostUsd: 0, inputUsdPerMTok: 0, outputUsdPerMTok: 0 })
    const t = setup({}, budget)
    const first = await ask(t)
    const before = budget.snapshot().inputTokens
    await t.run(fake({ customId: first.regen ?? '' }, 'u1').i)
    assert.ok(budget.snapshot().inputTokens > before)
  })

  it('stays with the asker', async () => {
    const t = setup()
    const first = await ask(t)
    const other = fake({ customId: first.regen ?? '' }, 'u2')
    await t.run(other.i)
    assert.match(other.sent[0]?.content ?? '', /Only the person who asked/)
  })

  it('lets an admin regenerate anyone\'s answer, within the same limit, and the asker keeps the button', async () => {
    const t = setup({ maxRegenerations: 1 })
    const first = await ask(t)
    const byAdmin = fake({ customId: first.regen ?? '' }, 'admin')
    await t.run(byAdmin.i)
    assert.ok(byAdmin.sent.some((m) => m.content?.startsWith('You asked')))
    assert.deepEqual(buttonsOf(lastText(byAdmin.sent)), ['Follow up'])
  })

  it('lets a server administrator regenerate even when adminUserIds is empty', async () => {
    const t = setup({ adminUserIds: [], maxRegenerations: 1 })
    const first = await ask(t)
    const byAdmin = fake({ customId: first.regen ?? '', permissions: Permissions.Administrator }, 'admin-member')
    await t.run(byAdmin.i)
    assert.ok(byAdmin.sent.some((m) => m.content?.startsWith('You asked')))
    assert.deepEqual(buttonsOf(lastText(byAdmin.sent)), ['Follow up'])
  })

  it('keeps the original asker after an admin regenerates', async () => {
    const t = setup()
    const first = await ask(t)
    const byAdmin = fake({ customId: first.regen ?? '' }, 'admin')
    await t.run(byAdmin.i)
    const next = lastText(byAdmin.sent)?.components?.[0]?.components.find((c) => c.label === 'Regenerate')
    const asker = fake({ customId: next?.custom_id ?? next?.customId ?? '' }, 'u1')
    await t.run(asker.i)
    assert.ok(asker.sent.some((m) => m.content?.startsWith('You asked')))
  })
})

describe('regeneration limit: forged ids, double clicks and the budget', () => {
  it('refuses a forged Regenerate id once the limit is reached, and when it is 0', async () => {
    for (const max of [0, 1]) {
      const t = setup({ maxRegenerations: max })
      const asked = await ask(t)
      const regen = asked.regen
      let last = asked.last
      if (max === 1) {
        const r = fake({ customId: regen ?? '' }, 'u1')
        await t.run(r.i)
        last = lastText(r.sent)
      }
      const follow = last?.components?.[0]?.components.find((c) => c.label === 'Follow up')
      const forged = fake({ customId: (follow?.custom_id ?? follow?.customId ?? '').replace(':follow:', ':regen:') }, 'u1')
      const before = t.posted.length
      await t.run(forged.i)
      assert.match(forged.sent[0]?.content ?? '', /as often as allowed/)
      assert.equal(forged.sent.length, 1)
      assert.equal(t.posted.length, before)
    }
  })

  it('regenerates once on a double click', async () => {
    const t = setup()
    const first = await ask(t)
    const a = fake({ customId: first.regen ?? '' }, 'u1')
    const b = fake({ customId: first.regen ?? '' }, 'u1')
    await Promise.all([t.run(a.i), t.run(b.i)])
    const answered = [a, b].filter((x) => x.sent.some((m) => m.content?.startsWith('You asked')))
    assert.equal(answered.length, 1)
    assert.match([a, b].find((x) => !answered.includes(x))?.sent[0]?.content ?? '', /already being regenerated/)
  })

  it('refuses a regeneration once the daily budget is used up, with no buttons', async () => {
    const budget = new Budget({ dailyTokens: 10_000, dailyCostUsd: 0, inputUsdPerMTok: 0, outputUsdPerMTok: 0 })
    const t = setup({}, budget)
    const first = await ask(t)
    assert.ok(first.regen)
    // Use the day's tokens up, then try again.
    budget.add({ inputTokens: 20_000, outputTokens: 0 })
    const again = fake({ customId: first.regen ?? '' }, 'u1')
    await t.run(again.i)
    assert.match(again.sent.at(-1)?.content ?? '', /budget/)
    assert.equal(again.sent.at(-1)?.components, undefined)
  })

  it('keeps the original answer and its Regenerate button when the regeneration fails', async () => {
    let calls = 0
    const inner = fakeProvider()
    const flaky: Provider = {
      name: 'flaky',
      model: 'm',
      chat: (req) => (++calls === 2 ? Promise.reject(new ProviderError('the AI provider timed out', undefined, true)) : inner.chat(req)),
    }
    const t = setup({}, undefined, flaky)
    const first = await ask(t)
    assert.ok(first.regen)
    const failed = fake({ customId: first.regen ?? '' }, 'u1')
    await t.run(failed.i)
    assert.match(failed.sent.at(-1)?.content ?? '', /timed out/)
    // The old message was not stripped of its buttons, and no buttons on the refusal.
    assert.equal(failed.sent.some((m) => m.components !== undefined && m.components.length === 0), false)
    assert.equal(failed.sent.at(-1)?.components, undefined)
    // The record is still there: a second click regenerates.
    const again = fake({ customId: first.regen ?? '' }, 'u1')
    await t.run(again.i)
    assert.ok(again.sent.some((m) => m.content?.startsWith('You asked')))
  })
})

describe('/details scope', () => {
  it('is per channel, and a private answer does not replace the public one', async () => {
    const t = setup()
    await ask(t, { channel: 'c1' })
    const other = fake({ command: 'details' }, 'admin', 'c2')
    await t.run(other.i)
    assert.match(other.sent[0]?.content ?? '', /no recent public answer/)

    await ask(t, { channel: 'c1', private: true })
    const d = fake({ command: 'details' }, 'admin', 'c1')
    await t.run(d.i)
    assert.match(d.sent[0]?.content ?? '', /How this answer was made/)
  })
})

describe('mentions and threads', () => {
  it('count regenerations in the thread path, and /details follows the new answer', async () => {
    const t = setup({ replyInThread: true })
    t.events.emit('ready', { user: { id: 'bot', username: 'mnemo' }, session_id: 's' })
    t.events.emit('messageCreate', {
      id: 'm1', channel_id: 'c1', user_id: 'u1', username: 'u1', display_name: 'u1', is_bot: false, mentions: ['bot'], content: '<@bot> hello',
    })
    await new Promise((r) => setTimeout(r, 50))
    const buttonId = (m: Sent | undefined) => m?.components?.[0]?.components.find((c) => c.label === 'Regenerate')?.custom_id ?? ''
    const first = t.posted.at(-1)
    assert.deepEqual(buttonsOf(first), ['Regenerate'])

    await t.run(fake({ customId: buttonId(first) }, 'u1').i)
    const second = t.posted.at(-1)
    assert.notEqual(second, first)
    assert.deepEqual(buttonsOf(second), ['Regenerate'])
    await t.run(fake({ customId: buttonId(second) }, 'u1').i)
    assert.equal(buttonsOf(t.posted.at(-1)).length, 0)
    assert.equal(t.posted.at(-1)?.components, undefined)

    const d = fake({ command: 'details' }, 'admin', 'c1')
    await t.run(d.i)
    assert.match(d.sent[0]?.content ?? '', /How this answer was made/)
  })
})
