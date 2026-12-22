// Edge cases found by the 2026-12-22 sweep of the individual tools and the
// attachment readers: wrong results, cut-off text, odd responses.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { deflateSync } from 'node:zlib'
import sharp from 'sharp'
import { cutText, decodeText, extractPdfText, MAX_TEXT_CHARS } from '../src/bot/file-text.ts'
import { processImage } from '../src/bot/attachments.ts'
import { calculator } from '../src/tools/calculator.ts'
import { fromLocal } from '../src/tools/datetime.ts'
import { runTool } from '../src/tools/index.ts'
import { evaluate, formatNumber, MathError } from '../src/tools/math.ts'
import { getJson } from '../src/tools/types.ts'
import { convertUnits } from '../src/tools/units.ts'
import { geocode, weather } from '../src/tools/weather.ts'
import { wikipedia } from '../src/tools/wikipedia.ts'
import { ctxWith, fixture, recordedFetch } from './helpers.ts'

const calc = (e: string) => formatNumber(evaluate(e))
const hasLoneSurrogate = (s: string) => /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(s)

describe('math', () => {
  it('rounds decimal text, not binary products: round(1.005, 2) is 1.01', () => {
    assert.equal(calc('round(1.005, 2)'), '1.01')
    assert.equal(calc('round(2.675, 2)'), '2.68')
    assert.equal(calc('round(1234.5678, 2)'), '1234.57')
  })
  it('rounds halves away from zero on both sides', () => {
    assert.equal(calc('round(2.5)'), '3')
    assert.equal(calc('round(-2.5)'), '-3')
    assert.equal(calc('round(-1.005, 2)'), '-1.01')
  })
  it('keeps huge and tiny values intact', () => {
    assert.equal(calc('round(1e300, 2)'), '1e+300')
    assert.equal(calc('round(1e-7, 3)'), '0')
    assert.equal(calc('round(123456789012345678)'), '1.23456789012e+17')
  })
  it('rounds to many digits without turning into NaN or losing the fraction', () => {
    assert.equal(calc('round(12345678, 15)'), '12345678')
    assert.equal(calc('round(1e10, 15)'), '10000000000')
    assert.equal(evaluate('round(4503599627370495.5, 1)'), 4503599627370495.5)
    assert.equal(evaluate('round(0.1234567890123456, 15)'), 0.123456789012346)
  })
  it('never hangs or throws anything but MathError on random member input (fuzz)', () => {
    const alphabet = '0123456789+-*/^()!%., _eEpiPImodsqrtlnabcxX×÷−·\t'
    let seed = 20261222
    const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32
    const started = Date.now()
    for (let n = 0; n < 4000; n++) {
      let src = ''
      const len = 1 + Math.floor(rnd() * 120)
      for (let i = 0; i < len; i++) src += alphabet.charAt(Math.floor(rnd() * alphabet.length))
      try {
        const v = evaluate(src)
        assert.ok(Number.isFinite(v))
        assert.doesNotMatch(formatNumber(v), /NaN|Infinity/)
      } catch (err) {
        assert.ok(err instanceof MathError, `${JSON.stringify(src)} threw ${String(err)}`)
      }
    }
    assert.ok(Date.now() - started < 5000, 'fuzz run took too long')
  })
  it('handles deep nesting and long chains in bounded time', () => {
    for (const src of ['('.repeat(400) + '1' + ')'.repeat(400), '-'.repeat(499) + '1', '1' + '!'.repeat(400), '2' + '^2'.repeat(200)]) {
      const t = Date.now()
      try { evaluate(src) } catch (err) { assert.ok(err instanceof MathError) }
      assert.ok(Date.now() - t < 500)
    }
  })
  it('reports a calculator failure to the model instead of throwing', async () => {
    const r = await runTool([calculator], { id: '1', name: 'calculator', input: { expression: '1/0' } }, ctxWith(recordedFetch([])))
    assert.equal(r.isError, true)
  })
})

describe('units', () => {
  it('accepts absolute zero in every temperature scale', () => {
    assert.equal(formatNumber(convertUnits(-459.67, 'F', 'K')), '0')
    assert.equal(formatNumber(convertUnits(-273.15, 'C', 'K')), '0')
    assert.equal(formatNumber(convertUnits(0, 'K', 'F')), '-459.67')
    assert.throws(() => convertUnits(-459.7, 'F', 'K'), /below absolute zero/)
  })
  it('converts a knot exactly (1852/3600 m/s)', () => {
    assert.equal(formatNumber(convertUnits(1, 'kn', 'm/s')), '0.514444444444')
    assert.equal(formatNumber(convertUnits(10, 'kn', 'km/h')), '18.52')
  })
})

describe('time', () => {
  it('keeps years below 100 as written (Date.UTC would read 0026 as 1926)', () => {
    assert.equal(fromLocal('0026-01-01 10:00', 'UTC').toISOString(), '0026-01-01T10:00:00.000Z')
  })
})

describe('text is never cut inside a character', () => {
  it('cutText, tool results and Wikipedia extracts keep surrogate pairs whole', async () => {
    assert.equal(hasLoneSurrogate(cutText(`${'a'.repeat(MAX_TEXT_CHARS - 1)}😀😀`)), false)
    const big = { name: 'x', input: {} }
    const long = { ...big, run: () => Promise.resolve(`${'a'.repeat(5999)}😀😀`) }
    const r = await runTool([{ ...long, description: '', input: (await import('zod')).z.object({}) }], { id: '1', name: 'x', input: {} }, ctxWith(recordedFetch([])))
    assert.equal(hasLoneSurrogate(r.content), false)
    const f = recordedFetch([
      [/search\/page/, { pages: [{ key: 'A', title: 'A' }] }],
      [/page\/summary/, { title: 'A', extract: `${'a'.repeat(1499)}😀😀` }],
    ])
    const out = await wikipedia.run({ query: 'A', language: 'en' }, ctxWith(f))
    assert.equal(hasLoneSurrogate(out), false)
  })
})

describe('weather and places', () => {
  it('a country hint must name the place: "in" is not Indiana or Argentina', async () => {
    const f = recordedFetch([
      [/geocoding-api/, {
        results: [
          { name: 'Salem', latitude: 1, longitude: 1, country: 'United States', country_code: 'US', admin1: 'Oregon' },
          { name: 'Salem', latitude: 2, longitude: 2, country: 'India', country_code: 'IN', admin1: 'Tamil Nadu' },
          { name: 'Salem', latitude: 3, longitude: 3, country: 'United States', country_code: 'US', admin1: 'Indiana' },
        ],
      }],
    ])
    assert.equal((await geocode(ctxWith(f), 'Salem, IN')).latitude, 2, 'the code IN is India')
    assert.equal((await geocode(ctxWith(f), 'Salem, Indiana')).latitude, 3)
    assert.equal((await geocode(ctxWith(f), 'Salem, Ind')).latitude, 2, 'a word prefix of at least 3 letters still works')
    assert.equal((await geocode(ctxWith(f), 'Salem, xx')).latitude, 1, 'an unknown hint falls back to the most populous')
  })
  it('one malformed geocoder entry does not hide the valid ones', async () => {
    const f = recordedFetch([[/geocoding-api/, { results: [{ name: 'Broken' }, { name: 'Ok', latitude: 5, longitude: 6 }] }]])
    assert.equal((await geocode(ctxWith(f), 'Ok')).latitude, 5)
  })
  it('gives precipitation a unit', async () => {
    const f = recordedFetch([
      [/geocoding-api/, fixture('open-meteo-geocode-marbella.json')],
      [/api\.open-meteo\.com\/v1\/forecast/, fixture('open-meteo-forecast-marbella.json')],
    ])
    const out = JSON.parse(await weather.run({ place: 'Marbella', days: 1, units: 'metric' }, ctxWith(f))) as { current: { precipitation?: string } }
    if (out.current.precipitation !== undefined) assert.match(out.current.precipitation, /^[\d.]+ mm$/)
  })
})

describe('getJson', () => {
  it('says what a 429 means, and refuses non-JSON and oversized answers', async () => {
    const ctx = (res: Response) => ctxWith(() => Promise.resolve(res))
    await assert.rejects(getJson(ctx(new Response('', { status: 429 })), 'https://api.example/x'), /rate limiting.*quota/)
    await assert.rejects(getJson(ctx(new Response('<html>', { status: 200 })), 'https://api.example/x'), /did not send JSON/)
    await assert.rejects(getJson(ctx(new Response(JSON.stringify({ a: 'x'.repeat(2_100_000) }))), 'https://api.example/x'), /too large/)
    assert.deepEqual(await getJson(ctx(new Response('{"a":1}')), 'https://api.example/x'), { a: 1 })
    // The size is checked while reading: a body that never ends is cut off, not read whole.
    let pulled = 0
    const endless = new Response(
      new ReadableStream<Uint8Array>({
        pull(c) {
          pulled += 100_000
          c.enqueue(new Uint8Array(100_000).fill(0x61))
        },
      }),
    )
    await assert.rejects(getJson(ctx(endless), 'https://api.example/x'), /too large/)
    assert.ok(pulled < 5_000_000, `read ${pulled} bytes before giving up`)
    await assert.rejects(getJson(ctx(new Response('{}', { headers: { 'content-length': '9000000' } })), 'https://api.example/x'), /too large/)
  })
})

const pdfWith = (content: string) =>
  Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Filter /FlateDecode >>\nstream\n${deflateSync(Buffer.from(content)).toString('latin1')}\nendstream\nendobj\n`, 'latin1')

describe('PDF text', () => {
  it('does not split a word at small kerning adjustments, but does at wide gaps', () => {
    assert.equal(extractPdfText(pdfWith('BT [(W)83(orld) -300 (peace) 20 (ful)] TJ ET')), 'World peaceful')
  })
  it('joins a string continued with a backslash at the line end', () => {
    assert.equal(extractPdfText(pdfWith('BT (hyphen\\\nated) Tj ET')), 'hyphenated')
  })
})

describe('text attachments', () => {
  it('decodes UTF-8 with a BOM, UTF-16 with a BOM, and refuses binary', () => {
    assert.equal(decodeText(Buffer.from('\uFEFFhello', 'utf8')), 'hello')
    assert.equal(decodeText(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('héllo', 'utf16le')])), 'héllo')
    const be = Buffer.from('héllo', 'utf16le')
    be.swap16()
    assert.equal(decodeText(Buffer.concat([Buffer.from([0xfe, 0xff]), be])), 'héllo')
    assert.equal(decodeText(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 1])), undefined)
    assert.equal(decodeText(Buffer.from('plain')), 'plain')
  })
})

describe('text file decoding, odd inputs', () => {
  it('does not throw on a UTF-16BE file with an odd byte count, and never returns a lone surrogate', () => {
    assert.equal(decodeText(Buffer.from([0xfe, 0xff, 0x00, 0x41, 0x00])), 'A')
    assert.equal(hasLoneSurrogate(decodeText(Buffer.from([0xff, 0xfe, 0x3d, 0xd8])) ?? ''), false)
    assert.equal(hasLoneSurrogate(decodeText(Buffer.from([0xfe, 0xff, 0xd8, 0x3d, 0x00, 0x41])) ?? ''), false)
  })
  it('refuses UTF-32, which has no reader here, instead of sending NULs', () => {
    assert.equal(decodeText(Buffer.from([0xff, 0xfe, 0x00, 0x00, 0x41, 0x00, 0x00, 0x00])), undefined)
    assert.equal(decodeText(Buffer.from([0x00, 0x00, 0xfe, 0xff, 0x00, 0x00, 0x00, 0x41])), undefined)
  })
})

describe('images', () => {
  it('keeps the detail of a wide, rotated photo: the box is the same for both orientations', async () => {
    const pano = await sharp({ create: { width: 9000, height: 1500, channels: 3, background: '#0f0' } })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer()
    const meta = await sharp(Buffer.from((await processImage(pano, 'image/jpeg')).data, 'base64')).metadata()
    assert.equal(meta.height, 2048)
    assert.equal(meta.width, 341)
  })

  it('applies the EXIF orientation, so a phone photo is not sent sideways', async () => {
    const wide = await sharp({ create: { width: 40, height: 20, channels: 3, background: '#f00' } })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer()
    const out = await processImage(wide, 'image/jpeg')
    const meta = await sharp(Buffer.from(out.data, 'base64')).metadata()
    assert.deepEqual([meta.width, meta.height], [20, 40])
  })
})
