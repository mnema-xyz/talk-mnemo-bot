// Configuration: environment variables, optionally on top of a JSON file
// (MNEMO_CONFIG). Everything is validated at start; a mistake stops Mnemo
// with a message that names the variable. Secrets come only from the
// environment or from files (`*_FILE`), never from the config file.
import { readFileSync } from 'node:fs'
import { z } from 'zod'
import type { LongPromptPrice } from './engine/limits.ts'
import { isHttpUrl, isPrivateHost, isPrivateHttp } from './private-host.ts'
import { TOOL_NAMES } from './tools/index.ts'

const bool = z.union([z.boolean(), z.enum(['true', 'false', '1', '0', 'yes', 'no', 'on', 'off'])]).transform((v) =>
  typeof v === 'boolean' ? v : ['true', '1', 'yes', 'on'].includes(v),
)
const list = z.union([z.array(z.string()), z.string()]).transform((v) =>
  (Array.isArray(v) ? v : v.split(',')).map((s) => s.trim()).filter(Boolean),
)
const int = (min: number, max: number) => z.coerce.number().int().min(min).max(max)
const num = (min: number) => z.coerce.number().min(min)
const httpUrl = z
  .url({ protocol: /^https?$/, error: 'must be a URL that starts with http:// or https://' })
  .transform((u) => u.replace(/\/+$/, ''))

/** The settings, with their defaults. The README's reference table follows this. */
export const SettingsSchema = z.object({
  mnemaUrl: httpUrl.describe('Address of your Mnema Talk server, e.g. https://talk.example.org'),
  provider: z.enum(['anthropic', 'openai', 'openai-compatible', 'fake']).default('anthropic'),
  model: z.string().min(1).optional(),
  baseUrl: httpUrl.optional(),
  allowInsecureHttp: bool.default(false),
  anthropicEffort: z.enum(['low', 'medium', 'high']).default('low'),
  maxOutputTokens: int(256, 64000).default(4096),
  providerTimeoutMs: int(1000, 600000).default(60000),
  toolTimeoutMs: int(500, 120000).default(10000),
  maxToolCalls: int(0, 20).default(6),
  tools: list.pipe(z.array(z.enum(TOOL_NAMES))).default([...TOOL_NAMES]),
  searchProvider: z.enum(['brave', 'tavily']).optional(),
  sendDisplayName: bool.default(false),
  allowedChannels: list.default([]),
  adminUserIds: list.default([]),
  maxRegenerations: int(0, 10).default(2),
  replyInThread: bool.default(true),
  memberLimitPerMinute: int(0, 1000).default(5),
  channelLimitPerMinute: int(0, 10000).default(20),
  dailyTokenBudget: int(0, 1e12).default(1_000_000),
  dailyCostBudgetUsd: num(0).default(0),
  priceInputPerMTok: num(0).optional(),
  priceOutputPerMTok: num(0).optional(),
  threadMaxTurns: int(2, 100).default(12),
  threadMaxChars: int(1000, 200000).default(12000),
  threadTtlHours: int(1, 24 * 30).default(24),
  systemPrompt: z.string().min(1).max(20000).optional(),
  systemPromptFile: z.string().min(1).optional(),
  healthPort: int(0, 65535).default(8080),
  healthHost: z.string().default('127.0.0.1'),
  dataDir: z.string().min(1).default('data'),
  logLevel: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  vision: bool.default(true),
  attachments: z
    .object({
      enabled: bool.default(true),
      maxBytes: int(1, 10 * 1024 * 1024).default(10 * 1024 * 1024),
      askConsent: bool.default(true),
      providerName: z.string().optional(),
      local: bool.default(false),
    })
    .default({ enabled: true, maxBytes: 10 * 1024 * 1024, askConsent: true, local: false }),
})

/** Environment variable for each setting. */
export const ENV: Record<keyof z.input<typeof SettingsSchema>, string> = {
  mnemaUrl: 'MNEMA_URL',
  provider: 'MNEMO_PROVIDER',
  model: 'MNEMO_MODEL',
  baseUrl: 'MNEMO_BASE_URL',
  allowInsecureHttp: 'MNEMO_ALLOW_INSECURE_HTTP',
  anthropicEffort: 'MNEMO_ANTHROPIC_EFFORT',
  maxOutputTokens: 'MNEMO_MAX_OUTPUT_TOKENS',
  providerTimeoutMs: 'MNEMO_PROVIDER_TIMEOUT_MS',
  toolTimeoutMs: 'MNEMO_TOOL_TIMEOUT_MS',
  maxToolCalls: 'MNEMO_MAX_TOOL_CALLS',
  tools: 'MNEMO_TOOLS',
  searchProvider: 'MNEMO_SEARCH_PROVIDER',
  sendDisplayName: 'MNEMO_SEND_DISPLAY_NAME',
  allowedChannels: 'MNEMO_ALLOWED_CHANNELS',
  adminUserIds: 'MNEMO_ADMIN_USER_IDS',
  maxRegenerations: 'MNEMO_MAX_REGENERATIONS',
  replyInThread: 'MNEMO_REPLY_IN_THREAD',
  memberLimitPerMinute: 'MNEMO_MEMBER_LIMIT_PER_MINUTE',
  channelLimitPerMinute: 'MNEMO_CHANNEL_LIMIT_PER_MINUTE',
  dailyTokenBudget: 'MNEMO_DAILY_TOKEN_BUDGET',
  dailyCostBudgetUsd: 'MNEMO_DAILY_COST_BUDGET_USD',
  priceInputPerMTok: 'MNEMO_PRICE_INPUT_PER_MTOK',
  priceOutputPerMTok: 'MNEMO_PRICE_OUTPUT_PER_MTOK',
  threadMaxTurns: 'MNEMO_THREAD_MAX_TURNS',
  threadMaxChars: 'MNEMO_THREAD_MAX_CHARS',
  threadTtlHours: 'MNEMO_THREAD_TTL_HOURS',
  systemPrompt: 'MNEMO_SYSTEM_PROMPT',
  systemPromptFile: 'MNEMO_SYSTEM_PROMPT_FILE',
  healthPort: 'MNEMO_HEALTH_PORT',
  healthHost: 'MNEMO_HEALTH_HOST',
  dataDir: 'MNEMO_DATA_DIR',
  logLevel: 'MNEMO_LOG_LEVEL',
  vision: 'MNEMO_VISION',
  attachments: 'MNEMO_ATTACHMENTS',
}

/** Secrets: each from `NAME` or from the file named by `NAME_FILE`. */
export const SECRETS = {
  mnemaToken: 'MNEMA_TOKEN',
  apiKey: 'MNEMO_API_KEY',
  searchApiKey: 'MNEMO_SEARCH_API_KEY',
} as const

/** The default model per provider. Anthropic's is chosen for cost; the
 * others have no default because their model lists differ per account. */
export const DEFAULT_MODEL: Partial<Record<string, string>> = {
  anthropic: 'claude-haiku-5-5',
  fake: 'fake-model',
}

/** Known list prices in USD per million tokens, for the cost budget. Set
 * MNEMO_PRICE_* for any other model. */
export const KNOWN_PRICES: Partial<Record<string, { input: number; output: number; long?: LongPromptPrice }>> = {
  'claude-haiku-5-5': { input: 0.1, output: 0.5, long: { aboveTokens: 100_000, inputUsdPerMTok: 0.5, outputUsdPerMTok: 2.5 } },
  'claude-sonnet-5-5': { input: 2, output: 10 },
  'claude-opus-5-5': { input: 4, output: 20 },
}

export type Settings = z.infer<typeof SettingsSchema>

export interface Config extends Omit<Settings, 'model' | 'systemPromptFile' | 'priceInputPerMTok' | 'priceOutputPerMTok'> {
  model: string
  mnemaToken: string
  apiKey: string
  searchApiKey?: string | undefined
  priceInputPerMTok: number
  priceOutputPerMTok: number
  /** The model's price for long prompts, if it has one. */
  priceLongPrompt?: LongPromptPrice | undefined
}

export class ConfigError extends Error {
  readonly problems: string[]
  constructor(problems: string[]) {
    super(`Mnemo's configuration has ${problems.length} problem${problems.length === 1 ? '' : 's'}:\n${problems.map((p) => `  - ${p}`).join('\n')}`)
    this.name = 'ConfigError'
    this.problems = problems
  }
}

type Env = Record<string, string | undefined>

function readSecret(env: Env, name: string, problems: string[]): string | undefined {
  const direct = env[name]?.trim()
  const file = env[`${name}_FILE`]?.trim()
  if (direct && file) {
    problems.push(`${name} and ${name}_FILE are both set; use one`)
    return undefined
  }
  if (file) {
    try {
      const v = readFileSync(file, 'utf8').trim()
      if (!v) problems.push(`${name}_FILE points to an empty file`)
      return v || undefined
    } catch {
      problems.push(`${name}_FILE: cannot read ${file}`)
      return undefined
    }
  }
  return direct || undefined
}

function readFileConfig(path: string, problems: string[]): Record<string, unknown> {
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'))
  } catch (err) {
    problems.push(`MNEMO_CONFIG: cannot read ${path} as JSON (${err instanceof Error ? err.message : 'unknown error'})`)
    return {}
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    problems.push(`MNEMO_CONFIG: ${path} must hold a JSON object`)
    return {}
  }
  const obj: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (k === '$schema') continue
    if (k in ENV) {
      obj[k] = v
    } else if (/token|key|secret|password/i.test(k)) {
      // Not a setting, and named like one of the secrets: say where it goes.
      problems.push(`config file: "${k}" looks like a secret; secrets go in the environment (${Object.values(SECRETS).join(', ')}) or *_FILE`)
    } else {
      problems.push(`config file: unknown setting "${k}"`)
    }
  }
  return obj
}

/** The attachment env vars, each overriding its key of `attachments`. */
const ATTACHMENT_ENV = {
  enabled: 'MNEMO_ATTACHMENTS_ENABLED',
  maxBytes: 'MNEMO_ATTACHMENTS_MAX_BYTES',
  askConsent: 'MNEMO_ATTACHMENTS_ASK_CONSENT',
  providerName: 'MNEMO_ATTACHMENTS_PROVIDER_NAME',
  local: 'MNEMO_ATTACHMENTS_LOCAL',
} as const

/** The config file, then the environment on top of it. */
function mergedSettings(env: Env, problems: string[]): Record<string, unknown> {
  const merged: Record<string, unknown> = env.MNEMO_CONFIG ? readFileConfig(env.MNEMO_CONFIG, problems) : {}
  for (const [key, name] of Object.entries(ENV)) {
    const v = env[name]
    if (v !== undefined && v.trim() !== '') merged[key] = v.trim()
  }
  merged.attachments = attachmentSettings(merged.attachments, env, problems)
  return merged
}

/** `attachments` as an object (MNEMO_ATTACHMENTS may hold it as JSON), with
 * the single attachment variables on top. */
function attachmentSettings(raw: unknown, env: Env, problems: string[]): Record<string, unknown> {
  let att: Record<string, unknown> = {}
  if (typeof raw === 'string') {
    try {
      att = JSON.parse(raw) as Record<string, unknown>
    } catch {
      problems.push('MNEMO_ATTACHMENTS: must be valid JSON')
    }
  } else if (typeof raw === 'object' && raw !== null) {
    att = { ...(raw as Record<string, unknown>) }
  }
  for (const [key, name] of Object.entries(ATTACHMENT_ENV)) {
    const v = env[name]
    if (v !== undefined) att[key] = v.trim()
  }
  return att
}

function schemaProblems(error: z.ZodError, merged: Record<string, unknown>): string[] {
  return error.issues.map((issue) => {
    const key = String(issue.path[0] ?? '')
    const name = ENV[key as keyof typeof ENV] as string | undefined
    return `${name ?? key}: ${issue.code === 'invalid_type' && merged[key] === undefined ? 'is required' : issue.message}`
  })
}

/** Plain http:// sends the token or key unencrypted: it needs this opt-in unless the host is clearly private (see private-host.ts). */
function insecureHttpProblems(s: Settings, apiKey: string | undefined): string[] {
  if (s.allowInsecureHttp) return []
  const isInsecure = (u: string | undefined): boolean => isHttpUrl(u) && !isPrivateHost(new URL(u as string).hostname)
  const hint = 'use https://, or set MNEMO_ALLOW_INSECURE_HTTP=true if you trust this network (http:// is accepted without it only for private hosts: loopback, private IPs, single-label names such as a Docker service, and .local/.internal/.lan/.home.arpa)'
  const problems: string[] = []
  if (isInsecure(s.mnemaUrl)) problems.push(`MNEMA_URL: http:// to a public host sends the bot token unencrypted; ${hint}`)
  if (apiKey && isInsecure(s.baseUrl)) problems.push(`MNEMO_BASE_URL: http:// to a public host sends the API key unencrypted; ${hint}`)
  return problems
}

/** Startup warnings for plain http:// that is accepted only because the host is private. */
export function insecureHttpWarnings(c: Pick<Config, 'mnemaUrl' | 'baseUrl' | 'apiKey' | 'allowInsecureHttp'>): string[] {
  if (c.allowInsecureHttp) return []
  const warnings: string[] = []
  if (isPrivateHttp(c.mnemaUrl)) warnings.push('MNEMA_URL uses plain http:// to a private-network host: the bot token travels unencrypted; fine on a trusted network, use https:// otherwise')
  if (c.apiKey && isPrivateHttp(c.baseUrl)) warnings.push('MNEMO_BASE_URL uses plain http:// to a private-network host: the API key travels unencrypted; fine on a trusted network, use https:// otherwise')
  return warnings
}

/** Settings that only make sense together. */
function combinationProblems(s: Settings, model: string | undefined, apiKey: string | undefined, searchApiKey: string | undefined): string[] {
  const problems: string[] = insecureHttpProblems(s, apiKey)
  if (!model) problems.push(`MNEMO_MODEL is required for the ${s.provider} provider`)
  if ((s.provider === 'anthropic' || s.provider === 'openai') && !apiKey) {
    problems.push(`MNEMO_API_KEY (or MNEMO_API_KEY_FILE) is required for the ${s.provider} provider`)
  }
  if (s.provider === 'openai-compatible' && !s.baseUrl) {
    problems.push('MNEMO_BASE_URL is required for openai-compatible, e.g. http://localhost:11434/v1 for Ollama')
  }
  if (s.searchProvider && !searchApiKey) problems.push('MNEMO_SEARCH_PROVIDER is set but MNEMO_SEARCH_API_KEY is missing')
  if (searchApiKey && !s.searchProvider) problems.push('MNEMO_SEARCH_API_KEY is set; also set MNEMO_SEARCH_PROVIDER to brave or tavily')
  if (s.systemPrompt && s.systemPromptFile) problems.push('MNEMO_SYSTEM_PROMPT and MNEMO_SYSTEM_PROMPT_FILE are both set; use one')
  return problems
}

function systemPromptOf(s: Settings, problems: string[]): string | undefined {
  if (!s.systemPromptFile) return s.systemPrompt
  try {
    const prompt = readFileSync(s.systemPromptFile, 'utf8').trim()
    if (!prompt) problems.push('MNEMO_SYSTEM_PROMPT_FILE points to an empty file')
    return prompt
  } catch {
    problems.push(`MNEMO_SYSTEM_PROMPT_FILE: cannot read ${s.systemPromptFile}`)
    return s.systemPrompt
  }
}

/** The configured prices, else the known ones for the model, else 0. A
 * configured price holds for prompts of every length. */
function pricesOf(s: Settings, model: string | undefined, problems: string[]): Pick<Config, 'priceInputPerMTok' | 'priceOutputPerMTok' | 'priceLongPrompt'> {
  const known = model ? KNOWN_PRICES[model] : undefined
  // A price that is missing would count as free; one side set to 0 is meant.
  const prices = [s.priceInputPerMTok ?? known?.input, s.priceOutputPerMTok ?? known?.output]
  const [priceInputPerMTok = 0, priceOutputPerMTok = 0] = prices
  if (s.dailyCostBudgetUsd > 0 && (prices.includes(undefined) || priceInputPerMTok + priceOutputPerMTok === 0)) {
    problems.push(`MNEMO_DAILY_COST_BUDGET_USD needs prices: set MNEMO_PRICE_INPUT_PER_MTOK and MNEMO_PRICE_OUTPUT_PER_MTOK for ${model ?? 'the model'}`)
  }
  const configured = s.priceInputPerMTok !== undefined || s.priceOutputPerMTok !== undefined
  return { priceInputPerMTok, priceOutputPerMTok, priceLongPrompt: configured ? undefined : known?.long }
}

/** Reads and checks the configuration. Throws ConfigError listing every problem. */
export function loadConfig(env: Env = process.env): Config {
  const problems: string[] = []
  const merged = mergedSettings(env, problems)
  const parsed = SettingsSchema.safeParse(merged)
  if (!parsed.success) problems.push(...schemaProblems(parsed.error, merged))

  const mnemaToken = readSecret(env, SECRETS.mnemaToken, problems)
  const apiKey = readSecret(env, SECRETS.apiKey, problems)
  const searchApiKey = readSecret(env, SECRETS.searchApiKey, problems)
  if (!mnemaToken) problems.push('MNEMA_TOKEN (or MNEMA_TOKEN_FILE) is required: the bot token from Admin area > Bots')

  if (!parsed.success) throw new ConfigError(problems)
  const s = parsed.data
  const model = s.model ?? DEFAULT_MODEL[s.provider]
  problems.push(...combinationProblems(s, model, apiKey, searchApiKey))
  const systemPrompt = systemPromptOf(s, problems)
  const prices = pricesOf(s, model, problems)

  if (problems.length > 0) throw new ConfigError(problems)
  const { systemPromptFile, ...rest } = s
  return {
    ...rest,
    ...(systemPrompt ? { systemPrompt } : {}),
    model: model as string,
    mnemaToken: mnemaToken as string,
    apiKey: apiKey ?? '',
    searchApiKey,
    ...prices,
  }
}
