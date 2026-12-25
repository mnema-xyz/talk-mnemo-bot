// Posting to Mnema Talk: where an answer goes, the split into messages, the
// thinking reaction and the mention in a question. Shared by the mention and
// the interaction paths.
import type { AllowedMentions, Client, Message, MessageComponents } from '@mnema-xyz/bot-sdk'
import { splitMessage } from '../engine/split.ts'

/** Mnemo never notifies anyone: no @username, role, @all or @here pings. */
export const NO_PINGS: AllowedMentions = { parse: [] }

const THINKING = '👀'

/** Instead of an answer that may repeat words deleted or edited away while it
 * was written. */
export const CHANGED_TEXT = 'The question, or something it builds on, was deleted or changed while I was answering, so I did not finish the answer. Ask me again.'

/** A reply in a thread, or a reply to a message. */
export type Where = { parent_id: string } | { message_reference: { message_id: string } }

/** Components under an answer: one row of buttons. */
export type Buttons = MessageComponents

export function whereFor(m: Message, threadId: string | undefined): Where {
  return threadId ? { parent_id: threadId } : { message_reference: { message_id: m.id } }
}

/** Posts text in as many messages as it needs; the buttons go under the last.
 * `sent` gets the id of each message as soon as it is known, and `still` is
 * asked before each: once it says no, the rest is not posted. Returns whether
 * everything was posted. */
export async function post(client: Client, channelId: string, text: string, components: Buttons | undefined, where: Where, sent: string[] = [], still: () => boolean = () => true): Promise<boolean> {
  const parts = splitMessage(text)
  for (const [n, content] of parts.entries()) {
    if (!still()) return false
    const last = n === parts.length - 1
    const message = await client.rest.createMessage(channelId, {
      content,
      ...(n === 0 || 'parent_id' in where ? where : {}),
      ...(last && components ? { components } : {}),
      allowed_mentions: NO_PINGS,
    })
    sent.push(message.id)
  }
  return true
}

export async function react(client: Client, m: Message, on: boolean): Promise<void> {
  try {
    if (on) await client.rest.addReaction(m.channel_id, m.id, THINKING)
    else await client.rest.removeReaction(m.channel_id, m.id, THINKING)
  } catch {
    // Reacting is a courtesy; without the permission Mnemo still answers.
  }
}

/** Removes "@mnemo" from the question; the model does not need it. Line
 * breaks and indentation stay: they matter in code, lists and tables. The
 * mention picker writes the handle (`@bot-…`); people also type the display
 * name by hand. READY carries both. */
export function stripMention(content: string, names: string[]): string {
  let s = content
  for (const name of names) {
    if (!name) continue
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    s = s.replace(new RegExp(`(^|\\s)(?:@${escaped}(?=$|[\\s.,:;!?])[ \\t]*)+`, 'gi'), '$1')
  }
  return s.trim()
}

/** One task at a time per key (a thread), so answers keep their order. */
export class Serial {
  private readonly queues = new Map<string, Promise<void>>()

  /** Runs fn after the key's earlier tasks; a failure of one does not stop the next. */
  async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(key) ?? Promise.resolve()
    const next = prev.then(fn, fn)
    const tail = next.then(() => undefined, () => undefined)
    this.queues.set(key, tail)
    try {
      return await next
    } finally {
      if (this.queues.get(key) === tail) this.queues.delete(key)
    }
  }
}
