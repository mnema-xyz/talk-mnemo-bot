// Something is deleted or edited while its answer is still being written or
// posted: the answer comes later and must bring nothing back.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { ask, click, followUp, message, start, WRITER, type Call } from './talk-bot.ts'

type Bot = ReturnType<typeof start>
const root = (content = '@mnemo first question') => message('root', content, { parent_id: undefined })
const deleted = (id: string, parent_id?: string) => ({ id, channel_id: 'c1', parent_id })
const textsOf = (calls: readonly Call[]) => calls.filter((c) => c.route !== 'callback').map((c) => c.body.content ?? '')

/** Runs fn once the provider has the next answer, before Mnemo gets it. */
function whileAnswering(t: Bot, fn: () => void) {
  const chat = t.provider.chat.bind(t.provider)
  t.provider.chat = async (req) => {
    t.provider.chat = chat
    const res = await chat(req)
    fn()
    return res
  }
}

/** A thread with an answered first question; the next call list starts empty. */
async function thread() {
  const t = start()
  await t.emit('messageCreate', root())
  assert.equal(t.bot.stats().threads, 1)
  const first = [...t.calls]
  t.calls.length = 0
  return { ...t, first }
}

describe('a question deleted while it is answered', () => {
  it('gets no answer in the channel', async () => {
    const t = await thread()
    whileAnswering(t, () => { t.fire('messageDelete', deleted('m2', 'root')) })
    await t.emit('messageCreate', message('m2', 'the code is 4711'))
    assert.equal(t.provider.requests.length, 2)
    assert.deepEqual(textsOf(t.calls), [])
    assert.equal(t.bot.stats().answers, 1, 'only the first answer is kept')
  })

  it('is known to the provider as withdrawn, so that it does not try again by itself', async () => {
    const t = await thread()
    const seen: (boolean | undefined)[] = []
    const chat = t.provider.chat.bind(t.provider)
    t.provider.chat = (req) => {
      seen.push(req.still?.())
      t.fire('messageDelete', deleted('m2', 'root'))
      seen.push(req.still?.())
      return chat(req)
    }
    await t.emit('messageCreate', message('m2', 'the code is 4711'))
    assert.deepEqual(seen, [true, false])
  })

  it('is not sent to the provider again after a tool was used', async () => {
    const t = start([{ toolCalls: [{ id: '1', name: 'none', input: {} }] }, { text: 'done' }])
    whileAnswering(t, () => { t.fire('messageDelete', deleted('root')) })
    await t.emit('messageCreate', root('@mnemo the code is 4711'))
    assert.equal(t.provider.requests.length, 1)
    assert.deepEqual(textsOf(t.calls), [])
    const u = start([{ toolCalls: [{ id: '1', name: 'none', input: {} }] }, { text: 'done' }])
    await u.emit('messageCreate', root())
    assert.equal(u.provider.requests.length, 2)
    assert.deepEqual(textsOf(u.calls), ['done'])
  })

  it('gets none in a deleted thread, which stays forgotten', async () => {
    const t = await thread()
    whileAnswering(t, () => { t.fire('messageDelete', deleted('root')) })
    await t.emit('messageCreate', message('m2', 'the code is 4711'))
    assert.deepEqual(textsOf(t.calls), [])
    assert.deepEqual([t.bot.stats().threads, t.bot.stats().answers], [0, 0])
  })

  it('does not bring its thread back when the thread goes while the answer is posted', async () => {
    let parts = 0
    const t: Bot = start([], { message: () => { if (++parts === 2) t.fire('messageDelete', deleted('root')) } })
    await t.emit('messageCreate', root())
    await t.emit('messageCreate', message('m2', 'the code is 4711'))
    assert.equal(parts, 2)
    assert.deepEqual([t.bot.stats().threads, t.bot.stats().answers], [0, 0])
  })
})

describe('an answer that builds on words deleted or edited away meanwhile', () => {
  it('is not posted when an earlier question was edited; the asker is told and Mnemo stays in the thread', async () => {
    const t = await thread()
    whileAnswering(t, () => { t.fire('messageUpdate', { ...root('@mnemo never mind'), is_edited: true }) })
    await t.emit('messageCreate', message('m2', 'which one was it?'))
    const [text, ...more] = textsOf(t.calls)
    assert.match(text ?? '', /changed while I was answering/)
    assert.deepEqual(more, [])
    await t.emit('messageCreate', message('m3', 'and now?', { mentions: [] }))
    assert.equal(t.provider.requests.length, 3)
  })

  it('is not posted when an earlier message of the thread was deleted', async () => {
    const t = await thread()
    await t.emit('messageCreate', message('m2', 'the code is 4711'))
    t.calls.length = 0
    whileAnswering(t, () => { t.fire('messageDelete', deleted('m2', 'root')) })
    await t.emit('messageCreate', message('m3', 'which code?', { user_id: 'ben' }))
    assert.match(t.lastRequest(), /4711/)
    assert.equal(t.calls.length, 1)
    assert.match(textsOf(t.calls)[0] ?? '', /changed while I was answering/)
  })

  it('is not posted by Follow up when the answer it follows was deleted', async () => {
    const t = start()
    await t.send('anna', WRITER, ask(false))
    const answer = `sent${t.calls.findIndex((c) => c.route === 'edit') + 1}`
    const submit = followUp(t.calls, { id: answer })
    t.calls.length = 0
    whileAnswering(t, () => { t.fire('messageDelete', deleted(answer)); })
    await t.send('ben', WRITER, submit)
    assert.equal(t.provider.requests.length, 2)
    assert.equal(textsOf(t.calls).length, 1, 'the announced reply does not stay open')
    assert.match(textsOf(t.calls)[0] ?? '', /changed while I was answering/)
    assert.equal(t.bot.stats().answers, 0)
  })

  it('is not posted by Regenerate, in a thread and under /ask; only who clicked is told', async () => {
    const t = await thread()
    const u = start()
    await u.send('anna', WRITER, ask(false))
    const answer = `sent${u.calls.findIndex((c) => c.route === 'edit') + 1}`
    for (const [bot, first, gone] of [[t, t.first, deleted('root')], [u, [...u.calls], deleted(answer)]] as [Bot, Call[], object][]) {
      bot.calls.length = 0
      whileAnswering(bot, () => { bot.fire('messageDelete', gone); })
      await bot.send('anna', WRITER, click('regen', first))
      const said = bot.calls.filter((c) => c.body.content !== undefined)
      assert.equal(said.length, 1)
      assert.equal(said[0]?.route, 'followup')
      assert.equal((said[0]?.body as { flags?: number }).flags, 64)
      assert.match(said[0]?.body.content ?? '', /changed while I was answering/)
      assert.equal(bot.bot.stats().answers, 0)
    }
  })
})
