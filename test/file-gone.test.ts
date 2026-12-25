// A question about a file ends with the messages it is about: the question,
// the message with the file and the consent prompt.
import assert from 'node:assert/strict'
import { describe, it, mock } from 'node:test'
import { AnswerStore } from '../src/bot/answers.ts'
import { EXPIRED_TEXT, type Consents } from '../src/bot/consent.ts'
import { Forgetter } from '../src/bot/forget.ts'
import { LruMap, type HistoryTurn } from '../src/engine/memory.ts'
import { silentLogger } from '../src/log.ts'
import { click, during, FILE, message, start, WRITER, type Call, type Hooks } from './talk-bot.ts'

type Bot = ReturnType<typeof start>
const gone = (id: string, parent_id?: string) => ({ id, channel_id: 'c1', parent_id })
const own = message('q1', '@mnemo what is it?', { parent_id: undefined, attachments: [FILE] })
/** Anna asks about the file on Bob's message; talk-bot's getMessage has it. */
const about = message('q1', '@mnemo what is it?', { parent_id: undefined, attachments: [], reply_to_id: 'bob1' })
const PROMPT = 'sent1'
const edits = (calls: Call[]) => calls.filter((c) => c.route === 'editMessage').map((c) => c.body as { content?: string; components?: unknown[] })
const posts = (calls: Call[]) => calls.filter((c) => c.route === 'message').map((c) => c.body.content ?? '')

/** The prompt is up; the call list starts empty. */
async function prompted(question: object, hooks: Hooks = {}) {
  const t = start([], hooks)
  await t.emit('messageCreate', { ...question })
  assert.equal(t.bot.stats().consents, 1)
  const yes = click('consent_yes', t.calls)
  t.calls.length = 0
  return { ...t, yes }
}

describe('an open consent prompt', () => {
  for (const [what, question, id] of [['the question', own, 'q1'], ['the message with the file', about, 'bob1']] as const) {
    it(`closes when ${what} is deleted, no longer names the file, and its Yes reads nothing`, async () => {
      let downloads = 0
      const t = await prompted(question, { download: () => { downloads++ } })
      await t.emit('messageDelete', gone(id))
      assert.equal(t.bot.stats().consents, 0)
      assert.equal(edits(t.calls).length, 1)
      assert.match(edits(t.calls)[0]?.content ?? '', /was deleted or changed, so I did not look at the file/)
      assert.deepEqual(edits(t.calls)[0]?.components, [])
      t.calls.length = 0
      await t.send('anna', WRITER, t.yes)
      assert.equal(downloads, 0)
      assert.match(JSON.stringify(t.calls), /too old for that now, or it was deleted/)
    })
  }

  it('ends with the prompt itself', async () => {
    const t = await prompted(own)
    await t.emit('messageDelete', gone(PROMPT, 'q1'))
    assert.equal(t.bot.stats().consents, 0)
    assert.deepEqual(edits(t.calls), [])
  })

  it('stays open for any other message', async () => {
    const t = await prompted(about)
    await t.emit('messageDelete', gone('other'))
    assert.equal(t.bot.stats().consents, 1)
  })

  it('closes when one of them was deleted while the prompt was posted', async () => {
    for (const id of ['q1', 'bob1', PROMPT]) {
      const t: Bot = start([], { message: () => { t.fire('messageDelete', gone(id)) } })
      await t.emit('messageCreate', { ...about })
      assert.equal(t.bot.stats().consents, 0, id)
    }
  })

  it('is not posted when the question was deleted while the file was looked up', async () => {
    const t: Bot = start([], { getMessage: () => { t.fire('messageDelete', gone('q1')) } })
    await t.emit('messageCreate', { ...about })
    assert.deepEqual(t.calls, [])
  })

  it('leaves no timer that says "expired" ten minutes later', async (ctx) => {
    mock.timers.enable({ apis: ['setTimeout'] })
    ctx.after(() => { mock.timers.reset() })
    const t = await prompted(own)
    await t.emit('messageDelete', gone('q1'))
    mock.timers.tick(10 * 60_000)
    await t.emit('messageDelete', gone('other'))
    assert.ok(edits(t.calls).every((e) => e.content !== EXPIRED_TEXT), JSON.stringify(t.calls))
  })
})

describe('messages deleted after Yes, while the file is read', () => {
  it('a deleted question: nothing goes to the provider or the channel', async () => {
    const t: Bot & { yes: object } = await prompted(own, { download: () => { t.fire('messageDelete', gone('q1')) } })
    await t.send('anna', WRITER, t.yes)
    assert.equal(t.provider.requests.length, 0)
    assert.deepEqual(posts(t.calls), [])
  })

  it('a deleted file: it does not go to the provider, and the asker is told', async () => {
    const t: Bot & { yes: object } = await prompted(about, { download: () => { t.fire('messageDelete', gone('bob1')) } })
    await t.send('anna', WRITER, t.yes)
    assert.equal(t.provider.requests.length, 0)
    assert.equal(posts(t.calls).length, 1)
    assert.match(posts(t.calls)[0] ?? '', /could not find that file/)
  })

  it('a file deleted while its answer is written: the answer is not posted', async () => {
    const t = await prompted(about)
    const chat = t.provider.chat.bind(t.provider)
    t.provider.chat = async (req) => {
      const res = await chat(req)
      t.fire('messageDelete', gone('bob1'))
      return res
    }
    await t.send('anna', WRITER, t.yes)
    assert.equal(posts(t.calls).length, 1)
    assert.match(posts(t.calls)[0] ?? '', /changed while I was answering/)
    assert.equal(t.bot.stats().answers, 0)
  })
})

describe('forgetting a file', () => {
  it('neither brings an expired thread back nor lets the rest of one live longer', () => {
    let now = 0
    const threads = new LruMap<HistoryTurn[]>(10, 100, () => now)
    const turns: HistoryTurn[] = [{ role: 'user', text: 'about the file', fileIds: ['bob1', 'a1'] }, { role: 'user', text: 'other words' }]
    const answers = new AnswerStore({ maxRegenerations: 1, sendDisplayName: false }, silentLogger)
    const forgetter = new Forgetter(threads, answers, { messageDeleted: () => undefined } as unknown as Consents)
    threads.set('old', turns)
    now = 60
    threads.set('new', turns)
    now = 120
    forgetter.deleted({ id: 'bob1', channel_id: 'c1' })
    assert.equal(threads.get('old'), undefined)
    now = 161
    assert.equal(threads.get('new'), undefined, 'its hundred are over')
  })
})

describe('an answer about a file somebody else posted', () => {
  const answered = async () => {
    const t = start([{ text: 'It says 4711.' }, { text: 'ok' }])
    await t.emit('messageCreate', { ...about })
    await t.send('anna', WRITER, click('consent_yes', t.calls))
    assert.equal(t.bot.stats().answers, 1)
    return t
  }

  it('is forgotten with the file, and Mnemo stays in the thread', async () => {
    const t = await answered()
    await t.emit('messageDelete', gone('bob1'))
    assert.equal(t.bot.stats().answers, 0)
    await t.emit('messageCreate', message('q2', 'what did it say?', { parent_id: 'q1', mentions: [] }))
    assert.equal(t.provider.requests.length, 2)
    assert.doesNotMatch(t.lastRequest(), /4711/)
  })

  it('is kept when only the words beside the file are edited', async () => {
    const t = await answered()
    await t.emit('messageUpdate', message('bob1', 'look here', { parent_id: undefined, is_edited: true, attachments: [FILE] }))
    assert.equal(t.bot.stats().answers, 1)
    await t.emit('messageCreate', message('q2', 'what did it say?', { parent_id: 'q1', mentions: [] }))
    assert.match(t.lastRequest(), /4711/)
  })
})

describe('a file taken off a message that stays (Talk marks it deleted, and the message is not edited)', () => {
  const removed = (m: object) => ({ ...m, attachments: [{ ...FILE, is_deleted: true }] })
  const bob = message('bob1', 'look', { parent_id: undefined })

  it('closes the prompt about it', async () => {
    const t = await prompted(about)
    await t.emit('messageUpdate', removed(bob))
    assert.equal(t.bot.stats().consents, 0)
    assert.equal(edits(t.calls).length, 1)
  })

  it('while its answer is written: the answer is not posted', async () => {
    for (const [question, on] of [[own, own], [about, bob]]) {
      const t = await prompted(question ?? {})
      during(t, { 1: () => { t.fire('messageUpdate', removed(on ?? {})) } })
      await t.send('anna', WRITER, t.yes)
      assert.equal(posts(t.calls).length, 1)
      assert.match(posts(t.calls)[0] ?? '', /changed while I was answering/)
      assert.equal(t.bot.stats().answers, 0)
    }
  })

  it('after its answer: the answer is forgotten; other files on the message can still be asked about', async () => {
    const t = start()
    await t.emit('messageCreate', { ...about })
    await t.send('anna', WRITER, click('consent_yes', t.calls))
    assert.equal(t.bot.stats().answers, 1)
    await t.emit('messageUpdate', { ...bob, attachments: [{ ...FILE, id: 'a0', is_deleted: true }, FILE] })
    assert.equal(t.bot.stats().answers, 1, 'another file went')
    await t.emit('messageUpdate', removed(bob))
    assert.equal(t.bot.stats().answers, 0)
  })
})

describe('a file whose message goes before anything is read', () => {
  it('while it is looked up: the prompt that names it is not posted', async () => {
    const t: Bot = start([], { getMessage: () => { t.fire('messageDelete', gone('bob1')) } })
    await t.emit('messageCreate', { ...about })
    assert.equal(posts(t.calls).length, 1)
    assert.match(posts(t.calls)[0] ?? '', /could not find that file/)
    assert.equal(t.bot.stats().consents, 0)
  })

  it('while the question waits for its turn: it is not downloaded', async () => {
    let downloads = 0
    const waiting = { ...about, id: 'q2', parent_id: 'q1' }
    const t = start([], { download: () => { downloads++ } })
    await t.emit('messageCreate', { ...waiting })
    const yes = click('consent_yes', t.calls)
    during(t, { 1: () => { t.fire('messageDelete', gone('bob1')) } })
    t.fire('messageCreate', { ...message('q3', '@mnemo hi', { parent_id: 'q1' }) })
    await t.send('anna', WRITER, yes)
    assert.equal(downloads, 0)
    assert.equal(t.provider.requests.length, 1)
  })
})
