// Forgetting deleted and edited messages: what Mnemo keeps in memory goes
// when the message it came from goes.
import { createHash } from 'node:crypto'
import type { Message, MessageDeleteEvent } from '@mnema-xyz/bot-sdk'
import { LruMap, type HistoryTurn } from '../engine/memory.ts'
import type { AnswerStore } from './answers.ts'
import type { Consents } from './consent.ts'

const cameFrom = (t: HistoryTurn, messageId: string): boolean => t.messageIds?.includes(messageId) ?? false

/** What happened to a message; an edit is known by the hash of its text. */
type Change = { deleted: true } | { deleted: false; hash: string }

/** Whether two texts ask the same: line breaks and spaces do not count. */
export const sameWords = (a: string, b: string): boolean => squashed(a) === squashed(b)
const squashed = (text: string): string => text.replace(/\s+/g, ' ').trim()

const hashOf = (text: string): string => createHash('sha256').update(text).digest('base64')

export class Forgetter {
  private readonly threads: LruMap<HistoryTurn[]>
  private readonly answers: AnswerStore
  private readonly consents: Consents
  /** Messages deleted or edited lately, for answers still being written. */
  private readonly changed = new LruMap<Change>(10_000, 24 * 3600_000)
  /** Questions being answered, or waiting for their turn. */
  private readonly open = new Map<string, Message>()

  constructor(threads: LruMap<HistoryTurn[]>, answers: AnswerStore, consents: Consents) {
    this.threads = threads
    this.answers = answers
    this.consents = consents
  }

  /** Runs fn; an edit meanwhile changes the message, so that a question is
   * always judged and asked as it is now: words, mentions and files. */
  async whileOpen(m: Message, fn: () => Promise<void>): Promise<void> {
    this.open.set(m.id, m)
    try {
      await fn()
    } finally {
      this.open.delete(m.id)
    }
  }

  /** Files taken off a message that stays: what was said about them goes. */
  filesRemoved(ids: string[]): void {
    for (const id of ids) {
      if (this.wasDeleted(id)) continue
      this.changed.set(id, { deleted: true })
      this.consents.messageDeleted(id)
      this.forgetFile(id)
    }
  }

  deleted(e: MessageDeleteEvent): void {
    this.changed.set(e.id, { deleted: true })
    this.consents.messageDeleted(e.id)
    this.forget(e.id, e.parent_id ?? e.id)
    this.forgetFile(e.id)
    if (e.parent_id) return
    // Its replies went with it, and only this message is announced.
    this.threads.delete(e.id)
    this.answers.forget((r) => r.threadId === e.id)
  }

  /** `question` is the new text as Mnemo would ask it. Pins and link previews
   * are updates as well: they change no text and nothing is forgotten. */
  edited(m: Message, question: string): void {
    if (!m.is_edited || m.is_bot || this.wasDeleted(m.id)) return
    this.consents.messageEdited(m)
    const open = this.open.get(m.id)
    if (open) Object.assign(open, m)
    const threadId = m.parent_id ?? m.id
    const turn = this.threads.get(threadId)?.find((t) => t.role === 'user' && cameFrom(t, m.id))
    const last = this.changed.get(m.id)
    const hash = hashOf(squashed(question))
    if (turn ? sameWords(turn.text, question) : last?.deleted === false && last.hash === hash) return
    this.changed.set(m.id, { deleted: false, hash })
    this.forget(m.id, threadId)
  }

  /** Whether any of these messages was deleted. */
  wasDeleted(...messageIds: (string | undefined)[]): boolean {
    return messageIds.some((id) => id !== undefined && this.changed.get(id)?.deleted)
  }

  /** Call before an answer is written; the result says afterwards whether
   * everything it is based on is still as it was, so that it may be posted
   * and kept, and that none of its parts posted so far was deleted: that can
   * be announced before the post returns the part's id. */
  watch(threadId: string | undefined, messageIds: string[], fileIds: string[] = []): (posted?: string[]) => boolean {
    const before = threadId ? this.threads.get(threadId) : undefined
    const marks = messageIds.map((id) => this.changed.get(id))
    return (posted = []) => !this.wasDeleted(threadId, ...fileIds, ...posted) && messageIds.every((id, n) => this.changed.get(id) === marks[n]) && (!threadId || this.threads.get(threadId) === before)
  }

  /** Forgets what was said about a file that went, or whose message did, in
   * whichever thread that was. */
  private forgetFile(id: string): void {
    const about = (t: HistoryTurn) => t.fileIds?.includes(id) === true
    for (const [threadId, turns] of this.threads.entries()) if (turns.some(about)) this.threads.replace(threadId, turns.filter((t) => !about(t)))
    this.answers.forget((r) => r.fileIds?.includes(id) === true || r.history.some(about))
  }

  /** Forgets the question and answer the message belongs to, or the whole
   * thread when the memory does not know the message (a later answer may
   * repeat it). A question still open is in no memory yet. Mnemo keeps
   * answering in the thread. */
  private forget(messageId: string, threadId: string): void {
    const turns = this.threads.get(threadId) ?? []
    const rest = turns.filter((t) => !cameFrom(t, messageId))
    const inThread = rest.length < turns.length
    const known = inThread || this.open.has(messageId)
    if (inThread) this.threads.set(threadId, rest)
    else if (!known && turns.length > 0) this.threads.set(threadId, [])
    this.answers.forget((r) => r.messageIds.includes(messageId) || r.history.some((t) => cameFrom(t, messageId)) || (!known && r.threadId === threadId))
  }
}
