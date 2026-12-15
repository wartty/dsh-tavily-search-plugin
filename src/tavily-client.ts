/**
 * Shared Tavily HTTP transport for this plugin's native tools.
 *
 * One place owns the four things every tool call needs and no tool should
 * restate: the bearer key resolution, the bounded wall clock, the redirect
 * policy that keeps the token off a redirect target, and the failure vocabulary
 * (`TAVILY_*` codes on a `HarnessError`, which is what lets a tool result keep a
 * machine-routable code instead of a sentence).
 *
 * The search provider keeps its own `fetch` call: it reports through the web
 * seam's `WebError` vocabulary, not the tool one.
 * @module dsh-tavily-search-plugin/tavily-client
 */

import { HarnessError } from '@deepseek-ai/dsh-error'
import packageJson from '../package.json' with { type: 'json' }
import type { TavilyExtractDepth, TavilyExtractFormat } from './shared.ts'

/** Attribution header sent on every request (version derived from the manifest). */
export const USER_AGENT = `deepseek-harness-tavily/${packageJson.version}`

/** Stable failure codes this plugin raises from a tool body. */
export type TavilyToolErrorCode =
  | 'TAVILY_KEY_MISSING'
  | 'TAVILY_TOOLS_DISABLED'
  | 'TAVILY_TIMEOUT'
  | 'TAVILY_REQUEST_FAILED'
  | 'TAVILY_HTTP_ERROR'
  | 'TAVILY_INVALID_RESPONSE'

/**
 * One tool-side Tavily failure.
 *
 * The code is the contract (`route on this, never by parsing message`); the
 * message stays a human sentence that a tool result renders verbatim.
 */
export class TavilyToolError extends HarnessError {
  /**
   * @param message - human-readable sentence for the tool result.
   * @param code - stable failure class.
   * @param options - standard error options, for `cause` chaining.
   */
  constructor(message: string, code: TavilyToolErrorCode, options?: ErrorOptions) {
    super(message, code, options)
  }
}

/** The config projection one tool call reads, snapshotted once at call entry. */
export interface TavilyToolSettings {
  /** Endpoint base; the endpoint path is appended. */
  baseURL: string
  /** Literal key from the config, when one was set. */
  apiKey?: string
  /** Credential reference resolved when no literal is set. */
  apiKeyEnv: string
  /** The operator switch for this plugin's native tools. */
  toolsEnabled: boolean
  /** Default `/extract` and `/crawl` extraction depth. */
  extractDepth: TavilyExtractDepth
  /** Default extracted-content format. */
  extractFormat: TavilyExtractFormat
  /** Wall-clock budget for one call, in seconds. */
  timeoutSeconds: number
  /** Per-item content cap, in characters. */
  contentMaxChars: number
  /** `/crawl` page budget. */
  crawlLimit: number
  /** `/crawl` depth. */
  crawlMaxDepth: number
  /** `/crawl` breadth. */
  crawlMaxBreadth: number
  /** `/map` page budget. */
  mapLimit: number
}

/** What a tool body uses to run one request. */
export interface TavilyToolRuntime {
  /** The config snapshot for this call (read fresh, so a settings edit applies). */
  settings(): TavilyToolSettings
  /**
   * POST one JSON body to `{baseURL}{path}` and return the decoded response.
   * Resolves the credential, bounds the call, and maps every failure onto
   * {@link TavilyToolError}; a caller cancellation propagates unchanged.
   * @param path - endpoint path, e.g. `/extract`.
   * @param body - JSON body.
   * @param settings - the snapshot the body was built from.
   * @param signal - caller cancellation.
   * @returns the decoded JSON body, unvalidated.
   */
  post(path: string, body: unknown, settings: TavilyToolSettings, signal?: AbortSignal): Promise<unknown>
}

/** How the runtime reaches the credential seam and this plugin's config. */
export interface TavilyToolRuntimeDeps {
  /** Read the config for the call about to run. */
  settings(): TavilyToolSettings
  /** Resolve the bearer key (credential seam, then launch environment). */
  apiKey(): Promise<string | undefined>
}

/** True for the value a `fetch` abort throws in Node and in browsers. */
function isAbortError(error: unknown): boolean {
  return error instanceof DOMException
    ? error.name === 'AbortError'
    : error instanceof Error && error.name === 'AbortError'
}

/**
 * Read the most specific message Tavily's error body offers.
 * @param response - a non-2xx response.
 * @returns the detail sentence, or the status line when the body is unreadable.
 */
async function readErrorDetail(response: Response): Promise<string> {
  const fallback = `Tavily API error (HTTP ${response.status})`
  try {
    const parsed = await response.json() as { detail?: unknown; error?: unknown; message?: unknown }
    const detail = parsed.detail ?? parsed.error ?? parsed.message
    return typeof detail === 'string' && detail.length > 0 ? detail : fallback
  } catch {
    return fallback
  }
}

/**
 * Build the tool runtime over the credential seam.
 * @param deps - config reader and credential resolver for this activation.
 * @returns the runtime the tool definitions call through.
 */
export function createToolRuntime(deps: TavilyToolRuntimeDeps): TavilyToolRuntime {
  return {
    settings: deps.settings,
    async post(path, body, settings, signal) {
      const apiKey = settings.apiKey !== undefined && settings.apiKey.length > 0
        ? settings.apiKey
        : await deps.apiKey()
      if (apiKey === undefined || apiKey.length === 0) {
        throw new TavilyToolError(
          `Tavily API key is not configured (reference ${settings.apiKeyEnv}); set it in the plugin settings or the credentials file.`,
          'TAVILY_KEY_MISSING',
        )
      }

      // Bound the call locally as well as asking Tavily to bound its own work: a
      // connection that never answers must not hold a model step open. A caller
      // cancellation and the local budget both abort this controller, and the
      // `timedOut` flag is what tells the two apart afterwards.
      const controller = new AbortController()
      let timedOut = false
      const budgetMs = Math.max(1, settings.timeoutSeconds) * 1000
      const timer = setTimeout(() => {
        timedOut = true
        controller.abort()
      }, budgetMs)
      const forwardAbort = (): void => controller.abort()
      if (signal !== undefined) {
        if (signal.aborted) controller.abort()
        else signal.addEventListener('abort', forwardAbort, { once: true })
      }

      try {
        const response = await fetch(`${settings.baseURL}${path}`, {
          method: 'POST',
          // The bearer token must never be replayed to a redirect target.
          redirect: 'error',
          headers: {
            'authorization': `Bearer ${apiKey}`,
            'content-type': 'application/json',
            'accept': 'application/json',
            'user-agent': USER_AGENT,
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        })
        if (!response.ok) {
          throw new TavilyToolError(await readErrorDetail(response), 'TAVILY_HTTP_ERROR')
        }
        try {
          return await response.json() as unknown
        } catch (error) {
          if (isAbortError(error)) throw error
          throw new TavilyToolError(
            'Tavily returned a response body that is not JSON.',
            'TAVILY_INVALID_RESPONSE',
            { cause: error },
          )
        }
      } catch (error) {
        if (timedOut) {
          throw new TavilyToolError(
            `Tavily did not answer within ${settings.timeoutSeconds}s.`,
            'TAVILY_TIMEOUT',
          )
        }
        // A caller cancellation stays an AbortError: the registry records it as
        // ABORTED, and wrapping it would disguise a cancellation as a failure.
        if (isAbortError(error) || signal?.aborted === true) throw error
        if (error instanceof TavilyToolError) throw error
        throw new TavilyToolError(
          `Tavily request to ${path} failed: ${String(error)}`,
          'TAVILY_REQUEST_FAILED',
          { cause: error },
        )
      } finally {
        clearTimeout(timer)
        if (signal !== undefined) signal.removeEventListener('abort', forwardAbort)
      }
    },
  }
}

/**
 * Refuse a call while the operator switch is off.
 * @param settings - the snapshot for this call.
 * @throws {TavilyToolError} `TAVILY_TOOLS_DISABLED` when the switch is off.
 */
export function assertToolsEnabled(settings: TavilyToolSettings): void {
  if (settings.toolsEnabled) return
  throw new TavilyToolError(
    'Tavily extraction tools are disabled in the plugin settings (toolsEnabled: false).',
    'TAVILY_TOOLS_DISABLED',
  )
}

/**
 * Cap one extracted body at the configured character budget.
 * @param value - the provider's content.
 * @param maxChars - configured cap, ellipsis included.
 * @returns the capped text and whether anything was cut.
 */
export function capContent(value: string, maxChars: number): { content: string; truncated: boolean } {
  if (value.length <= maxChars) return { content: value, truncated: false }
  return { content: `${value.slice(0, Math.max(0, maxChars - 1))}…`, truncated: true }
}
