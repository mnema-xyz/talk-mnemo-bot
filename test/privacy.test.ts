// Who sees an answer, and what is forgotten with a deleted or edited message.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { Permissions } from '@mnema-xyz/bot-sdk'
import { ask, click, EPHEMERAL, followUp, message, READER, start, wait, WRITER } from './talk-bot.ts'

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

/** A thread with three questions; the second one has the text in question. */
async function thread() {
  const t = start()
  await t.emit('messageCreate', message('root', '@mnemo first question', { parent_id: undefined }))
  await t.emit('messageCreate', message('m2', 'the code is 4711'))
  const answers = t.calls.filter((c) => c.route === 'message')
  const second = t.calls.slice(-1)
  await t.emit('messageCreate', message('m3', 'third question'))
  assert.equal(answers.length, 2)
  assert.match(t.lastRequest(), /4711/)
  return { ...t, second }
}
const askAgain = (t: Awaited<ReturnType<typeof thread>>) => t.emit('messageCreate', message('m4', 'what was said?', { user_id: 'ben' }))

describe('deleted and edited messages', () => {
  it('a deleted question is forgotten with its answer, the rest of the thread stays', async () => {
    const t = await thread()
    await t.emit('messageDelete', { id: 'm2', channel_id: 'c1', parent_id: 'root' })
    await askAgain(t)
    assert.equal(t.provider.requests.length, 4, 'Mnemo still answers in the thread')
    assert.doesNotMatch(t.lastRequest(), /4711/)
    assert.match(t.lastRequest(), /first question/)
    assert.match(t.lastRequest(), /third question/)
  })

  it('a deleted answer is forgotten with its question', async () => {
    const t = await thread()
    const id = `sent${t.calls.findIndex((c) => c === t.second[0]) + 1}`
    await t.emit('messageDelete', { id, channel_id: 'c1', parent_id: 'root' })
    await askAgain(t)
    assert.doesNotMatch(t.lastRequest(), /4711/)
    assert.match(t.lastRequest(), /third question/)
  })

  it('a deleted message the memory does not know empties the thread, and Mnemo still answers there', async () => {
    const t = await thread()
    await t.emit('messageDelete', { id: 'unknown', channel_id: 'c1', parent_id: 'root' })
    await askAgain(t)
    assert.equal(t.provider.requests.length, 4)
    assert.doesNotMatch(t.lastRequest(), /4711|first question/)
  })

  it('a deleted /ask answer is not sent again from the follow-up below it', async () => {
    const t = start()
    await t.send('anna', WRITER, { type: 2, data: { id: 'x', name: 'ask', options: [{ name: 'question', type: 3, value: 'the code is 4711' }] } })
    const answer = `sent${t.calls.findIndex((c) => c.route === 'edit') + 1}`
    const submit = followUp(t.calls, { id: answer })
    t.calls.length = 0
    await t.send('ben', WRITER, submit)
    assert.match(t.lastRequest(), /4711/)
    const regenerate = click('regen', t.calls)
    await t.emit('messageDelete', { id: answer, channel_id: 'c1' })
    await t.send('ben', WRITER, regenerate)
    assert.equal(t.provider.requests.length, 2)
  })

  it('the deleted first message of a thread takes the later questions with it', async () => {
    // Talk removes the replies as well, but announces only the first message.
    const t = await thread()
    await t.emit('messageDelete', { id: 'root', channel_id: 'c1' })
    await t.send('anna', WRITER, click('regen', t.second))
    assert.equal(t.provider.requests.length, 3)
    await askAgain(t)
    assert.doesNotMatch(JSON.stringify(t.provider.requests.slice(3)), /4711|third question/)
  })

  it('an edited question is forgotten; a pin, or a preview after the edit, forgets nothing', async () => {
    const t = await thread()
    await t.emit('messageUpdate', message('m2', 'the code is 4711', { is_pinned: true }))
    await t.emit('messageUpdate', message('m3', 'third question', { is_pinned: true, is_edited: true }))
    await askAgain(t)
    assert.match(t.lastRequest(), /4711/)
    for (let n = 0; n < 2; n++) await t.emit('messageUpdate', message('m2', 'never mind', { is_edited: true }))
    await t.emit('messageCreate', message('m5', 'and now?'))
    assert.doesNotMatch(t.lastRequest(), /4711/)
    assert.match(t.lastRequest(), /first question[^]*third question/)
  })
})

describe('messages deleted or edited while Mnemo is at work', () => {
  it('a question deleted or edited while it is answered is not kept', async () => {
    // An edited question is asked once more, in its new words.
    for (const [event, data, requests] of [
      ['messageDelete', { id: 'm2', channel_id: 'c1', parent_id: 'root' }, 3],
      ['messageUpdate', message('m2', 'never mind', { is_edited: true }), 4],
    ] as const) {
      const t = start()
      await t.emit('messageCreate', message('root', '@mnemo first question', { parent_id: undefined }))
      const chat = t.provider.chat.bind(t.provider)
      t.provider.chat = async (req) => {
        t.provider.chat = chat
        const res = await chat(req)
        await t.emit(event, data)
        return res
      }
      await t.emit('messageCreate', message('m2', 'the code is 4711'))
      await wait()
      await askAgain({ ...t, second: [] })
      assert.equal(t.provider.requests.length, requests, event)
      assert.doesNotMatch(t.lastRequest(), /4711/, event)
    }
  })
})

/** A thread where the answer to m5 is being written until `finish()`. */
async function busyThread() {
  const t = await thread()
  const chat = t.provider.chat.bind(t.provider)
  const { promise, resolve: finish } = Promise.withResolvers<undefined>()
  t.provider.chat = async (req) => {
    t.provider.chat = chat
    await promise
    return chat(req)
  }
  await t.emit('messageCreate', message('m5', 'a long one'))
  return { ...t, finish }
}

describe('a thread deleted while Mnemo answers in it', () => {
  it('keeps nothing, also where Mnemo had no memory of the thread', async () => {
    const t = start()
    const chat = t.provider.chat.bind(t.provider)
    t.provider.chat = async (req) => {
      const res = await chat(req)
      await t.emit('messageDelete', { id: 'root', channel_id: 'c1' })
      return res
    }
    await t.emit('messageCreate', message('m2', 'the code is 4711'))
    await wait()
    assert.equal(t.provider.requests.length, 1)
    assert.equal(t.bot.stats().answers, 0)
  })
})

describe('messages deleted or edited while they wait', () => {
  it('a waiting question is asked in its current words and kept, and not at all when it was deleted', async () => {
    const t = await busyThread()
    await t.emit('messageCreate', message('m6', 'the word is 0815'))
    await t.emit('messageCreate', message('m7', 'the word is 0816'))
    await t.emit('messageUpdate', message('m6', 'the word is secret', { is_edited: true }))
    await t.emit('messageDelete', { id: 'm7', channel_id: 'c1', parent_id: 'root' })
    t.finish(undefined)
    await wait()
    await t.emit('messageCreate', message('m8', 'and now?'))
    const all = JSON.stringify(t.provider.requests)
    assert.doesNotMatch(all, /0815|0816/)
    assert.match(t.lastRequest(), /first question[^]*a long one[^]*the word is secret/, 'the rest of the thread is kept')
    assert.equal(t.provider.requests.length, 3 + 3)
  })

  it('a second edit is forgotten as well, and a deleted question stays deleted', async () => {
    const t = await busyThread()
    for (const [id, word] of [['m6', '0815'], ['m7', '0816']] as const) await t.emit('messageCreate', message(id, `the word is ${word}`))
    await t.emit('messageUpdate', message('m6', 'the word is 4712', { is_edited: true }))
    await t.emit('messageDelete', { id: 'm7', channel_id: 'c1', parent_id: 'root' })
    await t.emit('messageUpdate', message('m7', 'the word is 0817', { is_edited: true }))
    t.finish(undefined)
    await wait()
    assert.equal(t.provider.requests.length, 3 + 2)
    await t.emit('messageUpdate', message('m6', 'never mind', { is_edited: true }))
    await t.emit('messageCreate', message('m8', 'and now?'))
    assert.doesNotMatch(t.lastRequest(), /4712|0817/)
    assert.match(t.lastRequest(), /a long one/)
  })

  it('a waiting Regenerate does not send a question deleted meanwhile', async () => {
    const t = await busyThread()
    await t.send('anna', WRITER, click('regen', t.second))
    await t.emit('messageDelete', { id: 'm2', channel_id: 'c1', parent_id: 'root' })
    t.finish(undefined)
    await wait()
    assert.equal(t.provider.requests.length, 3 + 1)
  })

  it('a question waiting in a thread whose first message is deleted is not asked', async () => {
    const t = await busyThread()
    await t.emit('messageCreate', message('m6', 'the word is 0815'))
    await t.emit('messageDelete', { id: 'root', channel_id: 'c1' })
    t.finish(undefined)
    await wait()
    assert.equal(t.provider.requests.length, 3 + 1)
    assert.doesNotMatch(JSON.stringify(t.provider.requests), /0815/)
  })

  it('Regenerate does not send a deleted question again', async () => {
    const t = await thread()
    await t.emit('messageDelete', { id: 'm2', channel_id: 'c1', parent_id: 'root' })
    await t.send('anna', WRITER, click('regen', t.second))
    assert.equal(t.provider.requests.length, 3)
  })

  it('a deleted question about a file can no longer be accepted, an edited one is asked in its new words', async () => {
    const attachments = [{ id: 'a1', filename: 'a.txt', mime_type: 'text/plain', size_bytes: 5 }]
    const t = start()
    await t.emit('messageCreate', message('root', '@mnemo 4711?', { parent_id: undefined, attachments }))
    await t.emit('messageUpdate', message('root', '@mnemo is it fine?', { parent_id: undefined, attachments, is_edited: true }))
    const yes = click('consent_yes', t.calls)
    await t.send('anna', WRITER, yes)
    assert.equal(t.provider.requests.length, 1)
    assert.match(t.lastRequest(), /is it fine/)
    assert.doesNotMatch(t.lastRequest(), /4711/)

    const u = start()
    await u.emit('messageCreate', message('root', '@mnemo 4711?', { parent_id: undefined, attachments }))
    await u.emit('messageDelete', { id: 'root', channel_id: 'c1' })
    await u.send('anna', WRITER, click('consent_yes', u.calls))
    assert.equal(u.provider.requests.length, 0)
    // A reply in a thread goes with the thread's first message.
    const v = start()
    await v.emit('messageCreate', message('m2', '@mnemo 4711?', { attachments }))
    await v.emit('messageDelete', { id: 'root', channel_id: 'c1' })
    assert.equal(v.bot.stats().consents, 0)
  })
})
