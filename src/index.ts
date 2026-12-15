/**
 * dsh-tavily-search-plugin — host half.
 *
 * Registers a Tavily-backed `WebSearchProvider` with `ctx.web` so the harness's
 * built-in `web_search` tool (via `@deepseek-ai/dsh-tool-web`) searches the web
 * through Tavily instead of DeepSeek's paid search.
 *
 * This is a standalone, out-of-tree Cordis plugin — it is NOT part of the
 * DeepSeek Harness checkout and modifies no Harness source file. It plugs into
 * the public seam exactly like the in-box `@deepseek-ai/dsh-web-search-exa`
 * provider: it registers INTO the web seam's provider registry and never owns
 * the `ctx.web` key.
 *
 * Endpoint: `POST {baseURL}/search` (default https://api.tavily.com)
 * Auth:     `Authorization: Bearer <api key>`
 *
 * The browser half (`src/client/`) contributes the settings card on the
 * Settings → Plugins page; this file installs the settings namespace it edits.
 * Every fact the two halves share lives in `./shared.ts`.
 */

import { WebError } from '@deepseek-ai/dsh-web'
import type { Context, Volatile } from '@deepseek-ai/cordis'
import type { WebSearchProvider, WebSearchRequest, WebSearchResult, WebSearchSource } from '@deepseek-ai/dsh-web'
import z from '@deepseek-ai/schemastery'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { launchEnvironmentOf } from '@deepseek-ai/dsh-launch-environment'
import { TAVILY_PROVIDER_ID } from './shared.ts'
import { TAVILY_API_KEY_ENV, TAVILY_SEARCH_DEPTHS, TAVILY_SETTINGS_NAMESPACE } from './shared.ts'
import { TAVILY_EXTRACT_DEPTHS, TAVILY_EXTRACT_FORMATS, TAVILY_TOPICS, TAVILY_TIME_RANGES } from './shared.ts'
import {
  TAVILY_DEFAULT_CRAWL_LIMIT,
  TAVILY_DEFAULT_CRAWL_MAX_BREADTH,
  TAVILY_DEFAULT_CRAWL_MAX_DEPTH,
  TAVILY_DEFAULT_EXTRACT_DEPTH,
  TAVILY_DEFAULT_EXTRACT_FORMAT,
  TAVILY_DEFAULT_MAP_LIMIT,
  TAVILY_DEFAULT_TOOL_CONTENT_MAX_CHARS,
  TAVILY_DEFAULT_TOOL_TIMEOUT_SECONDS,
  TAVILY_MAX_BREADTH,
  TAVILY_MAX_CRAWL_LIMIT,
  TAVILY_MAX_DEPTH,
  TAVILY_MAX_MAP_LIMIT,
} from './shared.ts'
import type {
  TavilyExtractDepth,
  TavilyExtractFormat,
  TavilySearchDepth,
  TavilyTimeRange,
  TavilyTopic,
} from './shared.ts'
import { USER_AGENT, createToolRuntime } from './tavily-client.ts'
import { RetryWithNextKey, TavilyKeyPool, isRetryableKeyStatus, withKeyRotation } from './key-pool.ts'
import type { TavilyToolSettings } from './tavily-client.ts'
import { defineExtractTool } from './tools/extract.ts'
import { defineMapTool } from './tools/map.ts'
import { defineCrawlTool } from './tools/crawl.ts'

/** Cordis plugin name used by loader diagnostics and the settings namespace. */
export const name = 'web-search-tavily'

/**
 * The two services this plugin needs: the web seam it registers its search
 * provider into, and the tool registry it declares its native tools in.
 */
export const inject = ['web', 'tools']

// The vocabulary lives in `./shared.ts` so the browser half renders exactly the
// values this half validates; re-exported here because the package root is where
// the README and consumers read it from.
export { TAVILY_API_KEY_ENV, TAVILY_PROVIDER_ID, TAVILY_TOOL_NAMES } from './shared.ts'
export { TAVILY_SEARCH_DEPTHS, TAVILY_SETTINGS_NAMESPACE, TAVILY_TOPICS, TAVILY_TIME_RANGES } from './shared.ts'
export { TAVILY_EXTRACT_DEPTHS, TAVILY_EXTRACT_FORMATS } from './shared.ts'
export type {
  TavilyExtractDepth,
  TavilyExtractFormat,
  TavilySearchDepth,
  TavilyTimeRange,
  TavilyToolName,
  TavilyTopic,
} from './shared.ts'
// The tool modules are built into this entry, so their pure helpers are
// re-exported for the smoke test (bodies, response mapping, rendering) exactly
// like the search helpers below.
export {
  assertExtractArgs,
  buildExtractBody,
  extractPresentationMeta,
  renderExtract,
  toExtractValue,
} from './tools/extract.ts'
export {
  assertMapArgs,
  buildMapBody,
  mapPresentationMeta,
  renderMap,
  toMapValue,
} from './tools/map.ts'
export {
  assertCrawlArgs,
  buildCrawlBody,
  crawlPresentationMeta,
  renderCrawl,
  toCrawlValue,
} from './tools/crawl.ts'
export { assertToolsEnabled, capContent, createToolRuntime, TavilyToolError, USER_AGENT } from './tavily-client.ts'
export { RetryWithNextKey, TavilyKeyPool, isRetryableKeyStatus, withKeyRotation } from './key-pool.ts'
export type { KeyPoolSource, PooledKey, RotationPlan } from './key-pool.ts'
export type { TavilyToolErrorCode, TavilyToolRuntime, TavilyToolRuntimeDeps, TavilyToolSettings } from './tavily-client.ts'
export { defineCrawlTool } from './tools/crawl.ts'
export { defineExtractTool } from './tools/extract.ts'
export { defineMapTool } from './tools/map.ts'

/**
 * Default Tavily search endpoint. `/search` is appended to it, so a deployment
 * pointing at a proxy states only the proxy base.
 */
export const TAVILY_DEFAULT_BASE_URL = 'https://api.tavily.com'

/**
 * Default search depth. `advanced` returns higher-relevance, multi-snippet
 * content (2 credits/req); the cheaper `basic`/`fast`/`ultra-fast` (1 credit)
 * are one card toggle away.
 */
export const TAVILY_DEFAULT_SEARCH_DEPTH: TavilySearchDepth = 'advanced'

/**
 * Default for also asking Tavily to generate a natural-language answer.
 * `false`: that answer reads like a stray extra "result" beside the rendered
 * `Sources:` list — sources-only by default, enable per deployment when the
 * summary is genuinely wanted.
 */
export const TAVILY_DEFAULT_INCLUDE_ANSWER = false

/** Default result count when neither the caller nor the section names one. */
export const TAVILY_DEFAULT_MAX_RESULTS = 7

/** Default content chunks retrieved per source; `1` keeps snippets short and focused. */
export const TAVILY_DEFAULT_CHUNKS_PER_SOURCE = 1

/**
 * Default `topic`. `'general'` is the broad-relevance mode suited to technical
 * and long-tail queries; `'news'` favours real-time headlines and `'finance'`
 * market data.
 */
export const TAVILY_DEFAULT_TOPIC: TavilyTopic = 'general'

/**
 * Default `days` window. `0` means "no window" — the sensible default for
 * `topic: 'general'`, so older reference pages are not filtered out. Only
 * effective under `topic: 'news'`; `timeRange` wins when set.
 */
export const TAVILY_DEFAULT_DAYS = 0

/**
 * Default snippet cap in characters, ellipsis included. One Tavily `content`
 * block can be a whole page extract; the cap is what keeps a search from
 * flooding the model context, and deployments with a different context budget
 * change it from the card.
 */
export const TAVILY_DEFAULT_SNIPPET_MAX_CHARS = 600

/** Maximum `maxResults` Tavily accepts (search API hard ceiling, not a policy). */
const TAVILY_MAX_RESULTS_CEILING = 20

/** `YYYY-MM-DD` shape for Tavily's `start_date` / `end_date`. */
const YYYY_MM_DD = /^\d{4}-\d{2}-\d{2}$/

/** Grammar the credential seam accepts for a reference name. */
const POSIX_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/

/**
 * Plugin config. Every field is a **Volatile reference**: DSH 0.2.0 projects
 * exactly the volatile fields into the plugin's configuration form (plain fields
 * are excluded from it), and a committed edit updates these references in place
 * through `loader/volatile-update` WITHOUT re-running `apply` — so an operation
 * reads `.get()` when it starts instead of capturing a value (cookbook: live
 * configuration forms).
 * @typedef {Object} Config
 * @property {string} [apiKey] Literal Tavily API key; prefer `apiKeyEnv`.
 * @property {string} [apiKeyEnv] Credential reference; defaults to `TAVILY_API_KEY`.
 * @property {string[]} [apiKeyEnvs] Credential references to rotate round-robin; when non-empty it wins over `apiKeyEnv`.
 * @property {string} [baseURL] Endpoint base; `/search` is appended.
 * @property {'basic'|'advanced'|'fast'|'ultra-fast'} [searchDepth] Tavily search depth; default `'advanced'`.
 * @property {number} [maxResults] Result count to request (1–20); default `7`.
 * @property {boolean} [includeAnswer] Ask Tavily to also return a generated answer; default `false`.
 * @property {'general'|'news'|'finance'} [topic] Result category; default `'general'`.
 * @property {number} [days] Legacy "last N days" window (0 disables); superseded by `timeRange`.
 * @property {'day'|'week'|'month'|'year'|'d'|'w'|'m'|'y'} [timeRange] Current time-window form; wins over `days`.
 * @property {string} [startDate] Only sources after this `YYYY-MM-DD` date.
 * @property {string} [endDate] Only sources before this `YYYY-MM-DD` date.
 * @property {string[]} [includeDomains] Domains to restrict results INTO.
 * @property {string[]} [excludeDomains] Domains to exclude from results.
 * @property {number} [chunksPerSource] Content chunks per source (1–3); default `1`.
 * @property {number} [snippetMaxChars] Cap on one source's rendered snippet; default `600`.
 * @property {boolean} [toolsEnabled] Master switch for the native extraction tools; default `true`.
 * @property {'basic'|'advanced'} [extractDepth] Extraction depth for extract and crawl; default `'basic'`.
 * @property {'markdown'|'text'} [extractFormat] Extracted-content format; default `'markdown'`.
 * @property {number} [timeoutSeconds] Wall-clock budget for one tool call (5–300); default `120`.
 * @property {number} [contentMaxChars] Per-page content cap for extract and crawl; default `20000`.
 * @property {number} [crawlLimit] Pages a crawl may process (1–100); default `20`.
 * @property {number} [crawlMaxDepth] Crawl and map depth (1–5); default `2`.
 * @property {number} [crawlMaxBreadth] Crawl and map breadth (1–500); default `20`.
 * @property {number} [mapLimit] URLs a map may process (1–500); default `50`.
 */
export interface Config {
  apiKey: Volatile<string | undefined>
  apiKeyEnv: Volatile<string>
  apiKeyEnvs: Volatile<string[]>
  baseURL: Volatile<string>
  searchDepth: Volatile<TavilySearchDepth>
  maxResults: Volatile<number>
  includeAnswer: Volatile<boolean>
  topic: Volatile<TavilyTopic>
  days: Volatile<number>
  timeRange: Volatile<TavilyTimeRange | undefined>
  startDate: Volatile<string | undefined>
  endDate: Volatile<string | undefined>
  includeDomains: Volatile<string[]>
  excludeDomains: Volatile<string[]>
  chunksPerSource: Volatile<number>
  snippetMaxChars: Volatile<number>
  toolsEnabled: Volatile<boolean>
  extractDepth: Volatile<TavilyExtractDepth>
  extractFormat: Volatile<TavilyExtractFormat>
  timeoutSeconds: Volatile<number>
  contentMaxChars: Volatile<number>
  crawlLimit: Volatile<number>
  crawlMaxDepth: Volatile<number>
  crawlMaxBreadth: Volatile<number>
  mapLimit: Volatile<number>
}

/**
 * The values behind {@link Config}'s references, read once per operation. The
 * helpers below stay plain so `pnpm test` drives them without a volatile runtime.
 */
export interface PlainConfig {
  apiKey?: string
  apiKeyEnv?: string
  apiKeyEnvs?: readonly string[]
  baseURL?: string
  searchDepth?: TavilySearchDepth
  maxResults?: number
  includeAnswer?: boolean
  topic?: TavilyTopic
  days?: number
  timeRange?: TavilyTimeRange
  startDate?: string
  endDate?: string
  includeDomains?: readonly string[]
  excludeDomains?: readonly string[]
  chunksPerSource?: number
  snippetMaxChars?: number
  toolsEnabled?: boolean
  extractDepth?: TavilyExtractDepth
  extractFormat?: TavilyExtractFormat
  timeoutSeconds?: number
  contentMaxChars?: number
  crawlLimit?: number
  crawlMaxDepth?: number
  crawlMaxBreadth?: number
  mapLimit?: number
}

/**
 * Runtime validator paired with {@link Config}. Every field is `.volatile()` so
 * the settings service projects it into the form the user edits — a plain field
 * never reaches that form. The schema is authoritative for defaults and
 * constraints: an invalid value fails the load loudly
 * (`$.maxResults expected number <= 20 but got 99`) instead of surfacing as a
 * puzzling search later.
 *
 * Deliberately NOT annotated `z<Config>`: a volatile schema takes plain values in
 * and hands volatile references out, so its inferred type is the honest one and
 * `apply`'s `Config` parameter is the shape those references present.
 */
export const Config = z.object({
  apiKey: z.string().role('secret').volatile(),
  apiKeyEnv: z.string().role('credential-ref').default(TAVILY_API_KEY_ENV).volatile(),
  // The item pattern is the seam's reference grammar: a volatile edit bypasses
  // `validateSection` (it updates the reference in place, without re-running
  // apply), so the schema itself must refuse a name `credentialRef()` would.
  apiKeyEnvs: z.array(z.string().pattern(POSIX_IDENTIFIER)).default([]).volatile(),
  baseURL: z.string().default(TAVILY_DEFAULT_BASE_URL).volatile(),
  searchDepth: z.union([...TAVILY_SEARCH_DEPTHS]).default(TAVILY_DEFAULT_SEARCH_DEPTH).volatile(),
  maxResults: z.number().step(1).min(1).max(TAVILY_MAX_RESULTS_CEILING).default(TAVILY_DEFAULT_MAX_RESULTS).volatile(),
  includeAnswer: z.boolean().default(TAVILY_DEFAULT_INCLUDE_ANSWER).volatile(),
  topic: z.union([...TAVILY_TOPICS]).default(TAVILY_DEFAULT_TOPIC).volatile(),
  days: z.number().step(1).min(0).default(TAVILY_DEFAULT_DAYS).volatile(),
  timeRange: z.union([...TAVILY_TIME_RANGES]).volatile(),
  startDate: z.string().pattern(YYYY_MM_DD).volatile(),
  endDate: z.string().pattern(YYYY_MM_DD).volatile(),
  includeDomains: z.array(z.string()).default([]).volatile(),
  excludeDomains: z.array(z.string()).default([]).volatile(),
  chunksPerSource: z.number().step(1).min(1).max(3).default(TAVILY_DEFAULT_CHUNKS_PER_SOURCE).volatile(),
  snippetMaxChars: z.number().step(1).min(16).default(TAVILY_DEFAULT_SNIPPET_MAX_CHARS).volatile(),
  toolsEnabled: z.boolean().default(true).volatile(),
  extractDepth: z.union([...TAVILY_EXTRACT_DEPTHS]).default(TAVILY_DEFAULT_EXTRACT_DEPTH).volatile(),
  extractFormat: z.union([...TAVILY_EXTRACT_FORMATS]).default(TAVILY_DEFAULT_EXTRACT_FORMAT).volatile(),
  timeoutSeconds: z.number().step(1).min(5).max(300).default(TAVILY_DEFAULT_TOOL_TIMEOUT_SECONDS).volatile(),
  contentMaxChars: z.number().step(1).min(1000).default(TAVILY_DEFAULT_TOOL_CONTENT_MAX_CHARS).volatile(),
  crawlLimit: z.number().step(1).min(1).max(TAVILY_MAX_CRAWL_LIMIT).default(TAVILY_DEFAULT_CRAWL_LIMIT).volatile(),
  crawlMaxDepth: z.number().step(1).min(1).max(TAVILY_MAX_DEPTH).default(TAVILY_DEFAULT_CRAWL_MAX_DEPTH).volatile(),
  crawlMaxBreadth: z.number().step(1).min(1).max(TAVILY_MAX_BREADTH).default(TAVILY_DEFAULT_CRAWL_MAX_BREADTH).volatile(),
  mapLimit: z.number().step(1).min(1).max(TAVILY_MAX_MAP_LIMIT).default(TAVILY_DEFAULT_MAP_LIMIT).volatile(),
})

/**
 * Read every volatile reference once.
 *
 * This is what makes a form edit take effect without a reload: the loader
 * rewrites the references and emits `loader/volatile-update`, and the next search
 * sees the new values. Reading them in one place also keeps one operation on a
 * single consistent snapshot.
 * @param config - this activation's config references.
 * @returns the plain values behind them.
 */
export function readConfig(config: Config): PlainConfig {
  return {
    apiKey: config.apiKey.get(),
    apiKeyEnv: config.apiKeyEnv.get(),
    apiKeyEnvs: config.apiKeyEnvs.get(),
    baseURL: config.baseURL.get(),
    searchDepth: config.searchDepth.get(),
    maxResults: config.maxResults.get(),
    includeAnswer: config.includeAnswer.get(),
    topic: config.topic.get(),
    days: config.days.get(),
    timeRange: config.timeRange.get(),
    startDate: config.startDate.get(),
    endDate: config.endDate.get(),
    includeDomains: config.includeDomains.get(),
    excludeDomains: config.excludeDomains.get(),
    chunksPerSource: config.chunksPerSource.get(),
    snippetMaxChars: config.snippetMaxChars.get(),
    toolsEnabled: config.toolsEnabled.get(),
    extractDepth: config.extractDepth.get(),
    extractFormat: config.extractFormat.get(),
    timeoutSeconds: config.timeoutSeconds.get(),
    contentMaxChars: config.contentMaxChars.get(),
    crawlLimit: config.crawlLimit.get(),
    crawlMaxDepth: config.crawlMaxDepth.get(),
    crawlMaxBreadth: config.crawlMaxBreadth.get(),
    mapLimit: config.mapLimit.get(),
  }
}

/**
 * What one search runs with: the section projected into the shape the request
 * builder and result mapper read, plus a lazy credential resolver.
 *
 * Exported because {@link TavilySearchProvider} is: a consumer of the class can
 * name what it must pass. Every field except the optional ones is total, so the
 * provider never re-checks for missing configuration.
 */
export interface TavilySearchProviderOptions
  extends Required<Omit<PlainConfig,
    | 'apiKey' | 'timeRange' | 'startDate' | 'endDate'
    | 'toolsEnabled' | 'extractDepth' | 'extractFormat' | 'timeoutSeconds'
    | 'contentMaxChars' | 'crawlLimit' | 'crawlMaxDepth' | 'crawlMaxBreadth' | 'mapLimit'>> {
  /**
   * Literal key from the section, when one was configured.
   *
   * It is the pool's FIRST slot (a fresh cursor starts with it), not a permanent
   * override: with several credentials configured, rotation can move past it on a
   * later call. Prefer `apiKeyEnvs` for multi-key setups.
   */
  apiKey?: string
  timeRange?: TavilyTimeRange
  startDate?: string
  endDate?: string
}

/**
 * Project a section into provider options — a pure rename/derive step with the
 * schema's defaults restated for completeness, so the exported provider contract
 * holds even when a caller supplies a partial object.
 * @param config - the currently authoritative section.
 * @returns total options for one search.
 */
export function toProviderOptions(config: PlainConfig): TavilySearchProviderOptions {
  return {
    ...config.apiKey !== undefined && config.apiKey.length > 0 ? { apiKey: config.apiKey } : {},
    apiKeyEnv: config.apiKeyEnv ?? TAVILY_API_KEY_ENV,
    apiKeyEnvs: config.apiKeyEnvs ?? [],
    baseURL: config.baseURL ?? TAVILY_DEFAULT_BASE_URL,
    searchDepth: config.searchDepth ?? TAVILY_DEFAULT_SEARCH_DEPTH,
    maxResults: config.maxResults ?? TAVILY_DEFAULT_MAX_RESULTS,
    includeAnswer: config.includeAnswer ?? TAVILY_DEFAULT_INCLUDE_ANSWER,
    topic: config.topic ?? TAVILY_DEFAULT_TOPIC,
    days: config.days ?? TAVILY_DEFAULT_DAYS,
    ...config.timeRange !== undefined ? { timeRange: config.timeRange } : {},
    ...config.startDate !== undefined ? { startDate: config.startDate } : {},
    ...config.endDate !== undefined ? { endDate: config.endDate } : {},
    includeDomains: config.includeDomains ?? [],
    excludeDomains: config.excludeDomains ?? [],
    chunksPerSource: config.chunksPerSource ?? TAVILY_DEFAULT_CHUNKS_PER_SOURCE,
    snippetMaxChars: config.snippetMaxChars ?? TAVILY_DEFAULT_SNIPPET_MAX_CHARS,
  }
}

/**
 * Resolve the credential reference for one section against the credential seam,
 * falling back to the launch environment when no credential provider is mounted
 * (a profile without `dsh-credentials` still honours `TAVILY_API_KEY`).
 * @param ctx - context supplying the credential and environment planes.
 * @param apiKeyEnv - the reference to resolve.
 * @returns a resolver evaluated once per search, so a rotated key is picked up.
 */
function credentialResolver(ctx: Context, apiKeyEnv: string): () => Promise<string | undefined> {
  const ref = credentialRef(apiKeyEnv)
  return async () => {
    const credentials = ctx.get('credentials')
    if (credentials !== undefined) return (await credentials.resolve(ref))?.value
    const ambient = launchEnvironmentOf(ctx).get(ref)
    return ambient !== undefined && ambient.value.length > 0 ? ambient.value : undefined
  }
}

/**
 * One Tavily search request body (`POST {baseURL}/search`).
 *
 * The domain lists are `readonly` because they arrive from volatile references,
 * whose array values are frozen snapshots (skill: "对象/数组是冻结快照"); the body
 * is only serialized, never mutated.
 */
export interface TavilySearchBody {
  query: string
  topic: TavilyTopic
  search_depth: TavilySearchDepth
  max_results: number
  time_range?: TavilyTimeRange
  days?: number
  start_date?: string
  end_date?: string
  include_domains?: readonly string[]
  exclude_domains?: readonly string[]
  chunks_per_source: number
  include_answer: boolean
  include_raw_content: false
  include_images: false
}

/**
 * Build the REST body for one search.
 *
 * `max_results` is capped by the configured value, never raised by a request:
 * the seam already forwards `dsh-tool-web`'s own bound, and honouring the
 * section keeps Tavily usage inside the plan. Time window: the current
 * `time_range` form wins; the legacy `days` window is only sent when an existing
 * config still sets it (never as `0`, which means "no window").
 * @param request - the seam request: one query plus an optional result bound.
 * @param options - the section snapshot this call resolved.
 * @returns the JSON body to POST.
 */
export function buildSearchBody(
  request: WebSearchRequest,
  options: TavilySearchProviderOptions,
): TavilySearchBody {
  return {
    query: request.query,
    topic: options.topic,
    search_depth: options.searchDepth,
    max_results: Math.min(request.maxResults ?? options.maxResults, options.maxResults),
    ...options.timeRange !== undefined
      ? { time_range: options.timeRange }
      : options.days > 0 ? { days: options.days } : {},
    ...options.startDate !== undefined ? { start_date: options.startDate } : {},
    ...options.endDate !== undefined ? { end_date: options.endDate } : {},
    ...options.includeDomains.length > 0 ? { include_domains: options.includeDomains } : {},
    ...options.excludeDomains.length > 0 ? { exclude_domains: options.excludeDomains } : {},
    chunks_per_source: options.chunksPerSource,
    include_answer: options.includeAnswer,
    include_raw_content: false,
    include_images: false,
  }
}

/** The part of Tavily's search response this provider reads. */
export interface TavilySearchPayload {
  results?: { url?: string; title?: string; content?: string }[]
  answer?: string
}

/**
 * Normalize one Tavily response into the seam's search result.
 *
 * A result without a URL is DROPPED rather than emitted with an empty one: the
 * seam's contract is that a source always carries a URL, and `dsh-tool-web`
 * renders `title ?? hostname(url)`.
 * @param payload - the decoded Tavily response.
 * @param options - the section snapshot the request was built from.
 * @returns the sources plus the optional generated answer.
 */
export function toSearchResult(
  payload: TavilySearchPayload,
  options: TavilySearchProviderOptions,
): WebSearchResult {
  const sources = (payload.results ?? [])
    .map(result => toSource(result, options.snippetMaxChars))
    .filter((source): source is WebSearchSource => source !== undefined)
  const answer = payload.answer
  return {
    // Label the answer so it reads as an isolated summary rather than one more
    // result beside the `Sources:` list the web tool renders.
    ...answer != null && answer.length > 0 ? { content: `**Answer:** ${answer}` } : {},
    sources,
    // The seam truncates to `request.maxResults` and owns this flag.
    truncated: false,
  }
}

/**
 * Map one Tavily result onto the seam's source shape.
 * @param result - one entry of Tavily's flat `results[]`.
 * @param snippetMaxChars - cap for the rendered snippet, ellipsis included.
 * @returns the source, or `undefined` when the result carries no URL.
 */
function toSource(
  result: { url?: string; title?: string; content?: string },
  snippetMaxChars: number,
): WebSearchSource | undefined {
  const url = result.url
  if (url === undefined || url.length === 0) return undefined
  return {
    url,
    ...result.title != null && result.title.length > 0 ? { title: result.title } : {},
    ...result.content != null && result.content.length > 0
      ? { snippet: ellipsize(result.content, snippetMaxChars) }
      : {},
  }
}

/**
 * Cap a string at `limit` characters, ellipsis included.
 * @param value - text to cap.
 * @param limit - maximum length of the result.
 * @returns the original text, or a truncated copy ending in an ellipsis.
 */
function ellipsize(value: string, limit: number): string {
  if (value.length <= limit) return value
  return `${value.slice(0, Math.max(0, limit - 1))}…`
}

/**
 * Translate one fetch/body failure into the seam's error vocabulary.
 *
 * Cancellation is not a provider fault, so it maps to `WEB_ABORTED`; everything
 * else — DNS, TLS, connection refused, an unprocessable body — is
 * `WEB_PROVIDER_ERROR`, which the seam documents as the catch-all for provider
 * transport failures.
 * @param error - the thrown value.
 * @param context - what was being attempted, for the message.
 * @returns the error to throw.
 */
export function toProviderError(error: unknown, context: string): WebError {
  if (isAbortError(error)) return new WebError('Tavily search aborted', 'WEB_ABORTED', { cause: error })
  return new WebError(`${context}: ${String(error)}`, 'WEB_PROVIDER_ERROR', { cause: error })
}

/**
 * The Tavily-backed search provider.
 *
 * HTTP redirects fail closed as `WEB_PROVIDER_ERROR` (`redirect: 'error'`): the
 * bearer token must never be replayed to a redirect target.
 */
export class TavilySearchProvider implements WebSearchProvider {
  readonly id = TAVILY_PROVIDER_ID

  /**
   * Display name the provider picker shows. The seam lists every registered
   * provider by `id`, optional `title`, and optional localized `description`
   * (`docs/subsystems/web.md`), and falls back to the raw id when a provider
   * declares neither — which is why both are stated here.
   */
  readonly title = 'Tavily'

  /**
   * What the picker explains under this provider once selected: what it is good
   * for, and what it costs. Translations are keyed by lowercase language id with
   * a required English entry.
   */
  readonly description = {
    en: 'Searches the live web through the Tavily API. Uses Tavily credits (1,000 free per month); returns source URLs and snippets.',
    zh: '通过 Tavily API 搜索实时网页。消耗 Tavily credits(每月 1000 免费);返回来源链接与摘要。',
  }

  private readonly options: () => TavilySearchProviderOptions

  private readonly pool: TavilyKeyPool

  /**
   * @param options - the options for the NEXT operation, snapshotted once at the
   *   operation's entry so one search never mixes two sections. A thunk rather
   *   than a value because the settings section can change between searches, and
   *   re-registering the provider to carry a new endpoint would show up in the
   *   seam's selection as a flicker.
   * @param pool - the round-robin credential pool this activation shares with
   *   its native tools.
   */
  constructor(options: () => TavilySearchProviderOptions, pool: TavilyKeyPool) {
    this.options = options
    this.pool = pool
  }

  available(): boolean {
    const options = this.options()
    // Availability stays a cheap local question: at least one credential source
    // is configured and the endpoint/limit are usable. Whether the references
    // resolve is answered per operation by the pool, never by this probe — a
    // credential store read would make a selection probe do I/O.
    return ((options.apiKey?.length ?? 0) > 0
      || (options.apiKeyEnvs?.length ?? 0) > 0
      || (options.apiKeyEnv?.length ?? 0) > 0)
      && isValidBaseUrl(options.baseURL)
      && isPositiveInteger(options.maxResults)
  }

  async search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    // One snapshot for the whole operation, so a settings write landing mid-call
    // cannot mix the key of one section with the endpoint of another.
    const options = this.options()
    const body = buildSearchBody(request, options)
    return withKeyRotation({
      pool: this.pool,
      onEmpty: () => new WebError('Tavily API key is not configured', 'WEB_PROVIDER_ERROR'),
      onExhausted: (last, tried) => new WebError(
        last === undefined
          ? 'No Tavily key could be used for this search'
          : `All ${tried} configured Tavily keys failed; last error: ${last.detail}`,
        'WEB_PROVIDER_ERROR',
        last === undefined ? undefined : { cause: last },
      ),
      attempt: async (apiKey) => {
        const response = await this.post(options, apiKey, body, signal)
        if (!response.ok) {
          const message = await readErrorMessage(response)
          // A key the service rejects is a reason to try the next slot; a
          // request the service refuses is not.
          if (isRetryableKeyStatus(response.status)) throw new RetryWithNextKey(response.status, message)
          throw new WebError(message, 'WEB_PROVIDER_ERROR')
        }
        let payload: TavilySearchPayload
        try {
          payload = await response.json() as TavilySearchPayload
        } catch (error) {
          throw toProviderError(error, 'Tavily returned an unprocessable response body')
        }
        return toSearchResult(payload, options)
      },
    })
  }

  /**
   * POST one request body to Tavily.
   * @param options - the resolved section snapshot.
   * @param apiKey - bearer token for this call.
   * @param body - the request body.
   * @param signal - optional cancellation forwarded from the service call.
   * @returns the raw response; the caller judges the status.
   */
  private async post(
    options: TavilySearchProviderOptions,
    apiKey: string,
    body: TavilySearchBody,
    signal?: AbortSignal,
  ): Promise<Response> {
    try {
      return await fetch(`${options.baseURL}/search`, {
        method: 'POST',
        redirect: 'error',
        headers: {
          'authorization': `Bearer ${apiKey}`,
          'content-type': 'application/json',
          'accept': 'application/json',
          'user-agent': USER_AGENT,
        },
        body: JSON.stringify(body),
        ...signal !== undefined ? { signal } : {},
      })
    } catch (error) {
      throw toProviderError(error, 'Tavily search request failed')
    }
  }
}

/**
 * Read the most specific message Tavily's error body offers.
 *
 * A read that fails mid-body must not hide a cancellation behind the generic
 * HTTP message, so an abort is re-thrown as `WEB_ABORTED`; any other unreadable
 * body simply leaves the status line as the message.
 * @param response - a non-2xx response.
 * @returns the message to surface.
 */
async function readErrorMessage(response: Response): Promise<string> {
  const fallback = `Tavily API error (HTTP ${response.status})`
  try {
    const parsed = await response.json() as { detail?: unknown; error?: unknown; message?: unknown }
    // Both documented shapes are read: `{"detail": "..."}` and the current
    // `{"detail": {"error": "..."}}`; keeping only the flat form hid the reason.
    const detail = parsed.detail ?? parsed.error ?? parsed.message
    const nested = typeof detail === 'object' && detail !== null
      ? (detail as { error?: unknown }).error
      : undefined
    for (const candidate of [detail, nested]) {
      if (typeof candidate === 'string' && candidate.length > 0) return candidate
    }
    return fallback
  } catch (error) {
    if (isAbortError(error)) throw toProviderError(error, 'Tavily search aborted')
    return fallback
  }
}

/**
 * Project the config into what one tool call reads, with every default restated
 * so the projection is total even for a partial section.
 * @param config - the currently authoritative section.
 * @returns the tool-call settings snapshot.
 */
export function toToolSettings(config: PlainConfig): TavilyToolSettings {
  return {
    baseURL: config.baseURL ?? TAVILY_DEFAULT_BASE_URL,
    apiKeyEnv: config.apiKeyEnv ?? TAVILY_API_KEY_ENV,
    apiKeyEnvs: config.apiKeyEnvs !== undefined && config.apiKeyEnvs.length > 0
      ? config.apiKeyEnvs
      : [config.apiKeyEnv ?? TAVILY_API_KEY_ENV],
    toolsEnabled: config.toolsEnabled ?? true,
    extractDepth: config.extractDepth ?? TAVILY_DEFAULT_EXTRACT_DEPTH,
    extractFormat: config.extractFormat ?? TAVILY_DEFAULT_EXTRACT_FORMAT,
    timeoutSeconds: config.timeoutSeconds ?? TAVILY_DEFAULT_TOOL_TIMEOUT_SECONDS,
    contentMaxChars: config.contentMaxChars ?? TAVILY_DEFAULT_TOOL_CONTENT_MAX_CHARS,
    crawlLimit: config.crawlLimit ?? TAVILY_DEFAULT_CRAWL_LIMIT,
    crawlMaxDepth: config.crawlMaxDepth ?? TAVILY_DEFAULT_CRAWL_MAX_DEPTH,
    crawlMaxBreadth: config.crawlMaxBreadth ?? TAVILY_DEFAULT_CRAWL_MAX_BREADTH,
    mapLimit: config.mapLimit ?? TAVILY_DEFAULT_MAP_LIMIT,
  }
}

/**
 * Register the Tavily search provider and this plugin's native tools.
 *
 * Both faces read the same volatile config, so a settings edit applies to the
 * next search and the next tool call without a restart; constraints the schema
 * cannot express are checked at activation, so a bad composition refuses loudly
 * instead of surfacing later as a puzzling failure.
 */
export function apply(ctx: Context, config: Config): void {
  validateSection(readConfig(config))
  // One pool per activation, shared by the search provider and the native tools:
  // a call either face makes advances the same round-robin cursor, so spreading
  // load across keys works across both surfaces instead of per-face.
  const pool = new TavilyKeyPool(async () => {
    const current = readConfig(config)
    const refs = current.apiKeyEnvs !== undefined && current.apiKeyEnvs.length > 0
      ? current.apiKeyEnvs
      : [current.apiKeyEnv ?? TAVILY_API_KEY_ENV]
    const entries: { key: string; ref?: string }[] = []
    // A literal configured key sits at the pool's first slot, so a fresh cursor
    // starts there; rotation can move past it on a later call.
    if (current.apiKey !== undefined && current.apiKey.length > 0) entries.push({ key: current.apiKey })
    for (const ref of refs) {
      const value = await credentialResolver(ctx, ref)()
      if (value !== undefined && value.length > 0) entries.push({ key: value, ref })
    }
    return entries
  })
  ctx.web.registerSearchProvider(
    new TavilySearchProvider(() => toProviderOptions(readConfig(config)), pool),
  )

  // The tool registry is mounted by `dsh-base`; `inject: ['tools']` keeps this
  // registration pending until it exists. Each definition reads the config at
  // call entry, so `toolsEnabled: false` takes effect on the next call.
  const settings = (): TavilyToolSettings => toToolSettings(readConfig(config))
  const runtime = createToolRuntime({ settings, keyPool: pool })
  ctx.tools.register(defineExtractTool(runtime))
  ctx.tools.register(defineMapTool(runtime))
  ctx.tools.register(defineCrawlTool(runtime))
}

/**
 * Refuse a config the schema cannot judge: `baseURL` must be an absolute URL, and
 * a `startDate`/`endDate` pair must not be inverted.
 * @param value - the resolved config this activation received.
 * @throws {Error} when `baseURL` is not absolute or the date window is inverted.
 */
export function validateSection(value: PlainConfig): void {
  if (value.baseURL !== undefined && !isValidBaseUrl(value.baseURL)) {
    throw new Error(
      `${TAVILY_SETTINGS_NAMESPACE}: baseURL must be an absolute URL (got ${JSON.stringify(value.baseURL)})`,
    )
  }
  // `YYYY-MM-DD` sorts lexicographically, so a plain string comparison is the
  // same ordering the two dates carry.
  if (value.startDate !== undefined && value.endDate !== undefined && value.startDate > value.endDate) {
    throw new Error(
      `${TAVILY_SETTINGS_NAMESPACE}: startDate (${value.startDate}) must not be after endDate (${value.endDate})`,
    )
  }
  // The credential seam brands references as POSIX identifiers and rejects an
  // invalid name at resolve time; checking the whole list here reports the exact
  // bad entry at activation instead of failing the first search.
  const refs = value.apiKeyEnvs ?? []
  for (const [index, ref] of refs.entries()) {
    if (!POSIX_IDENTIFIER.test(ref)) {
      throw new Error(
        `${TAVILY_SETTINGS_NAMESPACE}: apiKeyEnvs[${index}] must be a POSIX-style environment variable name (got ${JSON.stringify(ref)})`,
      )
    }
  }
  if (new Set(refs).size !== refs.length) {
    throw new Error(`${TAVILY_SETTINGS_NAMESPACE}: apiKeyEnvs must not repeat a reference`)
  }
}

/** True when `baseURL` parses as an absolute URL (a cheap local config check). */
function isValidBaseUrl(baseURL: string): boolean {
  // `new URL` accepts a relative string only with a base argument; called with
  // one argument it throws for a relative value and returns an absolute URL for
  // any absolute `http(s)`/`ws(s)`/file input, so the throw is the reject path.
  try {
    new URL(baseURL)
    return true
  } catch {
    return false
  }
}

/** True for a result limit that can be sent to Tavily (a positive whole number). */
function isPositiveInteger(value: number): boolean {
  return Number.isInteger(value) && value > 0
}

/** True for a fetch/`AbortSignal` abort, surfaced as `WEB_ABORTED`. */
function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}
