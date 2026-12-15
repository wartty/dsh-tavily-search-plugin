/**
 * `tavily_crawl` — the model-facing tool over Tavily's `/crawl` endpoint.
 *
 * The expensive tool of the three: one call can spend many credits and take
 * minutes, so the page budget and depth have conservative defaults, the body
 * carries Tavily's own `timeout`, and the local budget bounds the wait as well.
 * The canonical value reports truncation instead of pretending the crawl was
 * complete.
 * @module dsh-tavily-search-plugin/tools/crawl
 */

import { ToolArgsError, defineTool } from '@deepseek-ai/dsh-tools'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { assertToolsEnabled, capContent, TavilyToolError } from '../tavily-client.ts'
import type { TavilyToolRuntime, TavilyToolSettings } from '../tavily-client.ts'
import {
  TAVILY_MAX_CRAWL_LIMIT,
  TAVILY_MAX_DEPTH,
  TAVILY_TOOL_NAMES,
} from '../shared.ts'

/** Arguments the model may pass. */
export interface CrawlArgs {
  url: string
  instructions?: string
  maxDepth?: number
  limit?: number
}

/** One crawled page. */
export interface CrawlPage {
  url: string
  content: string
  truncated: boolean
}

/** The canonical value `tavily_crawl` returns. */
export interface CrawlValue {
  baseUrl: string
  pages: CrawlPage[]
  truncated: boolean
}

/** The JSON body `POST {baseURL}/crawl` takes. */
export interface CrawlBody {
  url: string
  instructions?: string
  max_depth: number
  max_breadth: number
  limit: number
  extract_depth: string
  format: string
  timeout: number
}

/**
 * Refuse arguments the schema cannot judge.
 * @param args - validated arguments.
 * @throws {ToolArgsError} when the seed URL is not absolute, or a bound is out of range.
 */
export function assertCrawlArgs(args: CrawlArgs): void {
  const violations: string[] = []
  if (!isHttpUrl(args.url)) violations.push(`url must be an absolute http(s) URL (got ${JSON.stringify(args.url)})`)
  if (args.maxDepth !== undefined && (!Number.isInteger(args.maxDepth) || args.maxDepth < 1 || args.maxDepth > TAVILY_MAX_DEPTH)) {
    violations.push(`maxDepth must be an integer from 1 to ${TAVILY_MAX_DEPTH} (got ${args.maxDepth})`)
  }
  if (
    args.limit !== undefined
    && (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > TAVILY_MAX_CRAWL_LIMIT)
  ) {
    violations.push(`limit must be an integer from 1 to ${TAVILY_MAX_CRAWL_LIMIT} (got ${args.limit})`)
  }
  if (violations.length > 0) throw new ToolArgsError(violations)
}

/**
 * Build the endpoint body; the configured page budget is a ceiling, never a floor.
 * @param args - validated arguments.
 * @param settings - the config snapshot for this call.
 * @returns the JSON body to POST.
 */
export function buildCrawlBody(args: CrawlArgs, settings: TavilyToolSettings): CrawlBody {
  return {
    url: args.url,
    ...args.instructions !== undefined && args.instructions.length > 0 ? { instructions: args.instructions } : {},
    max_depth: args.maxDepth ?? settings.crawlMaxDepth,
    max_breadth: settings.crawlMaxBreadth,
    // The configured budget is the operator's ceiling: a tool argument may ask
    // for fewer pages, never for more.
    limit: Math.min(args.limit ?? settings.crawlLimit, settings.crawlLimit, TAVILY_MAX_CRAWL_LIMIT),
    extract_depth: settings.extractDepth,
    format: settings.extractFormat,
    // Tavily accepts 10–150s here; the local budget is what actually bounds the wait.
    timeout: Math.min(Math.max(settings.timeoutSeconds, 10), 150),
  }
}

/**
 * Map the decoded response onto the canonical value.
 * @param payload - the decoded `/crawl` response, unvalidated.
 * @param maxChars - per-page content cap.
 * @param limit - the page budget the request used.
 * @returns the canonical value.
 * @throws {TavilyToolError} `TAVILY_INVALID_RESPONSE` when the shape is not Tavily's.
 */
export function toCrawlValue(payload: unknown, maxChars: number, limit: number): CrawlValue {
  const body = objectOf(payload)
  const rawResults = Array.isArray(body?.results) ? body.results : undefined
  if (body === undefined || rawResults === undefined) {
    throw new TavilyToolError('Tavily /crawl returned a body this plugin does not recognize.', 'TAVILY_INVALID_RESPONSE')
  }
  const pages: CrawlPage[] = []
  for (const entry of rawResults) {
    const record = objectOf(entry)
    const url = typeof record?.url === 'string' ? record.url : undefined
    if (url === undefined) continue
    const capped = capContent(typeof record?.raw_content === 'string' ? record.raw_content : '', maxChars)
    pages.push({ url, content: capped.content, truncated: capped.truncated })
  }
  return {
    baseUrl: typeof body.base_url === 'string' ? body.base_url : '',
    pages,
    // Either the content cap cut pages or the crawl reached its page budget.
    truncated: pages.some(page => page.truncated) || pages.length >= limit,
  }
}

/**
 * Model-visible text for one canonical value.
 * @param value - canonical value.
 * @returns one text block with a per-page header and its content.
 */
export function renderCrawl(value: CrawlValue): ContentBlock[] {
  const lines = [
    `Tavily crawl of ${value.baseUrl || 'the site'}: ${value.pages.length} pages${value.truncated ? ' (truncated)' : ''}.`,
  ]
  for (const [index, page] of value.pages.entries()) {
    lines.push('', `--- [${index + 1}] ${page.url}${page.truncated ? ' (truncated)' : ''} ---`, page.content)
  }
  return [{ type: 'text', text: lines.join('\n') }]
}

/**
 * Replayable card data for the browser half.
 * @param value - canonical value.
 * @returns lossless JSON for the conversation card.
 */
export function crawlPresentationMeta(value: CrawlValue): JsonValue {
  return {
    kind: 'crawl',
    baseUrl: value.baseUrl,
    pages: value.pages.length,
    truncated: value.truncated,
    entries: value.pages.slice(0, 50).map(page => ({
      url: page.url,
      chars: page.content.length,
      truncated: page.truncated,
    })),
  }
}

/**
 * Declare the tool.
 * @param runtime - transport and config reader for this activation.
 * @returns the tool definition to register with `ctx.tools`.
 */
export function defineCrawlTool(runtime: TavilyToolRuntime) {
  return defineTool({
    name: TAVILY_TOOL_NAMES.crawl,
    host: 'independent',
    description:
      'Crawl a website from one root URL through Tavily, extracting each page. '
      + 'Costs one or more credits per page and can take a minute: keep limit small, '
      + 'and prefer tavily_map first when you only need to know which pages exist.',
    parameters: {
      url: {
        type: 'string',
        required: true,
        description: 'Absolute http(s) URL where the crawl starts.',
      },
      instructions: {
        type: 'string',
        description: 'Optional natural-language hint about what to find; costs more credits when set.',
      },
      maxDepth: {
        type: 'integer',
        description: `How far from the root to follow links, 1–${TAVILY_MAX_DEPTH}. Defaults to the plugin setting.`,
      },
      limit: {
        type: 'integer',
        description: `Maximum pages to process, 1–${TAVILY_MAX_CRAWL_LIMIT}. Defaults to the plugin setting.`,
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          baseUrl: { type: 'string', required: true },
          pages: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                url: { type: 'string', required: true },
                content: { type: 'string', required: true },
                truncated: { type: 'boolean', required: true },
              },
            },
          },
          truncated: { type: 'boolean', required: true },
        },
      },
      render: (_args, value) => renderCrawl(value),
      presentationMeta: (_args, value) => crawlPresentationMeta(value),
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const settings = runtime.settings()
      assertToolsEnabled(settings)
      assertCrawlArgs(args)
      const body = buildCrawlBody(args, settings)
      const payload = await runtime.post('/crawl', body, settings, exec.signal)
      return toCrawlValue(payload, settings.contentMaxChars, body.limit)
    },
  })
}

/** True for an absolute `http(s)` URL. */
function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

/** Read a plain object, or `undefined` for anything else. */
function objectOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}
