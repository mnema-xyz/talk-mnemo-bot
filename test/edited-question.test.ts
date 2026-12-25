// A question edited while Mnemo works on it: the running call stops and the
// question is asked once more in its new words.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { z } from 'zod'
import { ProviderError, type ChatResponse } from '../src/providers/types.ts'
import { defineTool } from '../src/tools/types.ts'
import { click, FILE, message, start, WRITER, type Call } from './talk-bot.ts'

type Bot = ReturnType<typeof start>
const OLD = '@mnemo the code is 4711'
const root = message('q1', OLD, { parent_id: undefined })
const texts = (calls: Call[]) => calls.flatMap((c) => (c.route === 'message' ? [c.body.content ?? ''] : []))
const edit = (t: Bot, content: string, over: object = {}) => { t.fire('messageUpdate', { ...root, content, is_edited: true, ...over }) }
const CHANGED = /changed while I was answering/

/** The calls with these numbers (from 1) run until they are stopped, as a real
 * provider's do; `then` happens once such a call runs, and may let it finish. */
function hang(t: Bot, then: Record<number, () => unknown>) {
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

describe('a question edited while it is answered', () => {
  it('once: the call stops, and only the new words are answered and kept', async () => {
    const t = start()
    const stopped = hang(t, { 1: () => { edit(t, '@mnemo the weather?') } })
    await t.emit('messageCreate', { ...root })
    assert.deepEqual(stopped, [1])
    assert.equal(t.provider.requests.length, 2)
    assert.doesNotMatch(t.lastRequest(), /4711/)
    assert.deepEqual(texts(t.calls), ['You asked: the weather?'])
    assert.equal(t.bot.stats().answers, 1)
    await t.emit('messageCreate', message('q2', 'and now?', { parent_id: 'q1', mentions: [] }))
    assert.match(t.lastRequest(), /the weather/)
    assert.doesNotMatch(t.lastRequest(), /4711/)
  })

  it('twice: the second call stops too, the asker is told once, and can ask on in the thread', async () => {
    const t = start()
    const stopped = hang(t, { 1: () => { edit(t, '@mnemo second') }, 2: () => { edit(t, '@mnemo third') } })
    await t.emit('messageCreate', { ...root })
    assert.deepEqual(stopped, [1, 2])
    assert.equal(t.provider.requests.length, 2)
    assert.equal(texts(t.calls).length, 1)
    assert.match(texts(t.calls)[0] ?? '', CHANGED)
    assert.equal(t.bot.stats().answers, 0)
    await t.emit('messageCreate', message('q2', 'and now?', { parent_id: 'q1', mentions: [] }))
    assert.equal(t.provider.requests.length, 3)
    assert.doesNotMatch(t.lastRequest(), /4711|second|third/)
  })

  it('and then deleted, at once or while the second call runs: nothing is posted or kept', async () => {
    const remove = (t: Bot) => { t.fire('messageDelete', { id: 'q1', channel_id: 'c1' }) }
    for (const calls of [1, 2]) {
      const t = start([], {}, {}, { member: calls })
      hang(t, {
        1: () => { edit(t, '@mnemo second'); if (calls === 1) remove(t) },
        2: () => { remove(t); return 'finish' },
      })
      await t.emit('messageCreate', { ...root })
      assert.equal(t.provider.requests.length, calls)
      assert.deepEqual(texts(t.calls), [])
      assert.deepEqual([t.bot.stats().answers, t.bot.stats().threads], [0, 0])
    }
  })

  it('during a tool call: the tool stops, and the old words are not sent again with its result', async () => {
    let stopped = false
    const slow = defineTool({
      name: 'slow', description: 'd', input: z.object({}),
      run: (_input, ctx) => new Promise((_, reject) => {
        ctx.signal.addEventListener('abort', () => { stopped = true; reject(new Error('stopped')) })
        setImmediate(() => { edit(t, '@mnemo the weather?') })
      }),
    })
    const t: Bot = start([{ toolCalls: [{ id: '1', name: 'slow', input: {} }] }, { text: 'sunny' }], {}, {}, { tools: [slow] })
    await t.emit('messageCreate', { ...root })
    assert.ok(stopped)
    assert.equal(t.provider.requests.length, 2)
    assert.match(t.lastRequest(), /the weather/)
    assert.doesNotMatch(t.lastRequest(), /4711|toolCalls/)
    assert.deepEqual(texts(t.calls), ['sunny'])
  })

  it('about a file: the accepted file goes with the new words', async () => {
    const t = start()
    await t.emit('messageCreate', { ...root, attachments: [FILE] })
    const yes = click('consent_yes', t.calls)
    t.calls.length = 0
    hang(t, { 1: () => { edit(t, '@mnemo is it long?', { attachments: [FILE] }) } })
    await t.send('anna', WRITER, yes)
    assert.equal(t.provider.requests.length, 2)
    assert.match(t.lastRequest(), /hello[^]*is it long/)
    assert.doesNotMatch(t.lastRequest(), /4711/)
    assert.equal(texts(t.calls).length, 1)
  })
})

describe('the limits and a question edited while it is answered', () => {
  it('the second call counts as a question: over the limit it is not made', async () => {
    const t = start([], {}, {}, { member: 1 })
    hang(t, { 1: () => { edit(t, '@mnemo the weather?') } })
    await t.emit('messageCreate', { ...root })
    assert.equal(t.provider.requests.length, 1)
    assert.equal(texts(t.calls).length, 1)
    assert.match(texts(t.calls)[0] ?? '', /asking quickly/)
    assert.equal(t.bot.stats().answers, 0)
  })

  it('the stopped call is booked, and with the budget used up there is no second one', async () => {
    const t = start([], {}, {}, { tokens: 1_000_000 })
    hang(t, { 1: () => { edit(t, '@mnemo the weather?') } })
    await t.emit('messageCreate', { ...root })
    assert.equal(t.provider.requests.length, 2)
    // Its real usage is unknown: the most it can have been (256 output tokens), and the second call's 5.
    assert.equal(t.budget.snapshot().outputTokens, 256 + 5)

    // Room for one such call and a little more, not for two.
    const u = start([], {}, {}, { tokens: t.budget.snapshot().inputTokens + 256 + 100 })
    hang(u, { 1: () => { edit(u, '@mnemo the weather?') } })
    await u.emit('messageCreate', { ...root })
    assert.equal(u.provider.requests.length, 1)
    assert.match(texts(u.calls)[0] ?? '', /budget/)
  })
})
