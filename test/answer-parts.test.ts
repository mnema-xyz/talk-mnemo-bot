// A long answer goes out in several messages; one of them, or the question,
// is deleted while the rest is still being posted.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { ask, click, message, start, WRITER, type Call } from './talk-bot.ts'

type Bot = ReturnType<typeof start>
const PARTS = ['a', 'b', 'c'].map((c) => c.repeat(3000))
const long = { text: PARTS.join('\n\n') }
const question = message('q1', '@mnemo the code is 4711', { parent_id: undefined })
const gone = (id: string, parent_id?: string) => ({ id, channel_id: 'c1', parent_id })
/** The posted parts by their letter, other texts as they are. */
const posted = (calls: Call[]) => calls.flatMap((c) => (c.body.content === undefined ? [] : [PARTS.includes(c.body.content) ? (c.body.content[0] ?? '') : c.body.content]))

describe('a part deleted while the answer is posted', () => {
  it('stops an answer to /ask and keeps nothing of it', async () => {
    for (const deleteAt of [1, 2, 3]) {
      let n = 0
      const first: string[] = []
      const hook = (id: string) => {
        first.push(id)
        if (++n === deleteAt) t.fire('messageDelete', gone(first[0] ?? ''))
      }
      const t: Bot = start([long], { edit: hook, followup: hook })
      await t.send('anna', WRITER, ask(false))
      assert.deepEqual(posted(t.calls), ['a', 'b', 'c'].slice(0, deleteAt))
      assert.equal(t.bot.stats().answers, 0, `deleted at part ${deleteAt}`)
    }
  })

  it('stops an answer in the channel (MNEMO_REPLY_IN_THREAD=false) and in a thread', async () => {
    for (const replyInThread of [false, true]) {
      const t: Bot = start([long], { message: (id) => { t.fire('messageDelete', gone(id, replyInThread ? 'q1' : undefined)) } }, { replyInThread })
      await t.emit('messageCreate', question)
      assert.deepEqual(posted(t.calls), ['a'])
      assert.equal(t.bot.stats().answers, 0)
    }
  })

  it('of an answer regenerated in a thread: neither it nor the one it replaced is kept', async () => {
    let regenerating = false
    const t: Bot = start([{ text: 'old words' }, { text: 'new words' }, { text: 'ok' }], { message: (id) => { if (regenerating) t.fire('messageDelete', gone(id, 'q1')) } })
    await t.emit('messageCreate', question)
    regenerating = true
    await t.send('anna', WRITER, click('regen', t.calls))
    regenerating = false
    assert.equal(posted(t.calls).at(-1), 'new words')
    assert.equal(t.bot.stats().answers, 0)
    await t.emit('messageCreate', message('q2', 'and now?', { parent_id: 'q1' }))
    assert.doesNotMatch(t.lastRequest(), /words/)
  })

  it('of a regenerated answer: the new one is not kept, the old one still works', async () => {
    let regenerating = false
    const t: Bot = start([{ text: 'short' }, long, { text: 'third' }], { followup: (id) => { if (regenerating) t.fire('messageDelete', gone(id)) } })
    await t.send('anna', WRITER, ask(false))
    const regenerate = click('regen', t.calls)
    t.calls.length = 0
    regenerating = true
    await t.send('anna', WRITER, regenerate)
    assert.deepEqual(posted(t.calls), ['a'])
    assert.equal(t.bot.stats().answers, 1)
    regenerating = false
    t.calls.length = 0
    await t.send('anna', WRITER, regenerate)
    assert.deepEqual(posted(t.calls), ['third'])
  })
})

describe('the question deleted or edited while the answer is posted', () => {
  it('posts no further part; after an edit the asker is told', async () => {
    for (const [event, data, rest] of [
      ['messageDelete', gone('q1'), []],
      ['messageUpdate', { ...question, content: '@mnemo never mind', is_edited: true }, [/changed while I was answering/]],
    ] as const) {
      let n = 0
      const t: Bot = start([long], { message: () => { if (++n === 1) t.fire(event, data) } }, { replyInThread: false })
      await t.emit('messageCreate', { ...question })
      const [first, ...more] = posted(t.calls)
      assert.equal(first, 'a')
      assert.equal(more.length, rest.length)
      for (const re of rest) assert.match(more[0] ?? '', re)
      assert.equal(t.bot.stats().answers, 0)
    }
  })
})
