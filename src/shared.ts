/**
 * Facts BOTH halves of this plugin must agree on.
 *
 * The host half validates these values and puts them on the wire; the browser
 * half renders the same lists as card dropdown options and reads the tool names
 * when it draws those tools' conversation cards. One copy is what keeps a
 * vocabulary change from silently desynchronizing a dropdown from the request
 * body, or a card from the tool it belongs to.
 *
 * PURITY RULE: this module is bundled into the Node (ESM) host build *and* the
 * browser (CJS) client build, so it may only contain plain data and pure
 * functions — no `node:` import, no `@deepseek-ai/dsh-*` value import, no global
 * access, no side effects.
 * @module dsh-tavily-search-plugin/shared
 */

/** Stable provider id registered in the web seam's search registry. */
export const TAVILY_PROVIDER_ID = 'tavily'

/**
 * Credential reference the API key lives under unless the section names another
 * one. Both halves need it: the host resolves it, the card shows which reference
 * it is resolving.
 */
export const TAVILY_API_KEY_ENV = 'TAVILY_API_KEY'

/**
 * The plugin's settings identity: the profile entry id, which is also the key its
 * configuration form is filed under. DSH derives a plugin's form from the entry's
 * `Config` schema (`SettingsForms.describe()` reads active entries), so an entry
 * IS its own settings namespace.
 */
export const TAVILY_SETTINGS_NAMESPACE = 'web-search-tavily'

/** Tavily search-depth vocabulary (REST API current enum). */
export const TAVILY_SEARCH_DEPTHS = ['basic', 'advanced', 'fast', 'ultra-fast'] as const
export type TavilySearchDepth = typeof TAVILY_SEARCH_DEPTHS[number]

/** Tavily topic vocabulary (REST API current enum). */
export const TAVILY_TOPICS = ['general', 'news', 'finance'] as const
export type TavilyTopic = typeof TAVILY_TOPICS[number]

/** Tavily `time_range` vocabulary (short and long forms). */
export const TAVILY_TIME_RANGES = ['day', 'week', 'month', 'year', 'd', 'w', 'm', 'y'] as const
export type TavilyTimeRange = typeof TAVILY_TIME_RANGES[number]

/**
 * The native tools this plugin registers with `ctx.tools`.
 *
 * These are the wire names the model calls and the browser half keys its
 * conversation cards by, so the two halves read one list instead of two copies.
 * `search` is deliberately absent: web search belongs to the `web_search` tool
 * that the seam already ships, and this plugin only swaps the provider behind it.
 */
export const TAVILY_TOOL_NAMES = {
  extract: 'tavily_extract',
  map: 'tavily_map',
  crawl: 'tavily_crawl',
} as const

/** One of this plugin's tool wire names. */
export type TavilyToolName = typeof TAVILY_TOOL_NAMES[keyof typeof TAVILY_TOOL_NAMES]

/** Tavily `extract_depth` vocabulary, shared by extract and crawl. */
export const TAVILY_EXTRACT_DEPTHS = ['basic', 'advanced'] as const
export type TavilyExtractDepth = typeof TAVILY_EXTRACT_DEPTHS[number]

/** Tavily extracted-content format vocabulary. */
export const TAVILY_EXTRACT_FORMATS = ['markdown', 'text'] as const
export type TavilyExtractFormat = typeof TAVILY_EXTRACT_FORMATS[number]

/** `/extract` accepts at most 20 URLs in one request (API hard ceiling). */
export const TAVILY_MAX_EXTRACT_URLS = 20

/** `/crawl` `limit` ceiling this plugin enforces (the API accepts more, the plan does not). */
export const TAVILY_MAX_CRAWL_LIMIT = 100

/** `/map` `limit` ceiling this plugin enforces. */
export const TAVILY_MAX_MAP_LIMIT = 500

/** Deepest `max_depth` Tavily accepts for crawl and map. */
export const TAVILY_MAX_DEPTH = 5

/** Bounded crawl breadth Tavily accepts. */
export const TAVILY_MAX_BREADTH = 500

/**
 * Default `/crawl` page budget. Tavily defaults to 50; a tool call that silently
 * spends 50 credits is a surprise, so the default stays small and the model (or
 * the operator, from the card) raises it deliberately.
 */
export const TAVILY_DEFAULT_CRAWL_LIMIT = 20

/** Default `/crawl` and `/map` depth: one hop below the seed page. */
export const TAVILY_DEFAULT_CRAWL_MAX_DEPTH = 2

/** Default `/crawl` and `/map` breadth Tavily uses. */
export const TAVILY_DEFAULT_CRAWL_MAX_BREADTH = 20

/** Default `/map` page budget. */
export const TAVILY_DEFAULT_MAP_LIMIT = 50

/** Default extraction depth for `tavily_extract` and `tavily_crawl`. */
export const TAVILY_DEFAULT_EXTRACT_DEPTH: TavilyExtractDepth = 'basic'

/** Default extracted-content format. */
export const TAVILY_DEFAULT_EXTRACT_FORMAT: TavilyExtractFormat = 'markdown'

/**
 * Default wall-clock budget for one tool call, in seconds.
 *
 * Tavily's own `/crawl` and `/map` `timeout` field accepts 10–150s; this budget
 * bounds the LOCAL wait as well, so a hung connection cannot hold a tool call
 * (and its model step) open forever.
 */
export const TAVILY_DEFAULT_TOOL_TIMEOUT_SECONDS = 120

/**
 * Default per-item content cap, in characters, for extract and crawl results.
 *
 * One Tavily `raw_content` field can be a whole page; the cap is what keeps a
 * batch extract from flooding the model context, and it is reported back as
 * `truncated` so the model knows content was cut.
 */
export const TAVILY_DEFAULT_TOOL_CONTENT_MAX_CHARS = 20_000
