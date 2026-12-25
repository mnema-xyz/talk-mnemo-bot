// /ask, /details and the buttons under an answer (Regenerate, Follow up).
// The consent buttons are handed back to the bot, which owns the attachment
// path.
import { actionRow, modal, Permissions, textInput, TextInputStyle, type Client, type Interaction } from '@mnema-xyz/bot-sdk'
import type { Engine } from '../engine/engine.ts'
import { boundHistory, type HistoryTurn, type LruMap } from '../engine/memory.ts'
import { splitMessage } from '../engine/split.ts'
import type { Logger } from '../log.ts'
import { newAnswerId, type AnswerRecord, type AnswerStore } from './answers.ts'
import { CHANGED_TEXT, NO_PINGS, post } from './chat.ts'
import type { Forgetter } from './forget.ts'
import { customId, detailsText, parseCustomId } from './delivery.ts'
import type { BotSettings } from './settings.ts'

/** What the interaction handlers share with the bot. */
export interface BotCore {
  client: Client
  engine: Engine
  s: BotSettings
  log: Logger
  answers: AnswerStore
  threads: LruMap<HistoryTurn[]>
  forgetter: Forgetter
  /** Runs fn after the thread's earlier answers. */
  serial(key: string, fn: () => Promise<void>): Promise<void>
  allowed(channelId: string): boolean
  onConsent(i: Interaction, kind: 'consent_yes' | 'consent_no', consentId: string): Promise<void>
}

interface InteractionQuestion {
  question: string
  history: HistoryTurn[]
  ephemeral: boolean
  first: 'edit' | 'followup'
  regenerations: number
  askerId?: string
  messageIds?: string[]
}

const TOO_OLD = 'This answer is too old for that now. Ask me again.'
const NO_FILE_KEPT = 'I do not keep attached files, so I cannot regenerate an answer about one. Ask me again with the file.'

/** Every message a question builds on. */
const idsOf = (r: Pick<AnswerRecord, 'history' | 'messageIds'>): string[] => [...r.messageIds, ...r.history.flatMap((t) => t.messageIds ?? [])]

export class Interactions {
  private readonly c: BotCore

  constructor(core: BotCore) {
    this.c = core
  }

  async handle(i: Interaction): Promise<void> {
    if (i.isCommand() && i.commandName === 'ask') return this.onAsk(i)
    if (i.isCommand() && i.commandName === 'details') return this.onDetails(i)
    const id = i.isButton() || i.isModalSubmit() ? parseCustomId(i.customId) : undefined
    if (!id) return
    if (id.kind === 'consent_yes' || id.kind === 'consent_no') return this.c.onConsent(i, id.kind, id.answerId)
    if (i.isModalSubmit() && id.kind === 'followup') return this.onFollowUpSubmit(i, id.answerId)
    const rec = this.c.answers.get(id.answerId)
    if (!rec) return this.privately(i, TOO_OLD)
    if (id.kind === 'regen') await this.onRegenerate(i, id.answerId, rec)
    else if (id.kind === 'follow') await this.showFollowUp(i, id.answerId)
  }

  private privately(i: Interaction, content: string): Promise<void> {
    return i.reply({ content, ephemeral: true, allowed_mentions: NO_PINGS })
  }

  private showFollowUp(i: Interaction, answerId: string): Promise<void> {
    return i.showModal(
      modal({
        customId: customId('followup', answerId),
        title: 'Ask Mnemo a follow-up',
        components: [
          actionRow(textInput({ customId: 'question', label: 'Your question', style: TextInputStyle.Paragraph, maxLength: 1000, required: true })),
        ],
      }),
    )
  }

  private isAdmin(i: Interaction): boolean {
    return this.c.s.adminUserIds.includes(i.user.id) || i.hasPermission(Permissions.Administrator)
  }

  /** /details: admins only (server administrators or configured adminUserIds).
   * Everyone else gets a private refusal, and no detail reaches the channel
   * or anyone else. */
  private async onDetails(i: Interaction): Promise<void> {
    if (!this.isAdmin(i)) {
      this.c.log.info('details_refused', { user: i.user.id, channel: i.channelId })
      return this.privately(i, 'Only Mnemo admins can see how an answer was made.')
    }
    const last = this.c.answers.lastIn(i.channelId)
    if (!last) return this.privately(i, 'I have no recent public answer in this channel to show details for.')
    this.c.log.info('details_viewed', { user: i.user.id, channel: i.channelId, answer: last.id })
    await this.privately(i, detailsText(last.rec.details))
  }

  private async onAsk(i: Interaction): Promise<void> {
    const ephemeral = i.options.get('private') === true
    if (!this.c.allowed(i.channelId)) return this.privately(i, 'I do not answer in this channel. Ask me in one where I am enabled.')
    const question = String(i.options.get('question') ?? '')
    if (await this.refusedPrivately(i)) return
    await i.deferReply({ ephemeral })
    await this.answer(i, { question, history: [], ephemeral, first: 'edit', regenerations: 0 })
  }

  private async onFollowUpSubmit(i: Interaction, answerId: string): Promise<void> {
    const question = i.fields.get('question') ?? ''
    // The button works for everyone who sees the answer, also where they may
    // not write: they get theirs privately. Without the record (a restart
    // while the form was open) nobody knows whether the answer was private.
    const ephemeral = (this.c.answers.get(answerId)?.ephemeral ?? true) || !i.hasPermission(Permissions.SendMessages)
    if (await this.refusedPrivately(i)) return
    await i.deferReply({ ephemeral })
    const rec = this.c.answers.get(answerId)
    const history = rec ? boundHistory([...rec.history, { role: 'user', text: rec.question, messageIds: rec.messageIds }, { role: 'assistant', text: rec.answer, messageIds: rec.messageIds }], this.c.s.thread) : []
    await this.answer(i, { question, history, ephemeral, first: 'edit', regenerations: 0 })
  }

  private async onRegenerate(i: Interaction, answerId: string, rec: AnswerRecord): Promise<void> {
    if (i.user.id !== rec.askerId && !this.isAdmin(i)) {
      return this.privately(i, 'Only the person who asked, or a Mnemo admin, can regenerate this answer.')
    }
    // The button is hidden for these, but a custom id can be forged.
    if (rec.fileMessageId !== undefined) return this.privately(i, NO_FILE_KEPT)
    if (rec.regenerations >= this.c.s.maxRegenerations) {
      return this.privately(i, 'This answer was regenerated as often as allowed. Ask a new question or a follow-up.')
    }
    if (await this.refusedPrivately(i)) return
    // Claimed with no await between check and claim, so a double click
    // regenerates once. The record and the buttons stay until the new answer
    // exists: a refused or failed regeneration leaves the original usable.
    if (!this.c.answers.has(answerId)) return this.privately(i, TOO_OLD)
    if (this.regenerating.has(answerId)) return this.privately(i, 'This answer is already being regenerated.')
    this.regenerating.add(answerId)
    try {
      await i.deferUpdate()
      if (!this.c.answers.has(answerId)) return
      // The old answer stays readable; once the new answer is posted its
      // buttons go, so a failed post leaves them.
      const retire = async (): Promise<void> => {
        this.c.answers.delete(answerId)
        await i.editReply({ components: [] }).catch(() => undefined)
      }
      if (rec.threadId) await this.regenerateInThread(i, answerId, rec, rec.threadId, retire)
      else await this.answer(i, { question: rec.question, history: rec.history, ephemeral: rec.ephemeral, first: 'followup', regenerations: rec.regenerations + 1, askerId: rec.askerId, messageIds: rec.messageIds }, retire)
    } finally {
      this.regenerating.delete(answerId)
    }
  }

  /** Answers being regenerated right now. */
  private readonly regenerating = new Set<string>()

  /** A thread answer is regenerated into the thread, and the thread's memory
   * keeps the new answer instead of the old one. */
  private regenerateInThread(i: Interaction, answerId: string, rec: AnswerRecord, threadId: string, retire: () => Promise<void>): Promise<void> {
    return this.c.serial(threadId, async () => {
      // Forgotten while it waited: the question was deleted or edited.
      if (!this.c.answers.has(answerId)) return
      const unchanged = this.c.forgetter.watch(threadId, idsOf(rec))
      const result = await this.c.engine.ask({
        question: rec.question,
        history: rec.history,
        userId: i.user.id,
        channelId: rec.channelId,
        askerName: i.user.display_name,
        admitted: true,
        still: unchanged,
      })
      const regenerations = rec.regenerations + 1
      const newId = newAnswerId()
      const components = result.kind === 'answer' ? this.c.answers.buttons(newId, false, regenerations) : undefined
      const sent: string[] = []
      if (!(await post(this.c.client, rec.channelId, result.text, components, { parent_id: threadId }, sent, () => unchanged(sent)))) return this.withdrawn(i, 'followup', sent)
      const keep = unchanged(sent)
      rec.messageIds.push(...sent)
      if (result.kind !== 'answer') return
      if (keep) {
        this.c.answers.remember(newId, result, { ...rec, ephemeral: false, regenerations })
        this.replaceInThread(threadId, rec.answer, result.text)
      }
      await retire()
    })
  }

  /** Something the answer builds on was deleted or edited meanwhile, and the
   * answer may repeat it: it is not posted, and who asked is told. Nobody is
   * told when a part of the answer itself was deleted. */
  private async withdrawn(i: Interaction, first: InteractionQuestion['first'], sent: string[]): Promise<void> {
    if (this.c.forgetter.wasDeleted(...sent)) return
    const data = { content: CHANGED_TEXT, allowed_mentions: NO_PINGS }
    if (first === 'edit') await i.editReply(data)
    else await i.followUp({ ...data, ephemeral: true })
  }

  private replaceInThread(threadId: string, oldText: string, newText: string): void {
    const turns = this.c.threads.get(threadId)
    if (!turns) return
    const at = turns.findLastIndex((t) => t.role === 'assistant' && t.text === oldText)
    if (at >= 0) this.c.threads.set(threadId, turns.map((t, n) => (n === at ? { ...t, text: newText } : t)))
  }

  /** Checks the limits for an interaction; a refusal goes only to the member. */
  private async refusedPrivately(i: Interaction): Promise<boolean> {
    const refused = this.c.engine.admit(i.user.id, i.channelId)
    if (!refused) return false
    await this.privately(i, refused.text)
    return true
  }

  /** Answers through the interaction: the first part as the reply (or a
   * follow-up), the rest as follow-ups, the buttons under the last part. */
  private async answer(i: Interaction, q: InteractionQuestion, onPosted?: () => Promise<void>): Promise<void> {
    const messageIds = q.messageIds ?? []
    const unchanged = this.c.forgetter.watch(undefined, idsOf({ history: q.history, messageIds }))
    const result = await this.c.engine.ask({
      question: q.question,
      history: q.history,
      userId: i.user.id,
      channelId: i.channelId,
      askerName: i.user.display_name || i.user.username,
      admitted: true,
      still: unchanged,
    })
    const answerId = newAnswerId()
    const parts = splitMessage(result.text)
    const sent: string[] = []
    for (const [n, content] of parts.entries()) {
      const first = n === 0 ? q.first : 'followup'
      if (!unchanged(sent)) return this.withdrawn(i, first, sent)
      const last = n === parts.length - 1
      const components = last && result.kind === 'answer' ? this.c.answers.buttons(answerId, true, q.regenerations) : undefined
      const data = { content, allowed_mentions: NO_PINGS, ...(components ? { components } : {}) }
      // The first part replaces the deferred reply, which already knows
      // whether it is private; follow-ups say it themselves.
      const message = first === 'edit' ? await i.editReply(data) : await i.followUp({ ...data, ephemeral: q.ephemeral })
      if (message) sent.push(message.id)
    }
    const keep = unchanged(sent)
    messageIds.push(...sent)
    if (result.kind !== 'answer') return
    if (keep) {
      this.c.answers.remember(answerId, result, {
        messageIds,
        question: q.question,
        history: q.history,
        askerId: q.askerId ?? i.user.id,
        channelId: i.channelId,
        ephemeral: q.ephemeral,
        regenerations: q.regenerations,
      })
    }
    await onPosted?.()
  }
}
