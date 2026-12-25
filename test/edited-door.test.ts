// The second try after an edit comes in through the same door as a new
// message: whatever would stop or change a new message does so here too.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { Engine } from '../src/engine/engine.ts'
import { click, FILE, hang, message, start, wait, WRITER, type Call } from './talk-bot.ts'

type Bot = ReturnType<typeof start>
const root = message('q1', '@mnemo the code is 4711', { parent_id: undefined })
const withFile = { ...root, attachments: [FILE] }
const about = { ...root, attachments: [], reply_to_id: 'bob1' }
const REMOVED = { ...FILE, is_deleted: true }
const NOT_FOR_MNEMO = { content: 'bob, the door pin is 9999', mentions: ['bob'], is_edited: true }
const texts = (calls: Call[]) => calls.flatMap((c) => (c.route === 'message' ? [c.body.content ?? ''] : []))
const update = (t: Bot, m: object, over: object) => { t.fire('messageUpdate', { ...m, ...over }) }
const sent = (t: Bot) => JSON.stringify(t.provider.requests)
const CHANGED = /changed while I was answering/
const PROMPT = /You asked about/

/** Says Yes to the newest prompt. */
const yes = (t: Bot) => t.send('anna', WRITER, click('consent_yes', t.calls.slice(-1)))

describe('an edit that takes the mention out ends the question', () => {
  it('while it is answered: the new words go nowhere, nothing is posted, and its thread is not followed', async () => {
    const t = start()
    const stopped = hang(t, { 1: () => { update(t, root, NOT_FOR_MNEMO) } })
    await t.emit('messageCreate', { ...root })
    assert.deepEqual(stopped, [1])
    assert.equal(t.provider.requests.length, 1)
    assert.deepEqual(texts(t.calls), [])
    await t.emit('messageCreate', message('q2', 'and now?', { parent_id: 'q1', mentions: [] }))
    assert.equal(t.provider.requests.length, 1)
  })

  it('on the second try, also when only the mention went', async () => {
    const t = start()
    const stopped = hang(t, {
      1: () => { update(t, root, { content: '@mnemo second', is_edited: true }) },
      2: () => { update(t, root, { content: 'second', mentions: [], is_edited: true }) },
    })
    await t.emit('messageCreate', { ...root })
    assert.deepEqual(stopped, [1, 2])
    assert.deepEqual(texts(t.calls), [])
    assert.equal(t.bot.stats().threads, 0)
  })

  it('while it waits for its turn', async () => {
    const t = start()
    const first = message('m1', '@mnemo first', { parent_id: 'other' })
    const waiting = message('m2', '@mnemo the code is 4711', { parent_id: 'other' })
    hang(t, { 1: () => { update(t, waiting, NOT_FOR_MNEMO); return 'finish' } })
    t.fire('messageCreate', first)
    await t.emit('messageCreate', { ...waiting })
    assert.equal(t.provider.requests.length, 1)
    assert.equal(texts(t.calls).length, 1)
  })

  it('while the eyes are put on it, and so does deleting it', async () => {
    for (const end of [(t: Bot) => { update(t, root, NOT_FOR_MNEMO) }, (t: Bot) => { t.fire('messageDelete', { id: 'q1', channel_id: 'c1' }) }]) {
      const t: Bot = start([], { addReaction: () => { end(t) } })
      await t.emit('messageCreate', { ...root })
      assert.equal(t.provider.requests.length, 0)
      assert.deepEqual(texts(t.calls), [])
    }
  })

  it('while its file waits for a Yes: the prompt closes, and Yes sends nothing', async () => {
    const t = start()
    await t.emit('messageCreate', { ...withFile })
    const prompt = [...t.calls]
    update(t, withFile, NOT_FOR_MNEMO)
    assert.equal(t.bot.stats().consents, 0)
    await wait()
    assert.match(t.calls.at(-1)?.body.content ?? '', /did not look at the file/)
    await t.send('anna', WRITER, click('consent_yes', prompt))
    assert.equal(t.provider.requests.length, 0)
  })

  it('while its file is looked up, the prompt posted or the file read', async () => {
    for (const route of ['getMessage', 'message', 'download'] as const) {
      const t: Bot = start([], { [route]: () => { update(t, about, NOT_FOR_MNEMO) } })
      await t.emit('messageCreate', { ...about })
      if (route === 'download') await yes(t)
      assert.equal(t.bot.stats().consents, 0, route)
      assert.equal(t.provider.requests.length, 0, route)
      assert.ok(texts(t.calls).every((c) => PROMPT.test(c)), route)
    }
  })
})

describe('the files of an edited question', () => {
  it('one that is still there needs a new Yes, and goes with the new words', async () => {
    const t = start()
    hang(t, { 1: () => { update(t, withFile, { content: '@mnemo is it long?', is_edited: true }) } })
    await t.emit('messageCreate', { ...withFile })
    await yes(t)
    assert.equal(t.provider.requests.length, 1, 'not sent again without a Yes')
    assert.equal(texts(t.calls).length, 2)
    assert.match(texts(t.calls)[1] ?? '', PROMPT)
    await t.send('anna', WRITER, click('consent_yes', t.calls.filter((c) => c.route === 'message').slice(-1)))
    assert.equal(t.provider.requests.length, 2)
    assert.match(t.lastRequest(), /hello[^]*is it long/)
    assert.doesNotMatch(t.lastRequest(), /4711/)
  })

  it('the new Yes is the second try: another edit then gets the sentence', async () => {
    const t = start()
    hang(t, {
      1: () => { update(t, withFile, { content: '@mnemo second', is_edited: true }) },
      2: () => { update(t, withFile, { content: '@mnemo third', is_edited: true }) },
    })
    await t.emit('messageCreate', { ...withFile })
    for (let n = 0; n < 2; n++) await t.send('anna', WRITER, click('consent_yes', t.calls.filter((c) => c.route === 'message').slice(-1)))
    assert.equal(t.provider.requests.length, 2)
    assert.equal(texts(t.calls).length, 3)
    assert.match(texts(t.calls)[2] ?? '', CHANGED)
  })

  it('one removed by an administrator is not sent, counted or asked about again', async () => {
    const t = start()
    hang(t, { 1: () => {
      update(t, withFile, { attachments: [REMOVED] })
      update(t, withFile, { attachments: [REMOVED], content: '@mnemo say hi', is_edited: true })
    } })
    await t.emit('messageCreate', { ...withFile })
    await yes(t)
    assert.equal(t.provider.requests.length, 2)
    assert.match(t.lastRequest(), /say hi/)
    assert.doesNotMatch(t.lastRequest(), /hello/)
    assert.equal(texts(t.calls).length, 2)
    assert.match(texts(t.calls)[1] ?? '', /You asked: say hi/)
  })

  it('one on another message is looked up again: deleted, it is not sent', async () => {
    let gone = false
    const t: Bot = start([], { getMessage: () => { if (gone) throw new Error('404') } })
    hang(t, { 1: () => {
      gone = true
      t.fire('messageDelete', { id: 'bob1', channel_id: 'c1' })
      update(t, about, { content: '@mnemo say hi', is_edited: true })
    } })
    await t.emit('messageCreate', { ...about })
    await yes(t)
    assert.equal(t.provider.requests.length, 2)
    assert.doesNotMatch(t.lastRequest(), /hello/)
    assert.equal(sent(t).match(/hello/g)?.length, 1)
  })

  it('without consent (MNEMO_ATTACHMENTS_ASK_CONSENT=false) it is read again, not kept', async () => {
    let downloads = 0
    const t = start([], { download: () => { downloads++ } }, { attachments: { enabled: true, maxBytes: 1000, askConsent: false } })
    hang(t, { 1: () => { update(t, withFile, { content: '@mnemo is it long?', is_edited: true }) } })
    await t.emit('messageCreate', { ...withFile })
    assert.deepEqual([downloads, t.provider.requests.length], [2, 2])
    assert.match(t.lastRequest(), /hello[^]*is it long/)
  })
})

describe('the other things a new message passes', () => {
  it('a mention of somebody else first does not matter', async () => {
    const t = start()
    hang(t, { 1: () => { update(t, root, { content: '@bob @mnemo hi', mentions: ['bob', 'bot'], is_edited: true }) } })
    await t.emit('messageCreate', { ...root })
    assert.equal(t.provider.requests.length, 2)
    assert.equal(texts(t.calls).length, 1)
  })

  it('an edit that leaves no words asks nothing', async () => {
    const t = start()
    hang(t, { 1: () => { update(t, root, { content: '', mentions: [], is_edited: true }) } })
    await t.emit('messageCreate', { ...root })
    assert.equal(t.provider.requests.length, 1)
    assert.deepEqual(texts(t.calls), [])
  })

  it('it queues behind the questions that came meanwhile, and builds on them', async () => {
    const t = start()
    await t.emit('messageCreate', { ...root })
    const edited = message('m2', 'the weather?')
    hang(t, { 2: () => { update(t, edited, { parent_id: 'q1', content: 'the time?', is_edited: true }) } })
    t.fire('messageCreate', { ...edited, parent_id: 'q1', mentions: [] })
    await t.emit('messageCreate', message('m3', 'and the date?', { parent_id: 'q1', mentions: [] }))
    assert.equal(t.provider.requests.length, 4)
    assert.match(t.lastRequest(), /and the date[^]*the time/)
    assert.doesNotMatch(t.lastRequest(), /the weather/)
  })

  it('while Mnemo shuts down there is no second try, and the asker is told', async () => {
    const t = start()
    hang(t, { 1: () => { update(t, root, { content: '@mnemo hi', is_edited: true }) } })
    t.fire('messageCreate', { ...root })
    assert.equal(await t.bot.drain(1000), 0)
    assert.equal(t.provider.requests.length, 1)
    assert.equal(texts(t.calls).length, 1)
    assert.match(texts(t.calls)[0] ?? '', CHANGED)
  })
})

describe('a document deleted before it is counted', () => {
  it('does not go to the provider for its tokens either', async () => {
    const t = start([], {}, {}, { tokens: 10_000_000 })
    let counted = 0
    Object.assign(t.provider, { countTokens: () => { counted++; return Promise.resolve(100) } })
    const { engine } = t.bot as unknown as { engine: Engine }
    const question = { question: 'q', history: [], userId: 'u', channelId: 'c', attachments: [{ type: 'document' as const, mediaType: 'application/pdf', data: 'x' }] }
    await engine.ask({ ...question, still: () => false })
    assert.deepEqual([counted, t.provider.requests.length], [0, 0])
    await engine.ask(question)
    assert.deepEqual([counted, t.provider.requests.length], [1, 1])
  })
})
