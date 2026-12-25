// Reading an attachment for a question: the checks before the download, the
// capped download and turning the file into what the provider takes.
import { MaxBytesExceededError, NotFoundError, type Attachment, type Client } from '@mnema-xyz/bot-sdk'
import type { Logger } from '../log.ts'
import type { MediaAttachment } from '../providers/types.ts'
import { cutText, decodeText, extractPdfTextBounded, processImage, readStreamWithCap, type AttachmentClassification } from './attachments.ts'
import { maxAttachmentBytes, type BotSettings } from './settings.ts'

/** What a question gets from its attachment: media for the provider, or text
 * to put before the question. */
export interface ReadAttachment {
  attachments?: MediaAttachment[]
  textPrefix?: string
}

/** A size for a member: MB with one decimal (none when it is .0), KB or bytes below that. */
export function sizeText(bytes: number): string {
  const [unit, div] = bytes >= 1024 * 1024 ? ['MB', 1024 * 1024] : bytes >= 1024 ? ['KB', 1024] : ['bytes', 1]
  return `${(bytes / div).toFixed(1).replace(/\.0$/, '')} ${unit}`
}

/** For an image in another format, in English and German. */
export const OTHER_IMAGE_FORMAT =
  'I can only read images in PNG, JPEG, WebP or GIF format. Please send it in one of these.\n' +
  'Ich kann nur Bilder im Format PNG, JPEG, WebP oder GIF lesen. Bitte schick es in einem davon.'

/** Why an attachment is not read, before anything is downloaded. */
export function attachmentRefusal(s: BotSettings, attachment: Attachment, classification: AttachmentClassification): string | undefined {
  if (s.attachments?.enabled === false) return "I can't read attachments."
  const size = attachment.size_bytes || (attachment.size ?? 0)
  const max = maxAttachmentBytes(s)
  if (size > max) return `This file is ${sizeText(size)}; I can only read attachments up to ${sizeText(max)}.`
  if (classification.type === 'unsupported' && classification.fileType === 'image') return OTHER_IMAGE_FORMAT
  if (classification.type === 'unsupported') return `I can't read ${classification.fileType} files yet.`
  if (classification.type === 'image' && s.vision === false) return 'The configured model does not support image input.'
  return undefined
}

/** A file name for the prompt: one line, no backticks or control characters, at most 100 characters. */
export function safeFileName(name: string, fallback: string): string {
  const clean = name
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029`]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100)
  return clean || fallback
}

/** The text in a code fence that no line of it can close: longer than any run of backticks inside. */
export function fenced(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((m) => m.length))
  const fence = '`'.repeat(Math.max(3, longest + 1))
  return `${fence}\n${text}\n${fence}`
}

/** The file is not there (any more), or not for Mnemo: Talk does not say which. */
export const FILE_GONE = 'I could not find that file. It may have been deleted, or I may not have access to it.'

/** Before 3.3 Talk had no route for a bot to read a file, and answered with
 * these words; a missing file is "media not found". */
const isRouteMissing = (err: NotFoundError): boolean => err.message === '404: Not Found'

export interface ReaderDeps {
  client: Client
  log: Logger
  /** The provider's name: Anthropic takes PDFs as documents. */
  providerName: string
  maxBytes: number
}

/** The file, capped at maxBytes; a string is the refusal to post. */
export async function downloadFile(d: ReaderDeps, attachment: Attachment): Promise<DownloadedFile | string> {
  try {
    const downloaded = await d.client.rest.downloadAttachment(attachment.id, { maxBytes: d.maxBytes, signal: AbortSignal.timeout(30_000) })
    const buffer = await readStreamWithCap(downloaded.stream, d.maxBytes)
    return { buffer, contentType: downloaded.contentType || attachment.content_type || attachment.mime_type }
  } catch (err) {
    if (err instanceof NotFoundError) return isRouteMissing(err) ? 'Reading attachments requires Talk 3.3 or newer.' : FILE_GONE
    if (err instanceof MaxBytesExceededError) return `This file is too large; I can only read attachments up to ${sizeText(d.maxBytes)}.`
    d.log.warn('attachment_download_failed', { error: err })
    return 'Sorry, I could not download the attachment. Try again in a moment.'
  }
}

export interface DownloadedFile {
  buffer: Buffer
  contentType: string
}

/** What the provider gets from the file; a string is the refusal to post,
 * undefined a type that is not read at all. */
export async function convertFile(
  d: ReaderDeps,
  attachment: Attachment,
  classification: AttachmentClassification,
  file: DownloadedFile,
): Promise<ReadAttachment | string | undefined> {
  d.log.info('attachment_read', { type: file.contentType, size: file.buffer.length })
  switch (classification.type) {
    case 'image':
      try {
        const processed = await processImage(file.buffer, file.contentType)
        return { attachments: [{ type: 'image', mediaType: processed.mediaType, data: processed.data }] }
      } catch (err) {
        d.log.warn('image_processing_failed', { error: err })
        // sharp's words when the bytes are none of the four formats.
        if (err instanceof Error && err.message.includes('unsupported image format')) return OTHER_IMAGE_FORMAT
        return 'Sorry, I could not process that image.'
      }
    case 'pdf': {
      if (d.providerName === 'anthropic') {
        return { attachments: [{ type: 'document', mediaType: 'application/pdf', data: file.buffer.toString('base64') }] }
      }
      const fname = safeFileName(attachment.original_filename || attachment.filename || '', 'document.pdf')
      return { textPrefix: `Attachment (${fname}):\n${fenced((await extractPdfTextBounded(file.buffer)) || '[No extractable text]')}` }
    }
    case 'text': {
      const decoded = decodeText(file.buffer)
      if (decoded === undefined) return `That file is not text, so I can't read it.`
      const text = cutText(decoded)
      const fname = safeFileName(attachment.original_filename || attachment.filename || '', 'file')
      return { textPrefix: `Attachment (${fname}):\n${fenced(text)}` }
    }
    default:
      return undefined
  }
}
