import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { stripMention } from '../src/bot/chat.ts'

describe('the question without the mention', () => {
  it('keeps line breaks and indentation', () => {
    const code = '```python\nif x:\n    y = 1  # note\n    return y\n```'
    assert.equal(stripMention(`@mnemo why?\n${code}`, ['mnemo']), `why?\n${code}`)
    assert.equal(stripMention(`${code}\n@mnemo why?`, ['mnemo']), `${code}\nwhy?`)
  })

  it('takes out every mention, by handle or name', () => {
    assert.equal(stripMention('@mnemo @Mnemo hi', ['mnemo']), 'hi')
    assert.equal(stripMention('hi @bot-1, all fine?', ['bot-1', 'Mnemo']).replace(/ +/g, ' '), 'hi , all fine?')
    assert.equal(stripMention('  @Mnemo \n', ['bot-1', 'Mnemo']), '')
    assert.equal(stripMention('mail a@mnemo.example', ['mnemo']), 'mail a@mnemo.example')
  })
})
