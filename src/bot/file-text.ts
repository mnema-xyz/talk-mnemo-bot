// Text from a file for the provider: the length cap, and the text of a PDF's
// content streams. Every step here is linear in the file and bounded in
// memory, whatever the file contains. Callers on the bot's event loop use
// extractPdfTextBounded, which runs it in a worker thread under a deadline.
import { Worker } from 'node:worker_threads'
import { inflateSync } from 'node:zlib'
import { safeSlice } from '../text.ts'

/** Text from a file is cut to this many characters. */
export const MAX_TEXT_CHARS = 40_000
/** What follows text that was cut. */
export const TRUNCATED = '\n\n[... content truncated ...]'

/** One stream inflates to at most this many bytes; a larger one is skipped. */
const MAX_STREAM_BYTES = 4 * 1024 * 1024
/** All streams of one PDF inflate to at most this many bytes together; a
 * skipped stream counts with the bytes it was inflated to. */
const MAX_INFLATED_BYTES = 32 * 1024 * 1024
/** At most this many streams of one PDF are looked at. */
const MAX_STREAMS = 5000
/** Every stream counts at least this many bytes against the total, so a file
 * of many tiny or empty streams stops early. */
const MIN_STREAM_COST = 1024
/** Wall-clock limit for extractPdfTextBounded. */
const EXTRACT_TIMEOUT_MS = 5000
/** Strings kept from one `[...]` array. */
const MAX_ARRAY_ITEMS = 10_000

const isUtf32 = (b: Buffer): boolean => b.length >= 4 && (b.readUInt32BE(0) === 0xfffe0000 || b.readUInt32BE(0) === 0x0000feff)

/** A text file's characters: UTF-8 (a BOM dropped) or UTF-16 with a BOM, which
 * Windows editors write. undefined when the bytes are binary (a NUL in what is
 * not UTF-16), so a renamed binary file is not sent as garbage. */
export function decodeText(buf: Buffer): string | undefined {
  // UTF-32 has no reader here; its BOM starts like UTF-16LE's, so test it first.
  if (isUtf32(buf)) return undefined
  // A lone surrogate is invalid Unicode and some provider APIs refuse it.
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2, 2 + ((buf.length - 2) & ~1)).toString('utf16le').toWellFormed()
  if (buf[0] === 0xfe && buf[1] === 0xff) {
    // swap16 needs an even length: a stray last byte is dropped.
    const swapped = Buffer.from(buf.subarray(2, 2 + ((buf.length - 2) & ~1)))
    swapped.swap16()
    return swapped.toString('utf16le').toWellFormed()
  }
  if (buf.subarray(0, 8192).includes(0)) return undefined
  const text = buf.toString('utf-8')
  return text.startsWith('\uFEFF') ? text.slice(1) : text
}

/** The text, cut to MAX_TEXT_CHARS with the marker when it is longer. */
export function cutText(text: string): string {
  return text.length > MAX_TEXT_CHARS ? `${safeSlice(text, MAX_TEXT_CHARS)}${TRUNCATED}` : text
}

/** The text shown by the Tj and TJ operators of a PDF's content streams,
 * cut like a text file. Not a PDF parser: enough for plain text PDFs. */
export function extractPdfText(buf: Buffer): string {
  const out = new TextSink()
  let budget = MAX_INFLATED_BYTES
  let streams = 0
  for (const raw of pdfStreams(buf.toString('latin1'))) {
    if (out.full || budget <= 0 || ++streams > MAX_STREAMS) break
    const max = Math.min(MAX_STREAM_BYTES, budget)
    const decoded = inflated(raw, max)
    // A skipped stream was inflated up to max before it was given up.
    budget -= Math.max(decoded?.length ?? max, MIN_STREAM_COST)
    if (decoded === undefined) continue
    shownStrings(decoded, out)
  }
  return cutText(out.text())
}

/** The bodies between `stream` and `endstream`, found with indexOf only. */
function* pdfStreams(pdf: string): Generator<string> {
  let pos = 0
  for (;;) {
    const at = pdf.indexOf('stream', pos)
    if (at < 0) return
    let start = at + 'stream'.length
    if (pdf[start] === '\r') start++
    if (pdf[start] !== '\n') {
      pos = at + 1
      continue
    }
    start++
    const end = pdf.indexOf('\nendstream', start)
    // No end after this opener means none after any later one either.
    if (end < 0) return
    const body = pdf.slice(start, end)
    yield body.endsWith('\r') ? body.slice(0, -1) : body
    pos = end + '\nendstream'.length
  }
}

/** The stream inflated, the raw bytes when it is not deflated, undefined
 * when it inflates to more than max bytes. */
function inflated(raw: string, max: number): string | undefined {
  const bytes = Buffer.from(raw, 'latin1')
  // Anything without a zlib header is raw: inflating it only throws.
  if (!hasZlibHeader(bytes)) return bytes.length <= max ? raw : undefined
  try {
    return inflateSync(bytes, { maxOutputLength: max }).toString('latin1')
  } catch (err) {
    if (err instanceof RangeError) return undefined
    return bytes.length <= max ? raw : undefined
  }
}

/** The first two bytes of a zlib stream: deflate, a valid check value. */
function hasZlibHeader(b: Buffer): boolean {
  return b.length >= 2 && (b[0] ?? 0) === 0x78 && (((b[0] ?? 0) << 8) | (b[1] ?? 0)) % 31 === 0
}

/** extractPdfText in a worker thread, so a hostile file cannot hold the event
 * loop; the worker is terminated after the deadline and the text is then
 * empty. */
export function extractPdfTextBounded(buf: Buffer, timeoutMs = EXTRACT_TIMEOUT_MS): Promise<string> {
  return new Promise((resolve) => {
    const worker = new Worker(new URL('./pdf-worker.ts', import.meta.url), {
      workerData: buf,
      resourceLimits: { maxOldGenerationSizeMb: 256 },
    })
    let done = false
    const finish = (text: string): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      void worker.terminate()
      resolve(text)
    }
    const timer = setTimeout(() => { finish('') }, timeoutMs)
    worker.once('message', (text: unknown) => { finish(typeof text === 'string' ? text : '') })
    worker.once('error', () => { finish('') })
    worker.once('exit', () => { finish('') })
  })
}

/** Collects text pieces up to just past MAX_TEXT_CHARS. */
class TextSink {
  private readonly parts: string[] = []
  private length = 0

  get full(): boolean {
    return this.length > MAX_TEXT_CHARS
  }

  add(piece: string): void {
    const clean = piece.replace(/\s+/g, ' ').trim()
    if (!clean || this.full) return
    this.parts.push(clean)
    this.length += clean.length + 1
  }

  text(): string {
    return this.parts.join(' ')
  }
}

/** Where the scan of a content stream is: the strings of an open `[`, and
 * the string just before, which a `Tj` shows. */
interface Scan {
  i: number
  array: string[] | undefined
  arrayChars: number
  last: string | undefined
}

/** Adds the strings shown by `(...) Tj` and `[...] TJ` in a content stream. */
function shownStrings(s: string, out: TextSink): void {
  const scan: Scan = { i: 0, array: undefined, arrayChars: 0, last: undefined }
  while (scan.i < s.length && !out.full) {
    if (!step(s, scan, out)) return
  }
}

/** One token of the scan; false when the rest cannot hold text. */
function step(s: string, scan: Scan, out: TextSink): boolean {
  const ch = s[scan.i] ?? ''
  if (ch === '(') {
    const str = literal(s, scan.i + 1)
    if (!str) return false
    if (!scan.array) scan.last = str.text
    else keep(scan, str.text)
    scan.i = str.end
  } else if (ch === '[') {
    scan.array = []
    scan.arrayChars = 0
    scan.i++
  } else if (ch === ']') {
    const items = scan.array ?? []
    scan.array = undefined
    scan.i = skipSpace(s, scan.i + 1)
    // The pieces of one TJ array are one run of text: small kerning numbers
    // sit inside words ("W" 83 "orld"), so only a wide gap becomes a space.
    if (s.startsWith('TJ', scan.i)) out.add(items.join(''))
  } else if (ch === 'T' && s[scan.i + 1] === 'j' && scan.last !== undefined) {
    out.add(scan.last)
    scan.last = undefined
    scan.i += 2
  } else if (scan.array && /[-+.\d]/.test(ch)) {
    adjustment(s, scan)
  } else {
    if (!/\s/.test(ch)) scan.last = undefined
    scan.i++
  }
  return true
}

/** A number inside a TJ array: a gap of 200 thousandths of an em or more
 * (written negative) is a word space, a smaller one is kerning inside a word. */
function adjustment(s: string, scan: Scan): void {
  const num = /^[-+]?(?:\d+\.?\d*|\.\d+)/.exec(s.slice(scan.i, scan.i + 32))
  if (num && Number(num[0]) <= -200) keep(scan, ' ')
  scan.i += num ? num[0].length : 1
}

/** Keeps a string of an open array, up to MAX_ARRAY_ITEMS strings and
 * MAX_TEXT_CHARS characters. */
function keep(scan: Scan, text: string): void {
  if (!scan.array || scan.array.length >= MAX_ARRAY_ITEMS || scan.arrayChars > MAX_TEXT_CHARS) return
  scan.array.push(text)
  scan.arrayChars += text.length
}

function skipSpace(s: string, i: number): number {
  while (i < s.length && /\s/.test(s[i] ?? '')) i++
  return i
}

const ESCAPES: Record<string, string> = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' }

/** A PDF literal string starting after its `(`: balanced parentheses and
 * backslash escapes; undefined when it is not closed. The text is built from
 * slices between escapes and keeps at most MAX_TEXT_CHARS of it. */
function literal(s: string, from: number): { text: string; end: number } | undefined {
  const text = new Pieces()
  let depth = 1
  let run = from
  for (let i = from; i < s.length; i++) {
    const ch = s[i]
    if (ch === '\\') {
      text.add(s.slice(run, i))
      i = escaped(s, i + 1, text)
      run = i + 1
    } else if (ch === '(') depth++
    else if (ch === ')' && --depth === 0) {
      text.add(s.slice(run, i))
      return { text: text.join(), end: i + 1 }
    }
  }
  return undefined
}

/** Adds the escape starting at i (after the backslash); returns its last index. */
function escaped(s: string, i: number, text: Pieces): number {
  const octal = /^[0-7]{1,3}/.exec(s.slice(i, i + 3))?.[0]
  if (octal) {
    text.add(String.fromCharCode(parseInt(octal, 8)))
    return i + octal.length - 1
  }
  const next = s[i] ?? ''
  // A backslash before a line break continues the string on the next line:
  // the break itself is not part of the text.
  if (next === '\n') return i
  if (next === '\r') return s[i + 1] === '\n' ? i + 1 : i
  text.add(ESCAPES[next] ?? next)
  return i
}

/** Text in pieces, up to MAX_TEXT_CHARS; later pieces are dropped. */
class Pieces {
  private readonly parts: string[] = []
  private length = 0

  add(piece: string): void {
    if (!piece || this.length >= MAX_TEXT_CHARS) return
    const kept = piece.slice(0, MAX_TEXT_CHARS - this.length)
    this.parts.push(kept)
    this.length += kept.length
  }

  join(): string {
    return this.parts.join('')
  }
}
