// The answer exists, but Mnema Talk does not take it: nothing about it is
// kept, and what was there before stays usable.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { Permissions, RestError } from '@mnema-xyz/bot-sdk'
import { ask, click, message, start, WRITER, type Call } from './talk-bot.ts'

const down = () => {
  throw new RestError({ status: 503, method: 'POST', path: '/x', body: {} })
}
const root = message('root', '@mnemo first question', { parent_id: undefined })
const details = { type: 2, data: { id: 'x', name: 'details' } }
const long = `${'a'.repeat(3000)}\n\n${'b'.repeat(3000)}`
const contents = (calls: Call[]) => calls.map((c) => c.body.content).filter((c) => c !== undefined)
const said = (calls: Call[]) => JSON.stringify(calls)

describe('an answer that could not be posted', () => {
  it('is not kept: /details knows of none, for a mention and for /ask', async () => {
    for (const route of ['message', 'edit'] as const) {
      const t = start([], { [route]: down })
      if (route === 'message') await t.emit('messageCreate', root)
      else await t.send('anna', WRITER, ask(false))
      assert.equal(t.provider.requests.length, 1)
      assert.deepEqual([t.bot.stats().answers, t.bot.stats().threads], [0, 0], route)
      t.calls.length = 0
      await t.send('admin', Permissions.Administrator, details)
      assert.match(said(t.calls), /no recent public answer/)
    }
  })

  it('is not kept when only its first part went out, and /details still shows the answer before', async () => {
    let posts = 0
    const t = start([{ text: 'short' }, { text: long }], { message: () => (++posts === 3 ? down() : undefined) })
    await t.emit('messageCreate', root)
    await t.emit('messageCreate', message('m2', 'a long one'))
    assert.equal(posts, 3)
    assert.equal(t.bot.stats().answers, 1)
    await t.emit('messageCreate', message('m3', 'again'))
    assert.doesNotMatch(t.lastRequest(), /a long one|bbb/)
  })
})

describe('a new answer that could not be posted', () => {
  for (const where of ['a thread', '/ask'] as const) {
    it(`leaves the old one of ${where} with its buttons, and the next click works`, async () => {
      let broken = false
      const failing = () => (broken ? down() : undefined)
      const t = start([], { message: failing, followup: failing })
      if (where === 'a thread') await t.emit('messageCreate', root)
      else await t.send('anna', WRITER, ask(false))
      const regenerate = click('regen', t.calls)
      t.calls.length = 0
      broken = true
      await t.send('anna', WRITER, regenerate)
      assert.equal(t.provider.requests.length, 2)
      assert.equal(t.bot.stats().answers, 1)
      assert.ok(!t.calls.some((c) => c.route === 'edit'), 'the buttons stay')

      broken = false
      t.calls.length = 0
      await t.send('anna', WRITER, regenerate)
      assert.equal(t.provider.requests.length, 3)
      assert.equal(contents(t.calls).length, 1)
      assert.equal(t.calls.at(-1)?.route, 'edit', 'the old buttons go once the new answer is there')
      assert.equal(t.bot.stats().answers, 1)
      t.calls.length = 0
      await t.send('anna', WRITER, regenerate)
      assert.match(said(t.calls), /too old/)
    })
  }

  it('keeps the thread\'s memory as it was', async () => {
    let broken = false
    const t = start([{ text: 'first words' }, { text: 'second words' }, { text: 'x' }], { message: () => (broken ? down() : undefined) })
    await t.emit('messageCreate', root)
    broken = true
    await t.send('anna', WRITER, click('regen', t.calls))
    broken = false
    await t.emit('messageCreate', message('m2', 'and now?'))
    assert.match(t.lastRequest(), /first words/)
    assert.doesNotMatch(t.lastRequest(), /second words/)
  })
})
