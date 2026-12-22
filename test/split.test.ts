import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { MESSAGE_LIMIT, splitMessage } from '../src/engine/split.ts'

describe('splitMessage', () => {
  it('keeps a short answer whole', () => {
    assert.deepEqual(splitMessage('  hello  '), ['hello'])
  })

  it('cuts at paragraph boundaries and respects the limit', () => {
    const para = 'word '.repeat(150).trim() // 749 characters
    const text = Array.from({ length: 8 }, () => para).join('\n\n')
    const parts = splitMessage(text)
    assert.equal(parts.length, 2)
    for (const p of parts) assert.ok(p.length <= MESSAGE_LIMIT, `part of ${p.length}`)
    assert.ok(parts[0]?.endsWith('word'))
    assert.equal(parts.join('\n\n'), text)
  })

  it('closes and reopens a code fence cut in the middle', () => {
    const code = Array.from({ length: 300 }, (_, i) => `console.log(${i})`).join('\n')
    const text = `Here:\n\n\`\`\`ts\n${code}\n\`\`\`\n\nDone.`
    const parts = splitMessage(text)
    assert.ok(parts.length >= 2)
    for (const p of parts) {
      assert.ok(p.length <= MESSAGE_LIMIT)
      const fences = p.split('\n').filter((l) => l.startsWith('```')).length
      assert.equal(fences % 2, 0, 'every part has balanced fences')
    }
    assert.ok(parts[1]?.startsWith('```ts\n'))
  })

  it('cuts a word longer than the limit hard', () => {
    const parts = splitMessage('x'.repeat(9000))
    assert.equal(parts.length, 3)
    assert.ok(parts.every((p) => p.length <= MESSAGE_LIMIT))
    assert.equal(parts.join(''), 'x'.repeat(9000))
  })

  it('stops after the maximum number of parts and says so', () => {
    const parts = splitMessage('lorem ipsum. '.repeat(3000), MESSAGE_LIMIT, 2)
    assert.equal(parts.length, 2)
    assert.ok(parts[1]?.endsWith('(answer shortened)'))
    assert.ok(parts.every((p) => p.length <= MESSAGE_LIMIT))
  })
})

describe('splitMessage hard cuts', () => {
  it('never cuts an emoji in half', () => {
    const lone = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/
    for (let pad = 0; pad < 4; pad++) {
      const parts = splitMessage('a'.repeat(3995 + pad) + '😀'.repeat(400))
      for (const p of parts) assert.equal(lone.test(p), false, `lone surrogate in a part of ${p.length}`)
    }
    for (const p of splitMessage('😀'.repeat(3000))) assert.equal(lone.test(p), false)
    for (const p of splitMessage('```' + '😀'.repeat(3000))) assert.equal(lone.test(p), false)
  })
})

describe('splitMessage termination', () => {
  const check = (text: string): string[] => {
    const parts = splitMessage(text)
    assert.ok((parts.length >= 1 || text.trim() === '') && parts.length <= 4, `parts ${parts.length}`)
    for (const p of parts) assert.ok(p.length <= MESSAGE_LIMIT, `part of ${p.length}`)
    return parts
  }

  it('returns for a fence followed by one long token (no newline)', () => {
    check('```' + 'y'.repeat(5000))
    check('```' + 'y'.repeat(20000))
    check('```' + 'y'.repeat(3990) + '\n' + 'z'.repeat(9000))
  })

  it('terminates and stays within limits on random fence/token mixes', () => {
    let seed = 7
    const rnd = (): number => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff
    const atoms = ['word ', 'a.', '\n', '\n\n', '```js\n', '```\n', '```', 'x'.repeat(50), 'y'.repeat(5000), '😀', ' ', '`code` ', '```py\nprint(1)\n```\n']
    for (let i = 0; i < 3000; i++) {
      let text = ''
      for (let k = 0, n = Math.floor(rnd() * 60); k < n; k++) text += atoms[Math.floor(rnd() * atoms.length)] ?? ''
      check(text)
    }
  })
})
