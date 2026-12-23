// Which images are decoded at all, and how much work one may cause. Runs in
// the Docker image too, where sharp comes with other native libraries.
import assert from 'node:assert/strict'
import { describe, it, type TestContext } from 'node:test'
import { gzipSync } from 'node:zlib'
import sharp from 'sharp'
import { OTHER_IMAGE_FORMAT } from '../src/bot/attachment-reader.ts'
import { classifyAttachment, processImage } from '../src/bot/attachments.ts'
import { makeStream, setupBot, textOf } from './attachment-bot.ts'

const picture = (width = 40, height = 30) => sharp({ create: { width, height, channels: 3, background: { r: 10, g: 200, b: 30 } } })
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><rect width="9" height="9"/></svg>')
const NOT_READ = /unsupported image format/

const attachment = (filename: string, mime_type: string) => ({ id: 'a1', filename, mime_type, original_filename: '', size_bytes: 10, is_deleted: false, url: '' })
const mention = (filename: string, mime_type: string) => ({
  id: 'm1', channel_id: 'c1', user_id: 'u1', username: 'Alice', mentions: ['bot_id'], content: '<@bot_id> what is this?', attachments: [attachment(filename, mime_type)],
})

/** A small progressive JPEG stored in `perCoefficient` * 189 + 3 passes. */
function jpegInPasses(perCoefficient: number): Buffer {
  const seg = (marker: number, body: number[]) => Buffer.from([0xff, marker, 0, body.length + 2, ...body])
  const table = (id: number, symbol: number) => seg(0xc4, [id, 1, ...Array<number>(15).fill(0), symbol])
  const parts = [
    Buffer.from([0xff, 0xd8]),
    seg(0xdb, [0, ...Array<number>(64).fill(1)]),
    seg(0xc2, [8, 0, 8, 0, 8, 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0]),
    table(0x00, 0),
    table(0x10, 0),
  ]
  const pass = (component: number, k: number, bits: number) => parts.push(seg(0xda, [1, component, 0, k, k, bits]), Buffer.from([0x7f]))
  for (const c of [1, 2, 3]) pass(c, 0, 0)
  for (const c of [1, 2, 3]) {
    for (let k = 1; k < 64; k++) {
      for (let low = perCoefficient - 1; low >= 0; low--) pass(c, k, low === perCoefficient - 1 ? low : ((low + 1) << 4) | low)
    }
  }
  return Buffer.concat([...parts, Buffer.from([0xff, 0xd9])])
}

describe('image formats', () => {
  it('PNG, JPEG, WebP and GIF are read', async () => {
    const files = { png: await picture().png().toBuffer(), jpeg: await picture().jpeg().toBuffer(), webp: await picture().webp().toBuffer(), gif: await picture().gif().toBuffer() }
    for (const [name, file] of Object.entries(files)) {
      const out = await processImage(file, `image/${name}`)
      const meta = await sharp(Buffer.from(out.data, 'base64')).metadata()
      assert.deepEqual([meta.width, meta.height], [40, 30], name)
    }
  })

  it('every other format is refused from its first bytes, whatever its type says', async () => {
    const files = { svg: SVG, svgz: gzipSync(SVG), tiff: await picture().tiff().toBuffer(), avif: await picture().avif({ effort: 0 }).toBuffer() }
    for (const [name, file] of Object.entries(files)) {
      await assert.rejects(sharp(file).metadata(), NOT_READ, name)
      await assert.rejects(processImage(file, 'image/png'), NOT_READ, name)
    }
  })

  it('knows the other formats by their type, or by their name without one', () => {
    const kind = (name: string, mime: string) => {
      const c = classifyAttachment(attachment(name, mime))
      return `${c.type} ${c.fileType}`
    }
    assert.equal(kind('logo.svg', 'image/svg+xml'), 'unsupported image')
    assert.equal(kind('logo.png', 'image/svg+xml'), 'unsupported image')
    assert.equal(kind('photo.heic', ''), 'unsupported image')
    assert.equal(kind('photo.avif', 'application/octet-stream'), 'unsupported image')
    assert.equal(kind('photo.png', ''), 'image image')
    assert.equal(kind('photo', 'image/jpeg'), 'image image')
    assert.equal(kind('photo', 'image/WebP; q=1'), 'image image')
  })

  it('the member is told the formats in English and German, before the consent question and the download', async () => {
    const t = setupBot()
    await t.emitMessage(mention('logo.svg', 'image/svg+xml'))
    assert.equal(t.downloadCalls.length, 0)
    assert.deepEqual(t.posted.map(textOf), [OTHER_IMAGE_FORMAT])
    assert.match(OTHER_IMAGE_FORMAT, /only read images in PNG, JPEG, WebP or GIF format[^]*nur Bilder im Format PNG, JPEG, WebP oder GIF/)
  })

  it('the member is told the same when only the content shows the format', async () => {
    const t = setupBot({ attachments: { enabled: true, maxBytes: 1024, askConsent: false } }, {
      download: () => Promise.resolve({ contentType: 'image/png', size: SVG.length, filename: 'logo.png', stream: makeStream([SVG]) }),
    })
    await t.emitMessage(mention('logo.png', 'image/png'))
    assert.equal(t.downloadCalls.length, 1)
    assert.equal(t.provider.requests.length, 0)
    assert.deepEqual(t.posted.map(textOf), [OTHER_IMAGE_FORMAT])
  })
})

describe('image work', () => {
  it('a JPEG in far more passes than any camera or program writes is not decoded', async () => {
    assert.equal((await processImage(jpegInPasses(1), 'image/jpeg')).mediaType, 'image/jpeg')
    await assert.rejects(processImage(jpegInPasses(2), 'image/jpeg'), /too many passes/)
  })

  it('images are decoded one at a time', async () => {
    const file = await picture(3000, 3000).png().toBuffer()
    let most = 0
    const watch = setInterval(() => {
      most = Math.max(most, sharp.counters().process)
    }, 1)
    await Promise.all(Array.from({ length: 4 }, () => processImage(file, 'image/png')))
    clearInterval(watch)
    assert.equal(most, 1)
  })

  it('a question stops waiting after 30 s, and an image that is still waiting is not decoded', async (t: TestContext) => {
    const large = await picture(6000, 6000).png().toBuffer()
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const both = [processImage(large, 'image/png'), processImage(large, 'image/png')]
    const settled = Promise.allSettled(both)
    t.mock.timers.tick(30_000)
    for (const r of await settled) assert.match(String((r as PromiseRejectedResult).reason), /not ready in time/)
    // The queue goes on for the next image.
    t.mock.timers.reset()
    assert.equal((await processImage(await picture().png().toBuffer(), 'image/png')).mediaType, 'image/png')
  })
})
