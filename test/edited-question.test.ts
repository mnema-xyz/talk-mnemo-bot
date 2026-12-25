// A question edited while Mnemo works on it: the answer to the old words is
// thrown away and the question is asked once more in its new ones.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { z } from 'zod'
import { ProviderError } from '../src/providers/types.ts'
import { defineTool } from '../src/tools/types.ts'
import { during, message, start, type Call } from './talk-bot.ts'

type Bot = ReturnType<typeof start>
const OLD = '@mnemo the code is 4711'
const root = message('q1', OLD, { parent_id: undefined })
const texts = (calls: Call[]) => calls.flatMap((c) => (c.route === 'message' ? [c.body.content ?? ''] : []))
const edit = (t: Bot, content: string, over: object = {}) => { t.fire('messageUpdate', { ...root, content, is_edited: true, ...over }) }
/** A tool that does this and then answers. */
const look = (act: () => void) => defineTool({ name: 'look', description: 'd', input: z.object({}), run: () => { act(); return Promise.resolve('ok') } })
const CHANGED = /changed while I was answering/

describe('a question edited while it is answered', () => {
  it('once: only the new words are answered and kept', async () => {
    const t = start()
    during(t, { 1: () => { edit(t, '@mnemo the weather?') } })
    await t.emit('messageCreate', { ...root })
    assert.equal(t.provider.requests.length, 2)
    assert.doesNotMatch(t.lastRequest(), /4711/)
    assert.deepEqual(texts(t.calls), ['You asked: the weather?'])
    assert.equal(t.bot.stats().answers, 1)
    await t.emit('messageCreate', message('q2', 'and now?', { parent_id: 'q1', mentions: [] }))
    assert.match(t.lastRequest(), /the weather/)
    assert.doesNotMatch(t.lastRequest(), /4711/)
  })

  it('twice: the asker is told once, and can ask on in the thread', async () => {
    const t = start()
    during(t, { 1: () => { edit(t, '@mnemo second') }, 2: () => { edit(t, '@mnemo third') } })
    await t.emit('messageCreate', { ...root })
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
      during(t, {
        1: () => { edit(t, '@mnemo second'); if (calls === 1) remove(t) },
        2: () => { remove(t) },
      })
      await t.emit('messageCreate', { ...root })
      assert.equal(t.provider.requests.length, calls)
      assert.deepEqual(texts(t.calls), [])
      assert.deepEqual([t.bot.stats().answers, t.bot.stats().threads], [0, 0])
    }
  })

  it('during a tool call: the old words are not sent again with its result', async () => {
    const t: Bot = start([{ toolCalls: [{ id: '1', name: 'look', input: {} }] }, { text: 'sunny' }], {}, {}, { tools: [look(() => { edit(t, '@mnemo the weather?') })] })
    await t.emit('messageCreate', { ...root })
    assert.equal(t.provider.requests.length, 2)
    assert.match(t.lastRequest(), /the weather/)
    assert.doesNotMatch(t.lastRequest(), /4711|toolCalls/)
    assert.deepEqual(texts(t.calls), ['sunny'])
  })

  it('before a tool is called: the tool does not get the old words', async () => {
    let used = 0
    const t = start([{ toolCalls: [{ id: '1', name: 'look', input: {} }] }, { text: 'sunny' }], {}, {}, { tools: [look(() => { used++ })] })
    during(t, { 1: () => { edit(t, '@mnemo the weather?') } })
    await t.emit('messageCreate', { ...root })
    assert.deepEqual([used, t.provider.requests.length], [0, 2])
  })

  it('twice, and the provider fails: the asker is told, and can ask on in the thread as well', async () => {
    const t = start()
    during(t, { 1: () => { edit(t, '@mnemo second') }, 2: () => { edit(t, '@mnemo third'); throw new ProviderError('busy', 429) } })
    await t.emit('messageCreate', { ...root })
    assert.equal(texts(t.calls).length, 1)
    assert.match(texts(t.calls)[0] ?? '', CHANGED)
    await t.emit('messageCreate', message('q2', 'and now?', { parent_id: 'q1', mentions: [] }))
    assert.equal(t.provider.requests.length, 3)
  })
})

describe('an edit that changes nothing for Mnemo', () => {
  for (const [what, content] of [['spaces and lines', '@mnemo  the code\n is 4711 '], ['where Mnemo is mentioned', 'the code is 4711 @mnemo'], ['nothing (a link preview)', OLD]] as const) {
    it(`${what}: the answer is posted and kept, with one call`, async () => {
      const t = start()
      during(t, { 1: () => { edit(t, content) } })
      await t.emit('messageCreate', { ...root })
      assert.equal(t.provider.requests.length, 1)
      assert.deepEqual(texts(t.calls), ['You asked: the code is 4711'])
      assert.deepEqual([t.bot.stats().answers, t.bot.stats().threads], [1, 1])
    })
  }

  it('changed and changed back: the answer still fits', async () => {
    const t = start()
    during(t, { 1: () => { edit(t, '@mnemo other'); edit(t, OLD) } })
    await t.emit('messageCreate', { ...root })
    assert.equal(t.provider.requests.length, 1)
    assert.equal(t.bot.stats().answers, 1)
  })
})

describe('the limits and a question edited while it is answered', () => {
  it('the second call counts as a question: over the limit it is not made', async () => {
    const t = start([], {}, {}, { member: 1 })
    during(t, { 1: () => { edit(t, '@mnemo the weather?') } })
    await t.emit('messageCreate', { ...root })
    assert.equal(t.provider.requests.length, 1)
    assert.equal(texts(t.calls).length, 1)
    assert.match(texts(t.calls)[0] ?? '', /asking quickly/)
    assert.equal(t.bot.stats().answers, 0)
  })

  it('uses up of the day exactly what as many new questions would', async () => {
    const edits = start([], {}, {}, { tokens: 1_000_000, member: 5 })
    during(edits, Object.fromEntries([1, 3, 5].map((n) => [n, () => { edits.fire('messageUpdate', { ...message(`m${n}`, '@mnemo new', { parent_id: undefined }), is_edited: true }) }])))
    for (const n of [1, 3, 5, 6]) await edits.emit('messageCreate', message(`m${n}`, '@mnemo old', { parent_id: undefined }))
    const questions = start([], {}, {}, { tokens: 1_000_000, member: 5 })
    for (let n = 1; n <= 6; n++) await questions.emit('messageCreate', message(`m${n}`, '@mnemo old', { parent_id: undefined }))
    assert.equal(edits.provider.requests.length, 5)
    assert.equal(questions.provider.requests.length, 5)
    assert.deepEqual(edits.budget.snapshot(), questions.budget.snapshot())
  })

  it('with the budget used up there is no second call', async () => {
    const t = start([{ text: 'x', usage: { inputTokens: 5000, outputTokens: 1 } }], {}, {}, { tokens: 5000 })
    during(t, { 1: () => { edit(t, '@mnemo the weather?') } })
    await t.emit('messageCreate', { ...root })
    assert.equal(t.provider.requests.length, 1)
    assert.match(texts(t.calls)[0] ?? '', /budget/)
  })
})
