// Guards against runaway use: sliding-window rate limits per member and
// per channel, and a daily token and cost budget.
import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Usage } from '../providers/types.ts'

/** At most `max` hits per `windowMs` for each key. */
export class RateLimiter {
  private readonly hits = new Map<string, number[]>()
  private readonly max: number
  private readonly windowMs: number
  private readonly now: () => number
  constructor(max: number, windowMs: number, now: () => number = Date.now) {
    this.max = max
    this.windowMs = windowMs
    this.now = now
  }

  /** Records a hit if allowed. Returns 0 when allowed, else the ms to wait. */
  take(key: string): number {
    if (this.max <= 0) return 0
    const t = this.now()
    const recent = (this.hits.get(key) ?? []).filter((h) => t - h < this.windowMs)
    if (recent.length >= this.max) {
      this.hits.set(key, recent)
      return this.windowMs - (t - (recent[0] ?? t))
    }
    recent.push(t)
    this.hits.set(key, recent)
    if (this.hits.size > 10_000) this.sweep(t)
    return 0
  }

  private sweep(t: number): void {
    for (const [k, v] of this.hits) if (v.every((h) => t - h >= this.windowMs)) this.hits.delete(k)
  }
}

/** Remembers that something was said to a key, for a while: a refusal is
 * posted once per member and window, not once per message. */
export class OncePerWindow {
  private readonly until = new Map<string, number>()
  private readonly now: () => number
  constructor(now: () => number = Date.now) {
    this.now = now
  }

  /** True the first time for `key` within `windowMs`. */
  first(key: string, windowMs: number): boolean {
    const t = this.now()
    if ((this.until.get(key) ?? 0) > t) return false
    this.until.set(key, t + windowMs)
    if (this.until.size > 10_000) for (const [k, u] of this.until) if (u <= t) this.until.delete(k)
    return true
  }
}

/** Prompt cache prices as multiples of the input price (5-minute cache):
 * a read costs a tenth, a write a quarter more. Models with cheaper reads
 * are charged a little too much, never too little. */
export const CACHE_READ_FACTOR = 0.1
export const CACHE_WRITE_FACTOR = 1.25

/** What a call costs once its prompt is longer than `aboveTokens`: every
 * token of that call, cached and output ones included, has this price. */
export interface LongPromptPrice {
  aboveTokens: number
  inputUsdPerMTok: number
  outputUsdPerMTok: number
}

export interface BudgetSettings {
  /** Tokens (input + output) per UTC day, cached prompt tokens included:
   * a token read from the cache still went through the model, so the token
   * budget measures volume, and the cost budget measures money. 0 means no
   * token limit. */
  dailyTokens: number
  /** US dollars per UTC day; 0 means no cost limit. Needs prices. */
  dailyCostUsd: number
  /** Price per million input and output tokens, for the cost limit and logs. */
  inputUsdPerMTok: number
  outputUsdPerMTok: number
  longPrompt?: LongPromptPrice | undefined
  /** Where the day's usage survives a restart; none keeps it in memory. */
  stateFile?: string | undefined
}

interface DayUsage {
  day: string
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  /** Added up call by call: the price can depend on the length of a prompt. */
  costUsd: number
}

const emptyDay = (day: string): DayUsage => ({ day, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 })

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)

function costAt(price: { inputUsdPerMTok: number; outputUsdPerMTok: number }, u: Usage): number {
  const read = Math.min(u.cacheReadTokens ?? 0, u.inputTokens)
  const write = Math.min(u.cacheWriteTokens ?? 0, u.inputTokens - read)
  const plain = u.inputTokens - read - write
  const input = (plain + read * CACHE_READ_FACTOR + write * CACHE_WRITE_FACTOR) * price.inputUsdPerMTok
  return (input + u.outputTokens * price.outputUsdPerMTok) / 1_000_000
}

/** A call's estimated usage, held until the call reports what it used. */
export interface Reservation {
  /** Replaces the estimate with the real usage; later calls are ignored. */
  settle(actual: Usage): void
}

/**
 * The day's spend, reset at midnight UTC. Before each provider call the
 * engine reserves the call's estimated usage; a call that would not fit next
 * to the spent and the reserved tokens is not made, so questions running at
 * the same time cannot overshoot together.
 */
export class Budget {
  private usage: DayUsage
  private reserved = { tokens: 0, costUsd: 0 }
  private readonly s: BudgetSettings
  private readonly now: () => Date
  constructor(s: BudgetSettings, now: () => Date = () => new Date()) {
    this.s = s
    this.now = now
    this.usage = this.load() ?? emptyDay(this.today())
  }

  private today(): string {
    return this.now().toISOString().slice(0, 10)
  }

  private current(): DayUsage {
    const day = this.today()
    if (this.usage.day !== day) this.usage = emptyDay(day)
    return this.usage
  }

  /** The price of one call. `inputTokens` includes the cached ones; reads and
   * writes are priced at their factor, the rest at the input price. */
  costUsd(u: Usage): number {
    const long = this.s.longPrompt
    return costAt(long && u.inputTokens > long.aboveTokens ? long : this.s, u)
  }

  /** False when neither tokens nor dollars are limited. */
  get limited(): boolean {
    return this.s.dailyTokens > 0 || this.s.dailyCostUsd > 0
  }

  /** True while anything is left (spent and reserved below the limits). */
  hasRoom(): boolean {
    return this.fits(0, 0, false)
  }

  /** Reserves an estimate, or answers undefined when it does not fit. */
  reserve(estimate: Usage): Reservation | undefined {
    const tokens = estimate.inputTokens + estimate.outputTokens
    const costUsd = this.costUsd(estimate)
    if (!this.fits(tokens, costUsd, true)) return undefined
    this.reserved.tokens += tokens
    this.reserved.costUsd += costUsd
    let open = true
    return {
      settle: (actual: Usage) => {
        if (!open) return
        open = false
        this.reserved.tokens -= tokens
        this.reserved.costUsd -= costUsd
        this.add(actual)
      },
    }
  }

  private fits(tokens: number, costUsd: number, inclusive: boolean): boolean {
    const u = this.current()
    const allTokens = u.inputTokens + u.outputTokens + this.reserved.tokens + tokens
    // Sums of small amounts are not exact: a rounding error decides nothing.
    const allCost = Number((u.costUsd + this.reserved.costUsd + costUsd).toFixed(9))
    const over = (used: number, limit: number) => (inclusive ? used > limit : used >= limit)
    if (this.s.dailyTokens > 0 && over(allTokens, this.s.dailyTokens)) return false
    if (this.s.dailyCostUsd > 0 && over(allCost, this.s.dailyCostUsd)) return false
    return true
  }

  add(usage: Usage): void {
    const u = this.current()
    u.inputTokens += usage.inputTokens
    u.outputTokens += usage.outputTokens
    u.cacheReadTokens += usage.cacheReadTokens ?? 0
    u.cacheWriteTokens += usage.cacheWriteTokens ?? 0
    u.costUsd += this.costUsd(usage)
    this.save()
  }

  snapshot(): DayUsage {
    return { ...this.current() }
  }

  private load(): DayUsage | undefined {
    if (!this.s.stateFile) return undefined
    try {
      const v = JSON.parse(readFileSync(this.s.stateFile, 'utf8')) as Partial<DayUsage>
      if (v.day === this.today() && typeof v.inputTokens === 'number' && typeof v.outputTokens === 'number') {
        // A file from before the cache counters has none: they start at zero.
        const u = { day: v.day, inputTokens: v.inputTokens, outputTokens: v.outputTokens, cacheReadTokens: num(v.cacheReadTokens), cacheWriteTokens: num(v.cacheWriteTokens) }
        // One from before the cost was added up is priced by its sums.
        return { ...u, costUsd: typeof v.costUsd === 'number' ? num(v.costUsd) : costAt(this.s, u) }
      }
    } catch {
      // No file yet, or unreadable: start the day at zero.
    }
    return undefined
  }

  private save(): void {
    if (!this.s.stateFile) return
    try {
      mkdirSync(dirname(this.s.stateFile), { recursive: true })
      const tmp = `${this.s.stateFile}.tmp`
      writeFileSync(tmp, JSON.stringify(this.usage))
      renameSync(tmp, this.s.stateFile)
    } catch {
      // Losing the counter on a full disk is better than failing the answer.
    }
  }
}
