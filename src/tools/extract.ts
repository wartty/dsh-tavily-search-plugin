/**
 * `tavily_extract` — the model-facing tool over Tavily's `/extract` endpoint.
 *
 * Companion to the built-in `web_fetch`: that one fetches a single URL over
 * HTTP, this one batches up to 20 URLs, runs Tavily's readability extraction
 * (which handles JS-heavy pages), and reports per-URL failures instead of one
 * blanket error. Everything except the declaration is a pure function so the
 * smoke test drives it without a network or a tool registry.
 * @module dsh-tavily-search-plugin/tools/extract
 */

import { ToolArgsError, defineTool } from '@deepseek-ai/dsh-tools'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { assertToolsEnabled, capContent, TavilyToolError } from '../tavily-client.ts'
import type { TavilyToolRuntime, TavilyToolSettings } from '../tavily-client.ts'
import {
  TAVILY_EXTRACT_DEPTHS,
  TAVILY_EXTRACT_FORMATS,
  TAVILY_MAX_EXTRACT_URLS,
  TAVILY_TOOL_NAMES,
} from '../shared.ts'
import type { TavilyExtractDepth, TavilyExtractFormat } from '../shared.ts'

/** Arguments the model may pass. */
export interface ExtractArgs {
  urls: readonly string[]
  query?: string
  depth?: TavilyExtractDepth
  format?: TavilyExtractFormat
}

/** One successfully extracted page. */
export interface ExtractPage {
  url: string
  content: string
  truncated: boolean
}

/** One URL Tavily could not process. */
export interface ExtractFailure {
  url: string
  error: string
}

/** The canonical value `tavily_extract` returns. */
export interface ExtractValue {
  results: ExtractPage[]
  failed: ExtractFailure[]
  truncated: boolean
}

/** The JSON body `POST {baseURL}/extract` takes. */
export interface ExtractBody {
  urls: readonly string[]
  query?: string
  extract_depth: TavilyExtractDepth
  format: TavilyExtractFormat
}

/**
 * Refuse arguments the schema cannot judge.
 *
 * The parameter schema can require an array of strings but not its length or
 * that each entry is an absolute http(s) URL, so both rules live here and
 * surface as `ToolArgsError` (the same class a schema violation raises).
 * @param args - validated arguments.
 * @throws {ToolArgsError} when the URL list is empty, over 20, or not absolute.
 */
export function assertExtractArgs(args: ExtractArgs): void {
  const violations: string[] = []
  if (args.urls.length === 0) violations.push('urls must hold at least one URL')
  if (args.urls.length > TAVILY_MAX_EXTRACT_URLS) {
    violations.push(`urls must hold at most ${TAVILY_MAX_EXTRACT_URLS} URLs (got ${args.urls.length})`)
  }
  for (const [index, url] of args.urls.entries()) {
    if (!isHttpUrl(url)) violations.push(`urls[${index}] must be an absolute http(s) URL (got ${JSON.stringify(url)})`)
  }
  if (violations.length > 0) throw new ToolArgsError(violations)
}

/**
 * Build the endpoint body.
 *
 * Argument values win over the configured defaults, and `query` is only sent
 * when present: Tavily reranks extracted chunks against it, and without it the
 * whole page is returned.
 * @param args - validated arguments.
 * @param settings - the config snapshot for this call.
 * @returns the JSON body to POST.
 */
export function buildExtractBody(args: ExtractArgs, settings: TavilyToolSettings): ExtractBody {
  return {
    urls: args.urls,
    ...args.query !== undefined && args.query.length > 0 ? { query: args.query } : {},
    extract_depth: args.depth ?? settings.extractDepth,
    format: args.format ?? settings.extractFormat,
  }
}

/**
 * Map the decoded response onto the canonical value.
 * @param payload - the decoded `/extract` response, unvalidated.
 * @param maxChars - per-page content cap.
 * @returns the canonical value.
 * @throws {TavilyToolError} `TAVILY_INVALID_RESPONSE` when the shape is not Tavily's.
 */
export function toExtractValue(payload: unknown, maxChars: number): ExtractValue {
  const body = objectOf(payload)
  const rawResults = arrayOf(body?.results)
  const rawFailures = arrayOf(body?.failed_results)
  if (body === undefined || rawResults === undefined || rawFailures === undefined) {
    throw new TavilyToolError('Tavily /extract returned a body this plugin does not recognize.', 'TAVILY_INVALID_RESPONSE')
  }

  const results: ExtractPage[] = []
  for (const entry of rawResults) {
    const record = objectOf(entry)
    const url = stringOf(record?.url)
    if (url === undefined) continue
    const raw = stringOf(record?.raw_content) ?? ''
    const capped = capContent(raw, maxChars)
    results.push({ url, content: capped.content, truncated: capped.truncated })
  }

  const failed: ExtractFailure[] = []
  for (const entry of rawFailures) {
    const record = objectOf(entry)
    const url = stringOf(record?.url)
    if (url === undefined) continue
    failed.push({ url, error: stringOf(record?.error) ?? 'extraction failed' })
  }

  return { results, failed, truncated: results.some(page => page.truncated) }
}

/**
 * Model-visible text for one canonical value.
 *
 * Content stays verbatim under a per-URL header so the model can tell pages
 * apart without parsing; failures are listed last, because a partial batch is
 * still useful and the model should know which URLs it did not get.
 * @param value - canonical value.
 * @returns one text block.
 */
export function renderExtract(value: ExtractValue): ContentBlock[] {
  const lines: string[] = [
    `Tavily extract: ${value.results.length} succeeded, ${value.failed.length} failed.`,
  ]
  for (const [index, page] of value.results.entries()) {
    lines.push('', `--- [${index + 1}] ${page.url}${page.truncated ? ' (truncated)' : ''} ---`, page.content)
  }
  if (value.failed.length > 0) {
    lines.push('', 'Failed URLs:')
    for (const failure of value.failed) lines.push(`- ${failure.url}: ${failure.error}`)
  }
  return [{ type: 'text', text: lines.join('\n') }]
}

/**
 * Replayable card data for the browser half.
 *
 * Deliberately small: status and sizes per URL, never the extracted content
 * itself (the rendered text already carries that, and metadata is persisted with
 * every tool result).
 * @param value - canonical value.
 * @returns lossless JSON for the conversation card.
 */
export function extractPresentationMeta(value: ExtractValue): JsonValue {
  return {
    kind: 'extract',
    succeeded: value.results.length,
    failed: value.failed.length,
    truncated: value.truncated,
    entries: [
      ...value.results.map(page => ({
        url: page.url,
        status: 'ok',
        chars: page.content.length,
        truncated: page.truncated,
      })),
      ...value.failed.map(failure => ({ url: failure.url, status: 'failed', error: failure.error })),
    ].slice(0, 50),
  }
}

/**
 * Declare the tool.
 * @param runtime - transport and config reader for this activation.
 * @returns the tool definition to register with `ctx.tools`.
 */
export function defineExtractTool(runtime: TavilyToolRuntime) {
  return defineTool({
    name: TAVILY_TOOL_NAMES.extract,
    host: 'independent',
    description:
      'Extract clean text or markdown from specific URLs through Tavily. '
      + 'Batches up to 20 URLs, handles JavaScript-heavy pages, and reports per-URL failures. '
      + 'Use it when you already have the URLs; use web_search to find them first.',
    parameters: {
      urls: {
        type: 'array',
        required: true,
        items: { type: 'string' },
        description: `1–${TAVILY_MAX_EXTRACT_URLS} absolute http(s) URLs to extract.`,
      },
      query: {
        type: 'string',
        description:
          'Optional intent used to rank and trim each page to the relevant chunks. '
          + 'Omit it to get the whole page.',
      },
      depth: {
        type: 'string',
        enum: [...TAVILY_EXTRACT_DEPTHS],
        description:
          'advanced also reads tables and embedded content and costs twice the credits. Defaults to the plugin setting.',
      },
      format: {
        type: 'string',
        enum: [...TAVILY_EXTRACT_FORMATS],
        description: 'Output format for the extracted text. Defaults to the plugin setting.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          results: {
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
          failed: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                url: { type: 'string', required: true },
                error: { type: 'string', required: true },
              },
            },
          },
          truncated: { type: 'boolean', required: true },
        },
      },
      render: (_args, value) => renderExtract(value),
      presentationMeta: (_args, value) => extractPresentationMeta(value),
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const settings = runtime.settings()
      assertToolsEnabled(settings)
      assertExtractArgs(args)
      const payload = await runtime.post('/extract', buildExtractBody(args, settings), settings, exec.signal)
      return toExtractValue(payload, settings.contentMaxChars)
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

/** Read an array, or `undefined` for anything else. */
function arrayOf(value: unknown): unknown[] | undefined {
  return Array.isArray(value) ? value : undefined
}

/** Read a string, or `undefined` for anything else. */
function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}
