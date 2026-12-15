/**
 * `tavily_map` — the model-facing tool over Tavily's `/map` endpoint.
 *
 * Answers "what pages exist on this site" cheaply (URLs only, no page bodies),
 * which is the right first step before `tavily_extract` or `tavily_crawl` on a
 * site the model does not know. Pure functions aside from the declared body.
 * @module dsh-tavily-search-plugin/tools/map
 */

import { ToolArgsError, defineTool } from '@deepseek-ai/dsh-tools'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { assertToolsEnabled, TavilyToolError } from '../tavily-client.ts'
import type { TavilyToolRuntime, TavilyToolSettings } from '../tavily-client.ts'
import { TAVILY_MAX_DEPTH, TAVILY_MAX_MAP_LIMIT, TAVILY_TOOL_NAMES } from '../shared.ts'

/** Arguments the model may pass. */
export interface MapArgs {
  url: string
  instructions?: string
  maxDepth?: number
  limit?: number
}

/** The canonical value `tavily_map` returns. */
export interface MapValue {
  baseUrl: string
  urls: string[]
  truncated: boolean
}

/** The JSON body `POST {baseURL}/map` takes. */
export interface MapBody {
  url: string
  instructions?: string
  max_depth: number
  max_breadth: number
  limit: number
}

/**
 * Refuse arguments the schema cannot judge.
 * @param args - validated arguments.
 * @throws {ToolArgsError} when the seed URL is not absolute, or a bound is out of range.
 */
export function assertMapArgs(args: MapArgs): void {
  const violations: string[] = []
  if (!isHttpUrl(args.url)) violations.push(`url must be an absolute http(s) URL (got ${JSON.stringify(args.url)})`)
  if (args.maxDepth !== undefined && (!Number.isInteger(args.maxDepth) || args.maxDepth < 1 || args.maxDepth > TAVILY_MAX_DEPTH)) {
    violations.push(`maxDepth must be an integer from 1 to ${TAVILY_MAX_DEPTH} (got ${args.maxDepth})`)
  }
  if (args.limit !== undefined && (!Number.isInteger(args.limit) || args.limit < 1)) {
    violations.push(`limit must be a positive integer (got ${args.limit})`)
  }
  if (violations.length > 0) throw new ToolArgsError(violations)
}

/**
 * Build the endpoint body; the configured page budget is a ceiling, never a floor.
 * @param args - validated arguments.
 * @param settings - the config snapshot for this call.
 * @returns the JSON body to POST.
 */
export function buildMapBody(args: MapArgs, settings: TavilyToolSettings): MapBody {
  return {
    url: args.url,
    ...args.instructions !== undefined && args.instructions.length > 0 ? { instructions: args.instructions } : {},
    max_depth: args.maxDepth ?? settings.crawlMaxDepth,
    max_breadth: settings.crawlMaxBreadth,
    // The configured budget is the operator's ceiling: a tool argument may ask
    // for fewer URLs, never for more.
    limit: Math.min(args.limit ?? settings.mapLimit, settings.mapLimit, TAVILY_MAX_MAP_LIMIT),
  }
}

/**
 * Map the decoded response onto the canonical value.
 * @param payload - the decoded `/map` response, unvalidated.
 * @param limit - the page budget the request used.
 * @returns the canonical value.
 * @throws {TavilyToolError} `TAVILY_INVALID_RESPONSE` when the shape is not Tavily's.
 */
export function toMapValue(payload: unknown, limit: number): MapValue {
  const body = objectOf(payload)
  const rawUrls = Array.isArray(body?.results) ? body.results : undefined
  if (body === undefined || rawUrls === undefined) {
    throw new TavilyToolError('Tavily /map returned a body this plugin does not recognize.', 'TAVILY_INVALID_RESPONSE')
  }
  const urls = rawUrls.filter((entry): entry is string => typeof entry === 'string')
  return {
    baseUrl: typeof body.base_url === 'string' ? body.base_url : '',
    urls,
    // Tavily reports no "there was more" flag; reaching the configured budget is
    // the only signal available, and it is reported rather than hidden.
    truncated: urls.length >= limit,
  }
}

/**
 * Model-visible text for one canonical value.
 * @param value - canonical value.
 * @returns one text block listing the discovered URLs.
 */
export function renderMap(value: MapValue): ContentBlock[] {
  const lines = [
    `Tavily map of ${value.baseUrl || 'the site'}: ${value.urls.length} URLs${value.truncated ? ` (budget reached)` : ''}.`,
  ]
  for (const url of value.urls) lines.push(`- ${url}`)
  return [{ type: 'text', text: lines.join('\n') }]
}

/**
 * Replayable card data for the browser half.
 * @param value - canonical value.
 * @returns lossless JSON for the conversation card.
 */
export function mapPresentationMeta(value: MapValue): JsonValue {
  return {
    kind: 'map',
    baseUrl: value.baseUrl,
    count: value.urls.length,
    truncated: value.truncated,
    sample: value.urls.slice(0, 20),
  }
}

/**
 * Declare the tool.
 * @param runtime - transport and config reader for this activation.
 * @returns the tool definition to register with `ctx.tools`.
 */
export function defineMapTool(runtime: TavilyToolRuntime) {
  return defineTool({
    name: TAVILY_TOOL_NAMES.map,
    host: 'independent',
    description:
      'List the URLs a website exposes, through Tavily site mapping. '
      + 'Returns URLs only (no page content), so it is the cheap first step before '
      + 'tavily_extract or tavily_crawl on unfamiliar sites.',
    parameters: {
      url: {
        type: 'string',
        required: true,
        description: 'Absolute http(s) URL of the site root to map.',
      },
      instructions: {
        type: 'string',
        description: 'Optional natural-language hint about which pages to favour; costs more credits when set.',
      },
      maxDepth: {
        type: 'integer',
        description: `How far from the root to explore, 1–${TAVILY_MAX_DEPTH}. Defaults to the plugin setting.`,
      },
      limit: {
        type: 'integer',
        description: 'Maximum URLs to process. Defaults to the plugin setting.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          baseUrl: { type: 'string', required: true },
          urls: { type: 'array', required: true, items: { type: 'string' } },
          truncated: { type: 'boolean', required: true },
        },
      },
      render: (_args, value) => renderMap(value),
      presentationMeta: (_args, value) => mapPresentationMeta(value),
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const settings = runtime.settings()
      assertToolsEnabled(settings)
      assertMapArgs(args)
      const body = buildMapBody(args, settings)
      const payload = await runtime.post('/map', body, settings, exec.signal)
      return toMapValue(payload, body.limit)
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
