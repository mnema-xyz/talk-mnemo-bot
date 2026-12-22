// What a tool is. To add your own, write one file that exports a `Tool`
// and list it in tools/index.ts (README: "Writing your own tool").
import type { z } from 'zod'

export interface ToolContext {
  /** Use this instead of the global fetch: tests replace it, and it carries
   * Mnemo's User-Agent and the per-question timeout. */
  fetch: (url: string, init?: RequestInit) => Promise<Response>
  /** The current time; tests pin it. */
  now: () => Date
  signal: AbortSignal
}

export interface Tool<S extends z.ZodType = z.ZodType> {
  /** Letters, digits and underscores; what the model calls. */
  name: string
  /** Tells the model when to use the tool. Be concrete, it reads this. */
  description: string
  /** The input, validated before `run` sees it. */
  input: S
  /** Returns text (often JSON) for the model. Throw `ToolError` for a
   * failure the model should hear about. */
  run(input: z.infer<S>, ctx: ToolContext): Promise<string>
}

/** A failure that is reported to the model as the tool's result. */
export class ToolError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ToolError'
  }
}

/** Helper that keeps the input type when defining a tool. */
export function defineTool<S extends z.ZodType>(t: Tool<S>): Tool<S> {
  return t
}

/** A tool answer is read up to this many bytes. */
const MAX_BODY_BYTES = 2_000_000

/** Fetches JSON and turns HTTP failures into a ToolError. */
export async function getJson(ctx: ToolContext, url: string, init?: RequestInit): Promise<unknown> {
  const res = await ctx.fetch(url, init)
  const host = new URL(url).host
  if (res.status === 429) throw new ToolError(`${host} is rate limiting requests or its quota is used up; try again later`)
  if (!res.ok) throw new ToolError(`${host} answered ${res.status}`)
  const text = await readCapped(res, MAX_BODY_BYTES)
  if (text === undefined) throw new ToolError(`${host} sent an answer that is too large`)
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new ToolError(`${host} did not send JSON`)
  }
}

/** The body as text, or undefined when it is longer than `max` bytes. The size
 * is checked while reading, so a huge or endless answer is cut off, not held. */
async function readCapped(res: Response, max: number): Promise<string | undefined> {
  const declared = Number(res.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > max) {
    await res.body?.cancel().catch(() => undefined)
    return undefined
  }
  if (!res.body) return await res.text()
  const reader: ReadableStreamDefaultReader<Uint8Array> = res.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > max) {
        await reader.cancel().catch(() => undefined)
        return undefined
      }
      text += decoder.decode(value, { stream: true })
    }
  } finally {
    reader.releaseLock()
  }
  return text + decoder.decode()
}
