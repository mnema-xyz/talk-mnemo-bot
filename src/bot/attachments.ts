// Attachment handling for Mnemo: classification, consent prompt, download,
// image downscaling with sharp, PDF text extraction and stream capping.
import {
  actionRow,
  button,
  ButtonStyle,
  MaxBytesExceededError,
  type Attachment,
} from '@mnema-xyz/bot-sdk'
import sharp from 'sharp'
import { Serial } from './chat.ts'
import { customId } from './delivery.ts'

export { cutText, decodeText, extractPdfText, extractPdfTextBounded, MAX_TEXT_CHARS, TRUNCATED } from './file-text.ts'

// Only the four promised formats are ever decoded. This holds for the whole
// process and for the bytes themselves, whatever a file's name or type says.
sharp.block({ operation: ['VipsForeignLoad'] })
sharp.unblock({ operation: ['VipsForeignLoadPng', 'VipsForeignLoadJpeg', 'VipsForeignLoadWebp', 'VipsForeignLoadNsgif'] })

export type AttachmentType = 'image' | 'pdf' | 'text' | 'unsupported'

export interface AttachmentClassification {
  type: AttachmentType
  fileType: string
  mimeType: string
}

const TEXT_EXTS = new Set([
  'txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'jsonl', 'log', 'xml', 'yaml', 'yml',
  'html', 'htm', 'css', 'js', 'ts', 'jsx', 'tsx', 'py', 'go', 'rs', 'c', 'cpp', 'h',
  'hpp', 'java', 'sh', 'bash', 'zsh', 'sql', 'env', 'toml', 'ini', 'conf', 'diff', 'patch',
])

const ARCHIVE_EXTS = new Set(['zip', 'tar', 'gz', 'tgz', '7z', 'rar', 'bz2', 'xz'])
const AUDIO_EXTS = new Set(['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac', 'wma'])
const VIDEO_EXTS = new Set(['mp4', 'webm', 'mov', 'avi', 'mkv', 'm4v', 'wmv'])
const OFFICE_EXTS = new Set(['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp'])
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif'])
const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif'])
const OTHER_IMAGE_EXTS = new Set(['svg', 'svgz', 'heic', 'heif', 'avif', 'tif', 'tiff', 'bmp', 'ico', 'jxl'])

type FileTest = (ext: string, mime: string) => boolean

const hasAny = (mime: string, parts: string[]) => parts.some((p) => mime.includes(p))
/** One of the four image formats; an image type says more than the name. */
const isImage: FileTest = (ext, mime) => (mime.startsWith('image/') ? IMAGE_MIMES.has(mime) : IMAGE_EXTS.has(ext))
const isPdf: FileTest = (ext, mime) => ext === 'pdf' || mime === 'application/pdf'
const isText: FileTest = (ext, mime) =>
  TEXT_EXTS.has(ext) || mime.startsWith('text/') || mime === 'application/json' || mime === 'application/xml'

/** What an unsupported file is called in the refusal, first match wins. */
const UNSUPPORTED_KINDS: [string, FileTest][] = [
  ['image', (ext, mime) => OTHER_IMAGE_EXTS.has(ext) || mime.startsWith('image/')],
  ['zip', (ext, mime) => ARCHIVE_EXTS.has(ext) || hasAny(mime, ['zip', 'tar', 'compressed'])],
  ['audio', (ext, mime) => AUDIO_EXTS.has(ext) || mime.startsWith('audio/')],
  ['video', (ext, mime) => VIDEO_EXTS.has(ext) || mime.startsWith('video/')],
  ['office', (ext, mime) => OFFICE_EXTS.has(ext) || hasAny(mime, ['word', 'sheet', 'presentation', 'officedocument'])],
]

/** The lower-case MIME type and file extension of an attachment. */
function fileParts(att: Attachment): { mime: string; ext: string } {
  const mime = (att.content_type || att.mime_type || '').toLowerCase().split(';')[0]?.trim() ?? ''
  const name = (att.filename || att.original_filename || '').toLowerCase()
  const ext = name.includes('.') ? name.split('.').pop() ?? '' : ''
  return { mime, ext }
}

export function classifyAttachment(att: Attachment): AttachmentClassification {
  const { mime, ext } = fileParts(att)
  if (isImage(ext, mime)) return { type: 'image', fileType: 'image', mimeType: mime || `image/${ext || 'jpeg'}` }
  if (isPdf(ext, mime)) return { type: 'pdf', fileType: 'pdf', mimeType: 'application/pdf' }
  if (isText(ext, mime)) return { type: 'text', fileType: ext || 'text', mimeType: mime || 'text/plain' }
  const fileType = UNSUPPORTED_KINDS.find(([, test]) => test(ext, mime))?.[0] ?? (ext || 'binary')
  return { type: 'unsupported', fileType, mimeType: mime || 'application/octet-stream' }
}

export function consentPromptText(
  classification: AttachmentClassification,
  providerName: string,
  isLocal: boolean,
): string {
  const subject = classification.type === 'image' ? 'The image' : 'The file'
  if (isLocal) {
    return `${subject} stays on this server and will be processed by the local model. Should I check it anyway?`
  }
  return `${subject} will be shared with ${providerName}. Should I check it anyway?`
}

export function consentButtons(consentId: string) {
  return [
    actionRow(
      button({ customId: customId('consent_yes', consentId), label: 'Yes, check it', style: ButtonStyle.Primary }),
      button({ customId: customId('consent_no', consentId), label: 'No', style: ButtonStyle.Secondary }),
    ),
  ]
}

export async function readStreamWithCap(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
): Promise<Buffer> {
  const chunks: Uint8Array[] = []
  let total = 0
  const reader = stream.getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined)
        throw new MaxBytesExceededError(maxBytes, total)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks)
}

/** Images with more pixels than this are not read (about 40 megapixels). */
const MAX_INPUT_PIXELS = 40_000_000
/** A JPEG may be stored in passes, and each one costs time over the whole
 * image. Usual files have about 10. */
const MAX_JPEG_PASSES = 300
const JPEG_START = Buffer.from([0xff, 0xd8])
const JPEG_PASS = Buffer.from([0xff, 0xda])
/** How long a question waits for its image, the wait for its turn included. */
const IMAGE_MS = 30_000

export interface ProcessedImage {
  data: string
  mediaType: 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp'
}

/** One image at a time: decoding holds one of Node's few worker threads, and
 * name lookups need them too. */
const oneAtATime = new Serial()

/** The image as the provider takes it, or an error: not one of the four
 * formats, too large, or not ready in time. */
export async function processImage(buffer: Buffer, mimeType: string): Promise<ProcessedImage> {
  let late = false
  let timer: NodeJS.Timeout | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      late = true
      reject(new Error('the image was not ready in time'))
    }, IMAGE_MS)
  })
  // A decoder at work cannot be stopped, so the next image waits for its real
  // end; one whose question has given up meanwhile is not decoded any more.
  const image = oneAtATime.run('image', () => (late ? deadline : convertImage(buffer, mimeType)))
  try {
    return await Promise.race([image, deadline])
  } finally {
    clearTimeout(timer)
  }
}

/** Counts the pass markers. Other data in the file can contain the same two
 * bytes by chance (about 160 times in 10 MB), so the limit is well above that. */
function tooManyPasses(buffer: Buffer): boolean {
  if (!buffer.subarray(0, 2).equals(JPEG_START)) return false
  let passes = 0
  for (let at = buffer.indexOf(JPEG_PASS); at >= 0; at = buffer.indexOf(JPEG_PASS, at + 2)) {
    if (++passes > MAX_JPEG_PASSES) return true
  }
  return false
}

async function convertImage(buffer: Buffer, mimeType: string): Promise<ProcessedImage> {
  if (tooManyPasses(buffer)) throw new Error('the image has too many passes')
  // Larger images are refused from their header, before they are decoded.
  let s = sharp(buffer, { pages: 1, limitInputPixels: MAX_INPUT_PIXELS })
  const meta = await s.metadata()
  const MAX_PX = 8000
  const MAX_BYTES = 4.5 * 1024 * 1024

  const width = meta.width
  const height = meta.height
  const needsResize = width > MAX_PX || height > MAX_PX || buffer.length > MAX_BYTES

  // Phone photos carry their orientation in EXIF; without this the model sees
  // them sideways. rotate() applies it and drops the tag (the output is re-encoded anyway).
  s = s.rotate()
  if (needsResize) {
    s = s.resize({
      // The same box for both orientations: the EXIF rotation above turns a
      // 9000x1500 photo into 1500x9000, and a box built from the stored
      // size would then squeeze it. withoutEnlargement keeps small sides.
      width: 2048,
      height: 2048,
      fit: 'inside',
      withoutEnlargement: true,
    })
  }

  let targetMime: 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp' = 'image/jpeg'
  if (mimeType.includes('png')) targetMime = 'image/png'
  else if (mimeType.includes('webp')) targetMime = 'image/webp'
  else if (mimeType.includes('gif')) targetMime = 'image/png'

  let out: Buffer
  if (targetMime === 'image/png') out = await s.png().toBuffer()
  else if (targetMime === 'image/webp') out = await s.webp().toBuffer()
  else out = await s.jpeg({ quality: 85 }).toBuffer()

  if (out.length > MAX_BYTES) {
    out = await sharp(out).resize({ width: 1024, height: 1024, fit: 'inside' }).jpeg({ quality: 75 }).toBuffer()
    targetMime = 'image/jpeg'
  }

  return {
    data: out.toString('base64'),
    mediaType: targetMime,
  }
}
