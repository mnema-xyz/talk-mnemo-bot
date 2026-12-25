// The answering engine: one question in, one answer out. It owns the tool
// loop, the limits and the budget, and knows nothing about Mnema Talk, so
// it is tested without a server and reusable in another chat.
import type { Logger } from '../log.ts'
import { ProviderError, type ChatRequest, type MediaAttachment, type Provider, type ToolCall, type Turn, type Usage } from '../providers/types.ts'
import { runTool, toolSpecs } from '../tools/index.ts'
import type { Tool, ToolContext } from '../tools/types.ts'
import { Budget, RateLimiter } from './limits.ts'
import type { HistoryTurn } from './memory.ts'
import { buildContext, buildSystemPrompt } from './prompt.ts'

export interface EngineSettings {
  persona: string
  /** Tool calls allowed per question; more are refused to the model. */
  maxToolCalls: number
  maxOutputTokens: number
  /** Limit for one provider call. */
  providerTimeoutMs: number
  /** Limit for one tool call. */
  toolTimeoutMs: number
  /** Send the asker's display name to the provider. */
  sendDisplayName: boolean
  userAgent: string
}

export interface ToolUse {
  name: string
  input: unknown
  ok: boolean
}

export type RefusalReason = 'member_rate' | 'channel_rate' | 'budget' | 'provider' | 'empty'

/** Why a question is not answered, in words for the asker. */
export interface Refusal {
  kind: 'refused'
  reason: RefusalReason
  text: string
  /** How long until asking again can work. */
  retryMs: number
}

export type AskResult = { kind: 'answer'; text: string; toolsUsed: ToolUse[]; usage: Usage; costUsd: number; model: string; provider: string } | Refusal

export interface AskInput {
  question: string
  history: HistoryTurn[]
  userId: string
  channelId: string
  askerName?: string | undefined
  attachments?: MediaAttachment[] | undefined
  /** Set when `admit()` already let this question in. */
  admitted?: boolean
  /** Asked before each model call; false (the question was deleted or
   * changed) ends the answer, which nobody posts then. */
  still?: () => boolean
  /** Stops the model call and the tools that run right now. */
  stop?: AbortSignal
}

export interface EngineDeps {
  provider: Provider
  tools: Tool[]
  settings: EngineSettings
  memberLimit: RateLimiter
  channelLimit: RateLimiter
  budget: Budget
  log: Logger
  fetch?: typeof fetch
  now?: () => Date
}

interface Conversation {
  system: string
  context: string
  specs: ReturnType<typeof toolSpecs>
  turns: Turn[]
  stop: AbortSignal | undefined
  /** Estimated tokens of the system prompt, the context and the tool specs. */
  fixedTokens: number
  /** Counted by the provider for a question with a PDF: the tokens of the
   * prompt up to this many turns, the fixed ones included. */
  counted?: { tokens: number; turns: number } | undefined
  usage: Usage
  costUsd: number
  toolsUsed: ToolUse[]
}

/** Rounds of model calls per question; a safety net above the tool limit. */
const MAX_ROUNDS = 8

export class Engine {
  private readonly d: EngineDeps
  private readonly fetchImpl: typeof fetch
  private readonly now: () => Date
  constructor(deps: EngineDeps) {
    this.d = deps
    this.fetchImpl = deps.fetch ?? fetch
    this.now = deps.now ?? (() => new Date())
  }

  get model(): string {
    return this.d.provider.model
  }

  get providerName(): string {
    return this.d.provider.name
  }

  /**
   * Counts a question against the rate limits and checks the budget, before
   * it is queued or deferred. Returns a refusal, or undefined when it may go
   * on (then pass `admitted: true` to `ask`).
   */
  admit(userId: string, channelId: string): Refusal | undefined {
    const memberWait = this.d.memberLimit.take(userId)
    if (memberWait > 0) {
      return { kind: 'refused', reason: 'member_rate', retryMs: memberWait, text: `You are asking quickly. Try again in ${Math.ceil(memberWait / 1000)} s.` }
    }
    const channelWait = this.d.channelLimit.take(channelId)
    if (channelWait > 0) {
      return {
        kind: 'refused',
        reason: 'channel_rate',
        retryMs: channelWait,
        text: `This channel is keeping me busy. Try again in ${Math.ceil(channelWait / 1000)} s.`,
      }
    }
    if (!this.d.budget.hasRoom()) return budgetRefusal(this.now())
    return undefined
  }

  private warnedNoUsage = false

  async ask(input: AskInput): Promise<AskResult> {
    const question = input.question.trim()
    if (!question) return { kind: 'refused', reason: 'empty', retryMs: 0, text: 'What would you like to know? Ask me anything.' }
    if (!input.admitted) {
      const refused = this.admit(input.userId, input.channelId)
      if (refused) return refused
    }
    const conv = this.conversation(input, question)
    if (this.d.budget.limited && hasDocument(conv.turns) && input.still?.() !== false) conv.counted = await this.countDocument(conv)
    let text = ''
    for (let round = 0; round < MAX_ROUNDS; round++) {
      if (input.still?.() === false) break
      const step = await this.round(conv)
      if (step.kind === 'refused') return round === 0 || step.reason !== 'budget' ? step : this.answered(conv, text)
      text = step.text
      if (step.kind === 'done') break
    }
    return this.answered(conv, text)
  }

  /** Everything one question sends, and what its calls add up to. */
  private conversation(input: AskInput, question: string): Conversation {
    const s = this.d.settings
    const name = s.sendDisplayName ? cleanName(input.askerName) : undefined
    const system = buildSystemPrompt(s.persona)
    const context = buildContext(this.now(), name)
    const specs = s.maxToolCalls > 0 ? toolSpecs(this.d.tools) : []
    const attachments = input.attachments && input.attachments.length > 0 ? { attachments: input.attachments } : {}
    const turns: Turn[] = [
      ...input.history.map((h): Turn => (h.role === 'user' ? { role: 'user', text: h.text } : { role: 'assistant', text: h.text, toolCalls: [] })),
      { role: 'user', text: question, ...attachments },
    ]
    const fixedTokens = estimateTokens(JSON.stringify(specs)) + estimateTokens(system) + estimateTokens(context)
    return { system, context, specs, turns, stop: input.stop, fixedTokens, usage: { inputTokens: 0, outputTokens: 0 }, costUsd: 0, toolsUsed: [] }
  }

  private request(conv: Conversation, timeoutMs: number): ChatRequest {
    return {
      system: conv.system,
      context: conv.context,
      turns: conv.turns,
      tools: conv.specs,
      maxOutputTokens: this.d.settings.maxOutputTokens,
      signal: within(timeoutMs, conv.stop),
    }
  }

  /** A PDF's size says little about its tokens, so the provider counts the
   * prompt before the call. Without a count (undefined) the call is held at a
   * full context window: it is made only if even that fits the budget. */
  private async countDocument(conv: Conversation): Promise<Conversation['counted']> {
    const { provider, settings, log } = this.d
    if (!provider.countTokens) return undefined
    try {
      const tokens = await provider.countTokens(this.request(conv, Math.min(COUNT_MS, settings.providerTimeoutMs)))
      return tokens > 0 ? { tokens: Math.ceil(tokens * COUNT_MARGIN), turns: conv.turns.length } : undefined
    } catch (err) {
      const pe = err instanceof ProviderError ? err : undefined
      log.warn('token_count_failed', { provider: provider.name, status: pe?.status, detail: pe?.detail })
      return undefined
    }
  }

  /**
   * One model call, with its worst case held in the budget until it reports
   * its usage, and the tool calls it asks for. A budget refusal after the
   * first round ends the answer with the text so far.
   */
  private async round(conv: Conversation): Promise<Refusal | { kind: 'done' | 'tools'; text: string }> {
    const s = this.d.settings
    const worstCase = { inputTokens: promptTokens(conv), outputTokens: s.maxOutputTokens }
    const reservation = this.d.budget.reserve(worstCase)
    if (!reservation) return hasDocument(conv.turns) ? documentRefusal(this.now(), conv.counted !== undefined) : budgetRefusal(this.now())
    let res
    try {
      res = await this.d.provider.chat(this.request(conv, s.providerTimeoutMs))
    } catch (err) {
      reservation.settle(billedOnError(err, worstCase))
      return this.providerRefusal(err)
    }
    addUsage(conv.usage, res.usage)
    conv.costUsd += this.d.budget.costUsd(res.usage)
    // A provider that reports no usage at all (some openai-compatible
    // gateways) must not make the call free: book the reserved worst case.
    if (res.usage.inputTokens === 0 && res.usage.outputTokens === 0) {
      if (!this.warnedNoUsage) {
        this.warnedNoUsage = true
        this.d.log.warn('provider_usage_missing', { provider: this.d.provider.name, message: 'the provider reported no usage; the budget counts the worst-case estimate for each call' })
      }
      reservation.settle(worstCase)
    } else reservation.settle(res.usage)

    if (res.stop === 'refusal') return { kind: 'done', text: 'I can not help with that one.' }
    if (res.stop !== 'tool_use' || res.toolCalls.length === 0) {
      return { kind: 'done', text: res.stop === 'max_tokens' ? `${res.text.trimEnd()}…` : res.text }
    }
    conv.turns.push({ role: 'assistant', text: res.text, toolCalls: res.toolCalls, raw: res.raw })
    const results = await Promise.all(res.toolCalls.map((c) => this.callTool(c, conv.toolsUsed, conv.stop)))
    conv.turns.push({ role: 'tool', results })
    return { kind: 'tools', text: res.text }
  }

  private providerRefusal(err: unknown): Refusal {
    const message = err instanceof ProviderError ? err.message : 'the AI provider call failed'
    const pe = err instanceof ProviderError ? err : undefined
    this.d.log.warn('provider_error', { provider: this.d.provider.name, status: pe?.status, message, detail: pe?.detail })
    return { kind: 'refused', reason: 'provider', retryMs: 0, text: `Sorry, I could not answer: ${message}. Try again in a moment.` }
  }

  private answered(conv: Conversation, raw: string): AskResult {
    let text = raw.trim()
    if (!text) {
      if (!this.d.budget.hasRoom()) return budgetRefusal(this.now())
      text = 'Sorry, I could not come up with an answer. Try asking in another way.'
    }
    const { usage, costUsd, toolsUsed } = conv
    this.d.log.info('answered', {
      provider: this.d.provider.name,
      model: this.d.provider.model,
      input_tokens: usage.inputTokens,
      output_tokens: usage.outputTokens,
      tools: toolsUsed.map((t) => t.name),
    })
    return { kind: 'answer', text, toolsUsed, usage, costUsd, model: this.d.provider.model, provider: this.d.provider.name }
  }

  private async callTool(call: ToolCall, used: ToolUse[], stop: AbortSignal | undefined): Promise<{ id: string; name: string; content: string; isError: boolean }> {
    if (used.length >= this.d.settings.maxToolCalls) {
      used.push({ name: call.name, input: call.input, ok: false })
      return {
        id: call.id,
        name: call.name,
        content: 'Error: the tool call limit for this question is reached. Answer now with what you have.',
        isError: true,
      }
    }
    const entry: ToolUse = { name: call.name, input: call.input, ok: false }
    used.push(entry)
    const signal = within(this.d.settings.toolTimeoutMs, stop)
    const ctx: ToolContext = {
      signal,
      now: this.now,
      fetch: (url, init) =>
        this.fetchImpl(url, {
          ...init,
          signal,
          headers: { 'User-Agent': this.d.settings.userAgent, ...(init?.headers as Record<string, string> | undefined) },
        }),
    }
    const result = await runTool(this.d.tools, call, ctx)
    entry.ok = !result.isError
    // The error text can quote the question ("no place called ..."): the log
    // gets only the tool's name.
    if (result.isError) this.d.log.debug('tool_error', { tool: call.name })
    return result
  }
}

/** Ends after `ms`, or as soon as `stop` does. */
const within = (ms: number, stop: AbortSignal | undefined): AbortSignal => AbortSignal.any([AbortSignal.timeout(ms), ...(stop ? [stop] : [])])

/** A PDF that does not fit while shorter questions still may. */
function documentRefusal(now: Date, counted: boolean): Refusal {
  const text = counted
    ? "This PDF needs more than is left of today's budget. Try a shorter one, or ask again after midnight UTC."
    : 'I could not check how much of the budget this PDF needs, so I did not read it. Try again in a moment.'
  return { ...budgetRefusal(now), text }
}

function budgetRefusal(now: Date): Refusal {
  const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)
  return {
    kind: 'refused',
    reason: 'budget',
    retryMs: midnight - now.getTime(),
    text: 'I have used up today\'s budget for answers. It resets at midnight UTC; ask again then.',
  }
}

/**
 * A generous token estimate for the budget: Latin letters, digits and
 * punctuation at about 3 characters per token, every other character (CJK,
 * Cyrillic, Arabic, emoji ...) as a whole token, since tokenizers split
 * those much finer.
 */
export function estimateTokens(text: string): number {
  let latin = 0
  let other = 0
  for (const ch of text) {
    if ((ch.codePointAt(0) ?? 0) <= 0x24f) latin++
    else other++
  }
  return Math.ceil(latin / 3) + other
}

const IMAGE_TOKENS = 1600
/** A document (PDF) nobody counted can fill the context window. */
const DOCUMENT_TOKENS = 1_000_000
/** The provider's count is an estimate that can be off by a little. */
const COUNT_MARGIN = 1.05
/** Limit for counting, the upload of the file included. */
const COUNT_MS = 30_000

const hasDocument = (turns: Turn[]): boolean => turns.some((t) => t.role === 'user' && t.attachments?.some((a) => a.type === 'document'))

/** What one attachment may cost, for a prompt that was not counted. */
function attachmentTokens(a: MediaAttachment): number {
  return a.type === 'image' ? IMAGE_TOKENS : DOCUMENT_TOKENS
}

/** The prompt of the next call: counted as far as it was, the rest estimated. */
function promptTokens(conv: Conversation): number {
  const { counted, turns, fixedTokens } = conv
  return counted ? counted.tokens + turnsTokens(turns.slice(counted.turns)) : fixedTokens + turnsTokens(turns)
}

function turnsTokens(turns: Turn[]): number {
  let n = 0
  for (const t of turns) {
    if (t.role === 'tool') for (const r of t.results) n += estimateTokens(r.content)
    else n += estimateTokens(t.text)
    if (t.role === 'user' && t.attachments) for (const a of t.attachments) n += attachmentTokens(a)
    if (t.role === 'assistant') n += estimateTokens(JSON.stringify(t.toolCalls)) + (t.raw === undefined ? 0 : estimateTokens(JSON.stringify(t.raw)))
  }
  return n
}

/** A display name is user-controlled text: keep it short and on one line. */
function cleanName(name: string | undefined): string | undefined {
  if (!name) return undefined
  const s = name.replace(/[\p{C}\n\r]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 40)
  return s || undefined
}

/** Adds one call's usage to the running total of an answer. */
function addUsage(total: Usage, call: Usage): void {
  total.inputTokens += call.inputTokens
  total.outputTokens += call.outputTokens
  if (call.cacheReadTokens) total.cacheReadTokens = (total.cacheReadTokens ?? 0) + call.cacheReadTokens
  if (call.cacheWriteTokens) total.cacheWriteTokens = (total.cacheWriteTokens ?? 0) + call.cacheWriteTokens
}

/** HTTP statuses of a refused call that the provider does not bill: the
 * request was rejected or never started, so booking the worst case would
 * only empty the daily budget (a wrong key, rate limits, an outage). */
function isUnbilledStatus(status: number): boolean {
  if (status >= 400 && status < 500) return status !== 408
  return status === 500 || status === 502 || status === 503 || status === 529
}

/**
 * What a failed provider call counts against the budget: the usage its
 * response reported, nothing for a refusal that is known not to be billed, and
 * the worst case for anything else. A timeout, an abort, a dropped connection
 * and a gateway timeout (408, 504, 522, 524) leave it unknown whether the
 * provider worked on the request, so those keep the worst case.
 */
function billedOnError(err: unknown, worstCase: { inputTokens: number; outputTokens: number }): { inputTokens: number; outputTokens: number } {
  if (!(err instanceof ProviderError)) return worstCase
  if (err.usage && (err.usage.inputTokens > 0 || err.usage.outputTokens > 0)) return err.usage
  if (err.status !== undefined && isUnbilledStatus(err.status)) return { inputTokens: 0, outputTokens: 0 }
  return worstCase
}
