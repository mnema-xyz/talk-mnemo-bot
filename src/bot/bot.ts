// Mnemo on Mnema Talk: answers mentions, /ask and messages in the threads it
// started, with Regenerate and Follow-up buttons and an admin-only /details.
// The chat-specific code is in src/bot; the answering itself is the Engine's.
// This file wires the events and owns the mention and attachment path;
// interactions.ts has /ask, /details and the answer buttons.
import { ActivityType, RestError, type Client, type Interaction, type Message } from '@mnema-xyz/bot-sdk'
import type { AskResult, Engine } from '../engine/engine.ts'
import { OncePerWindow } from '../engine/limits.ts'
import { boundHistory, LruMap, type HistoryTurn } from '../engine/memory.ts'
import type { Logger } from '../log.ts'
import { AnswerStore, newAnswerId, type AnswerRecord } from './answers.ts'
import { attachmentRefusal, convertFile, downloadFile, FILE_GONE, type ReadAttachment, type ReaderDeps } from './attachment-reader.ts'
import { classifyAttachment, type AttachmentClassification } from './attachments.ts'
import { CHANGED_TEXT, NO_PINGS, post, react, Serial, stripMention, whereFor, type Where } from './chat.ts'
import { commandsFor } from './commands.ts'
import { attachmentsOf, Consents, foundOn, removedFrom, type FoundAttachment } from './consent.ts'
import { Forgetter, sameWords } from './forget.ts'
import { Interactions } from './interactions.ts'
import { maxAttachmentBytes, type BotSettings } from './settings.ts'

export type { BotSettings } from './settings.ts'

/** What the provider gets with a question about a file. */
interface WithFile extends ReadAttachment {
  /** The question when the message has no words. */
  byDefault: string
  fileIds: string[]
}

/** What an answer to a message was asked with. */
type Asked = Pick<AnswerRecord, 'question' | 'history' | 'threadId' | 'fileIds'>

export class MnemoBot {
  private selfId = ''
  private selfName = ''
  private selfHandle = ''
  private readonly threads: LruMap<HistoryTurn[]>
  private readonly answers: AnswerStore
  private readonly consents: Consents
  private readonly forgetter: Forgetter
  private readonly interactions: Interactions
  /** Who was already told about a limit in this window. */
  private readonly told = new OncePerWindow()
  /** Questions that had their second try after an edit; there is no third. */
  private readonly repeated = new WeakSet<Message>()
  /** One question at a time per thread, so answers keep their order. */
  private readonly queues = new Serial()

  private readonly client: Client
  private readonly engine: Engine
  private readonly s: BotSettings
  private readonly log: Logger

  constructor(client: Client, engine: Engine, settings: BotSettings, log: Logger) {
    this.client = client
    this.engine = engine
    this.s = settings
    this.log = log
    this.threads = new LruMap(1000, settings.thread.ttlMs)
    this.answers = new AnswerStore(settings, log)
    this.consents = new Consents(client, engine.providerName, settings)
    this.forgetter = new Forgetter(this.threads, this.answers, this.consents)
    this.interactions = new Interactions({
      client,
      engine,
      s: settings,
      log,
      answers: this.answers,
      threads: this.threads,
      forgetter: this.forgetter,
      serial: (key, fn) => this.serial(key, fn),
      allowed: (channelId) => this.allowed(channelId),
      onConsent: (i, kind, consentId) => this.onConsent(i, kind, consentId),
    })

    client.on('ready', (r) => {
      this.selfId = r.user.id
      this.selfName = r.user.username
      this.selfHandle = r.user.handle ?? ''
      log.info('ready', { bot: r.user.username, handle: r.user.handle, session: r.session_id })
      void this.afterReady()
    })
    client.on('messageCreate', (m) => {
      if (this.draining) return
      this.track(
        this.onMessage(m).catch((err: unknown) => {
          this.log.error('message_failed', { error: err })
        }),
      )
    })
    client.on('messageDelete', (e) => {
      this.forgetter.deleted(e)
    })
    client.on('messageUpdate', (m) => {
      this.forgetter.filesRemoved(removedFrom(m))
      this.forgetter.edited(m, this.stripMention(m.content))
      // A question that is none any more needs no Yes.
      if (m.is_edited && !this.addressed(m)) this.consents.messageDeleted(m.id)
    })
    client.on('interactionCreate', (i) => {
      if (this.draining) return
      this.track(
        this.interactions.handle(i).catch((err: unknown) => {
          this.log.error('interaction_failed', { error: err })
        }),
      )
    })
  }

  /** Handlers still running (a provider call can take a minute). */
  private readonly inFlight = new Set<Promise<void>>()
  private draining = false

  private track(p: Promise<void>): void {
    this.inFlight.add(p)
    void p.finally(() => this.inFlight.delete(p))
  }

  /**
   * Stops taking new events, then waits for the answers in flight (they post
   * their reply and settle their budget reservation), for at most `capMs`.
   * Returns how many were still running when it gave up.
   */
  async drain(capMs: number): Promise<number> {
    this.draining = true
    if (this.inFlight.size === 0) return 0
    const all = Promise.allSettled([...this.inFlight])
    let timer: NodeJS.Timeout | undefined
    const cap = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, capMs)
    })
    await Promise.race([all, cap])
    clearTimeout(timer)
    return this.inFlight.size
  }

  /** The presence and the commands: neither needs the other to work. */
  private async afterReady(): Promise<void> {
    try {
      this.client.setPresence({ status: 'online', activity: { type: ActivityType.Custom, name: 'Ask me: /ask or @mention' } })
    } catch (err) {
      this.log.warn('presence_failed', { error: err })
    }
    try {
      await this.client.commands.set(commandsFor(this.s.adminUserIds))
    } catch (err) {
      this.log.warn('setup_failed', { error: err })
    }
  }

  private allowed(channelId: string): boolean {
    return this.s.allowedChannels.length === 0 || this.s.allowedChannels.includes(channelId)
  }

  /** A message Mnemo should answer: a mention, or a message in its thread. */
  private addressed(m: Message): boolean {
    if (!this.selfId || m.user_id === this.selfId || m.is_bot) return false
    if (!m.content.trim() && attachmentsOf(m).length === 0) return false
    if (!this.allowed(m.channel_id)) return false
    return m.mentions.includes(this.selfId) || (m.parent_id !== undefined && this.threads.has(m.parent_id))
  }

  // ---- mentions and threads ------------------------------------------------

  private async onMessage(m: Message): Promise<void> {
    if (this.addressed(m)) await this.forgetter.whileOpen(m, () => this.onQuestion(m))
  }

  private async onQuestion(m: Message): Promise<void> {
    // A mention in the channel starts a thread under the question; one inside
    // a thread is answered there.
    const threadId = m.parent_id ?? (this.s.replyInThread ? m.id : undefined)
    const where = whereFor(m, threadId)
    const found = await this.findAttachment(m)
    if (this.withdrawn(m, threadId)) return
    if (found) return this.onAttachment(m, threadId, where, found)
    if (await this.refusedInChannel(m, where)) return
    await this.inTurn(m, threadId, () => this.sendAnswer(m, threadId))
  }

  private async onAttachment(m: Message, threadId: string | undefined, where: Where, found: FoundAttachment): Promise<void> {
    const { attachment } = found
    const classification = classifyAttachment(attachment)
    // A refusal or a consent prompt counts against the limits like a
    // question, so a flood of attachment mentions neither posts one reply
    // each nor skips them.
    if (await this.refusedInChannel(m, where)) return
    const refusal = this.forgetter.wasDeleted(...found.fileIds) ? FILE_GONE : attachmentRefusal(this.s, attachment, classification)
    if (refusal) {
      await post(this.client, m.channel_id, refusal, undefined, where)
      return
    }
    if (this.s.attachments?.askConsent ?? true) return this.askConsent(m, threadId, where, found, classification)
    await this.inTurn(m, threadId, () => this.answerWithAttachment(m, threadId, found, classification))
  }

  /** Deleted, or edited so that it asks Mnemo nothing any more. */
  private withdrawn(m: Message, threadId: string | undefined): boolean {
    // With the first message of its thread, Talk removed this one as well.
    return this.forgetter.wasDeleted(m.id, threadId) || !this.addressed(m)
  }

  /** One try, after the thread's earlier questions. When the question was
   * edited meanwhile it comes in once more as a new message would: everything
   * that is checked for one is checked again, its files and a Yes included. */
  private async inTurn(m: Message, threadId: string | undefined, answer: () => Promise<boolean>): Promise<void> {
    const edited = await this.serial(threadId ?? m.id, answer)
    if (!edited) return
    this.repeated.add(m)
    await this.onMessage(m)
  }

  private async askConsent(m: Message, threadId: string | undefined, where: Where, found: FoundAttachment, classification: AttachmentClassification): Promise<void> {
    const promptId = await this.consents.ask(m, threadId, where, found, classification)
    // Deleted, or edited, while the prompt was being posted.
    if (!this.addressed(m)) this.consents.messageDeleted(m.id)
    for (const id of [m.id, threadId, ...found.fileIds, promptId]) if (id && this.forgetter.wasDeleted(id)) this.consents.messageDeleted(id)
  }

  /** Limits are checked before queueing, so a flood neither queues up nor
   * gets one public refusal per message: the member hears it once. */
  private async refusedInChannel(m: Message, where: Where): Promise<boolean> {
    const refused = this.engine.admit(m.user_id, m.channel_id)
    if (!refused) return false
    if (this.told.first(`${m.user_id}:${refused.reason}`, refused.retryMs)) await post(this.client, m.channel_id, refused.text, undefined, where)
    return true
  }

  /** The message's first attachment, else the first of the message it
   * replies to, with whose message it is. */
  private async findAttachment(m: Message): Promise<FoundAttachment | undefined> {
    const own = foundOn(m)
    if (own) return own
    const replyId = m.reply_to_id ?? m.reply_to?.id
    if (!replyId) return undefined
    try {
      return foundOn(await this.client.rest.getMessage(m.channel_id, replyId))
    } catch {
      // If fetching the replied-to message fails, answer without it.
      return undefined
    }
  }

  private async onConsent(i: Interaction, kind: 'consent_yes' | 'consent_no', consentId: string): Promise<void> {
    const consent = this.consents.get(consentId)
    if (!consent || this.forgetter.wasDeleted(consent.message.id)) {
      await i.reply({ content: 'This question is too old for that now, or it was deleted. Ask me again.', ephemeral: true, allowed_mentions: NO_PINGS })
      return
    }
    if (i.user.id !== consent.askerId) {
      await i.reply({ content: `Only ${consent.askerName} can answer this.`, ephemeral: true, allowed_mentions: NO_PINGS })
      return
    }
    if (kind === 'consent_no') {
      this.consents.drop(consentId, consent)
      await i.deferUpdate()
      await i.editReply({ content: "Okay, I won't look at it.", components: [] }).catch(() => undefined)
      return
    }
    // The accepted call is a question of its own: it is admitted before the
    // download. A refused Yes keeps the prompt, so the asker can try again.
    // Admitted and claimed with no await in between, so a double click reads
    // the file once.
    const refused = this.engine.admit(i.user.id, consent.channelId)
    if (refused) {
      await i.reply({ content: refused.text, ephemeral: true, allowed_mentions: NO_PINGS })
      return
    }
    this.consents.drop(consentId, consent)
    const { message, threadId, found, classification } = consent
    await this.forgetter.whileOpen(message, async () => {
      await i.deferUpdate()
      await i.editReply({ components: [] }).catch(() => undefined)
      await this.inTurn(message, threadId, () => this.answerWithAttachment(message, threadId, found, classification))
    })
  }

  /** As sendAnswer, with the file. */
  private async answerWithAttachment(m: Message, threadId: string | undefined, found: FoundAttachment, classification: AttachmentClassification): Promise<boolean> {
    const where = whereFor(m, threadId)
    const deps: ReaderDeps = { client: this.client, log: this.log, providerName: this.engine.providerName, maxBytes: maxAttachmentBytes(this.s) }
    if (this.withdrawn(m, threadId)) return false
    const gone = () => this.forgetter.wasDeleted(...found.fileIds)
    await react(this.client, m, true)
    const file = await (gone() ? Promise.resolve(FILE_GONE) : downloadFile(deps, found.attachment)).finally(() => react(this.client, m, false))
    const converted = typeof file === 'string' ? file : await convertFile(deps, found.attachment, classification, file)
    if (this.withdrawn(m, threadId)) return false
    const read = gone() ? FILE_GONE : converted
    if (typeof read === 'string') {
      await post(this.client, m.channel_id, read, undefined, where)
      return false
    }
    if (!read) return false

    const byDefault = classification.type === 'image' ? 'Describe this image.' : 'Describe this file.'
    return this.sendAnswer(m, threadId, { ...read, byDefault, fileIds: found.fileIds })
  }

  /** Answers a question. With a file, the provider gets the question with the
   * file; the thread and the answer's record keep only the question. A
   * question withdrawn meanwhile is not asked, or gets no answer. Returns
   * true, with nothing posted or kept, when it was edited and may have its
   * second try. */
  private async sendAnswer(m: Message, threadId: string | undefined, file?: WithFile): Promise<boolean> {
    if (this.withdrawn(m, threadId)) return false
    await react(this.client, m, true)
    try {
      return await this.answerOnce(m, threadId, file)
    } finally {
      await react(this.client, m, false)
    }
  }

  private async answerOnce(m: Message, threadId: string | undefined, file: WithFile | undefined): Promise<boolean> {
    if (this.withdrawn(m, threadId)) return false
    const followed = this.followed(m, threadId)
    const history = (threadId && this.threads.get(threadId)) || []
    const { question, asked } = this.wordsOf(m, file)
    const { still, edited } = this.standing(m, threadId, file, question)
    const askerName = m.display_name || m.username
    const result = await this.engine.ask({ question: asked, history, userId: m.user_id, channelId: m.channel_id, askerName, attachments: file?.attachments, admitted: true, still })
    if (this.withdrawn(m, threadId)) return false
    if (edited() && !this.draining && !this.repeated.has(m)) return true
    const turns = await this.postAnswer(m, { question, history, threadId, fileIds: file?.fileIds }, result, still)
    if (followed && (result.kind === 'answer' || !still())) this.keep(followed, turns)
    return false
  }

  /** Whether an answer to this question may still be sent, posted and kept,
   * and whether an edit is why not. */
  private standing(m: Message, threadId: string | undefined, file: WithFile | undefined, question: string): { still: (posted?: string[]) => boolean; edited: () => boolean } {
    const stands = this.forgetter.watch(threadId, [], file?.fileIds)
    const edited = () => !sameWords(this.wordsOf(m, file).question, question)
    return { edited, still: (posted) => !edited() && !this.withdrawn(m, threadId) && stands(posted) }
  }

  /** The thread whose conversation Mnemo remembers: one it started or is in. */
  private followed(m: Message, threadId: string | undefined): string | undefined {
    return threadId !== undefined && (threadId === m.id || this.threads.has(threadId)) ? threadId : undefined
  }

  /** The question as it reads now, and as the provider gets it. */
  private wordsOf(m: Message, file: WithFile | undefined): { question: string; asked: string } {
    const question = this.stripMention(m.content) || (file?.byDefault ?? '')
    return { question, asked: file?.textPrefix ? `${file.textPrefix}\n\n${question}` : question }
  }

  /** Posts the answer with its buttons, keeps it and returns the conversation
   * with it, or undefined when it, or what it builds on, is gone or changed. */
  private async postAnswer(m: Message, q: Asked, result: AskResult, still: (posted: string[]) => boolean): Promise<HistoryTurn[] | undefined> {
    const where = whereFor(m, q.threadId)
    const answerId = newAnswerId()
    const components = result.kind === 'answer' ? this.answers.buttons(answerId, false, 0, q.fileIds === undefined) : undefined
    const sent: string[] = []
    if (!(await post(this.client, m.channel_id, result.text, components, where, sent, () => still(sent)))) {
      if (!this.withdrawn(m, q.threadId) && !this.forgetter.wasDeleted(...sent)) await post(this.client, m.channel_id, CHANGED_TEXT, undefined, where)
      return undefined
    }
    if (result.kind !== 'answer' || !still(sent)) return undefined
    const messageIds = [m.id, ...sent]
    this.answers.remember(answerId, result, { ...q, messageIds, askerId: m.user_id, channelId: m.channel_id, ephemeral: false, regenerations: 0 })
    const from = { messageIds, fileIds: q.fileIds }
    return [...q.history, { role: 'user', text: q.question, ...from }, { role: 'assistant', text: result.text, ...from }]
  }

  /** The thread's new memory; without one it keeps what is left of the old,
   * and Mnemo stays in the thread. A deleted thread stays forgotten. */
  private keep(threadId: string, turns: HistoryTurn[] | undefined): void {
    if (this.forgetter.wasDeleted(threadId)) return
    this.threads.set(threadId, turns ? boundHistory(turns, this.s.thread) : (this.threads.get(threadId) ?? []))
  }

  private stripMention(content: string): string {
    return stripMention(content, [this.selfHandle, this.selfName])
  }

  private async serial<T>(key: string, fn: () => Promise<T>): Promise<T | undefined> {
    try {
      return await this.queues.run(key, fn)
    } catch (err) {
      // Status, code and route only: a server message can quote the message.
      if (err instanceof RestError) this.log.warn('mnema_api_error', { status: err.status, code: err.code, method: err.method, path: err.path })
      else throw err
      return undefined
    }
  }

  /** For the health endpoint. */
  stats(): Record<string, number> {
    return { threads: this.threads.size, answers: this.answers.size, consents: this.consents.size }
  }
}
