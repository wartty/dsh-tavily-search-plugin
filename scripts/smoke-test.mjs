/**
 * 无宿主冒烟测试：直接 import 构建产物，把本插件的**纯逻辑**与 seam 契约逐条钉住。
 *
 * 宿主半（lib/index.js）：
 *   1. `Config` schema 的默认值与约束（默认值必须在 schema 里，非法配置要响亮）；
 *   2. `toProviderOptions` 的投影（section → provider 选项，字段不缺不漏）；
 *   3. `buildSearchBody` 的请求体规则（结果数封顶、timeRange 优先于 days、
 *      空域名列表不出现在请求里）；
 *   4. `toSearchResult` 的响应归一化（无 URL 的结果丢弃、snippet 截断、
 *      answer 加标签、truncated 由 seam 拥有）；
 *   5. `validateSection` 的写入期拒绝规则；
 *   6. `toToolSettings` 的投影（配置 → 工具调用快照，与 schema 默认值一致）；
 *   7. 三个原生工具的定义：先以纯运行时替身声明并 `projectToolSchema` 投影，钉住
 *      名字/描述/参数 required/输出 schema 封闭；再 `apply` 到假 ctx 钉住注册接线；
 *   8. 工具参数校验（`assertExtractArgs`/`assertMapArgs`/`assertCrawlArgs` 抛
 *      `ToolArgsError`）；
 *   9. 工具请求体（参数覆盖设置；`limit` 是配置上限而不是下限，深度/超时被夹在
 *      Tavily 区间内）；
 *  10. 工具 execute 接线：假 transport 校验路径/body/settings/signal/错误透传，
 *      再用假 `fetch` 校验 `createToolRuntime` 的 Bearer/HTTP 错误词汇/取消传播；
 *  11. 工具响应映射（extract 成功/失败分离与截断、map/crawl 过滤与 truncated）；
 *  12. 工具渲染（单个 text block、数与 URL、失败列表、无 UI 标记）与
 *      presentationMeta（形状固定且可 JSON 序列化）；
 *  13. 工具错误词汇（`TavilyToolError` 是 `HarnessError`，code 稳定）与已删除的
 *      MCP 交接导出。
 *
 * 卡片模型（lib/card-model.js，无 React）：
 *  14. 字段表与宿主 schema/词汇表是单一事实源（选项数组是同一份值），字段只存
 *      文案 key，且每个 key 在 en/zh 两张字典里都非空（字典 key 集合逐一对应）；
 *  15. 草稿校验与强转规则；
 *  16. `CardForm` 的写入器 —— 用 stub 服务驱动，回归"凭证域挂错服务"那类事故；
 *  17. 凭证三态（`unknown`）与来源层（`source`）—— "没问到/问不到"不得冒充"未配置"，
 *      只读引用要能说出是哪一层在遮蔽。
 *
 * 运行前提：先 `node_modules/.bin/tsdown`（或 pnpm run build）。加 `--live` 且环境
 * 变量 TAVILY_API_KEY（或 `~/.dsh/.credentials.yaml` 里的同名条目）可用时，额外打
 * 真实请求验证端到端（search + extract + map，会消耗 Tavily credits），默认不跑。
 */

import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { HarnessError } from '@deepseek-ai/dsh-error'
import { ToolArgsError, projectToolSchema } from '@deepseek-ai/dsh-tools'

import {
  apply,
  assertCrawlArgs,
  assertExtractArgs,
  assertMapArgs,
  assertToolsEnabled,
  buildCrawlBody,
  buildExtractBody,
  buildMapBody,
  buildSearchBody,
  capContent,
  Config,
  createToolRuntime,
  crawlPresentationMeta,
  defineCrawlTool,
  defineExtractTool,
  defineMapTool,
  extractPresentationMeta,
  inject,
  mapPresentationMeta,
  readConfig,
  renderCrawl,
  renderExtract,
  renderMap,
  TAVILY_EXTRACT_DEPTHS,
  TAVILY_EXTRACT_FORMATS,
  TAVILY_SEARCH_DEPTHS,
  TAVILY_SETTINGS_NAMESPACE,
  TAVILY_TIME_RANGES,
  TAVILY_TOOL_NAMES,
  TAVILY_TOPICS,
  TavilySearchProvider,
  TavilyToolError,
  toCrawlValue,
  toExtractValue,
  toMapValue,
  toProviderError,
  toProviderOptions,
  toSearchResult,
  toToolSettings,
  USER_AGENT,
  validateSection,
} from '../lib/index.js'
import {
  booleanText,
  CardForm,
  coerceDraft,
  credentialRefIn,
  credentialRefOf,
  en,
  FIELDS,
  fieldSpec,
  isValidDraft,
  stringOf,
  zh,
} from '../lib/card-model.js'

let failed = 0
const check = (ok, label) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`); if (!ok) failed++ }
const throws = (fn, label) => {
  try { fn(); check(false, `${label}（预期抛错但通过了）`) } catch { check(true, label) }
}
/** `fn` must reject/throw something `predicate` accepts; a silent pass is a FAIL. */
const rejectsWith = async (fn, predicate, label) => {
  try { await fn(); check(false, `${label}（预期抛错但通过了）`) } catch (error) { check(predicate(error), label) }
}
const throwsWith = (fn, predicate, label) => {
  try { fn(); check(false, `${label}（预期抛错但通过了）`) } catch (error) { check(predicate(error), label) }
}
/** Value comparison; object key order is ignored, array order is kept. */
const sameJson = (left, right) => JSON.stringify(left) === JSON.stringify(right)
const sameFields = (left, right) => sameJson(Object.entries(left).sort(), Object.entries(right).sort())
const isToolArgsError = error => error instanceof ToolArgsError
const isInvalidTavilyResponse = error => error instanceof TavilyToolError && error.code === 'TAVILY_INVALID_RESPONSE'

// ---- 1) schema：默认值与约束 ----
// 配置字段是 Volatile 引用（DSH 只把 volatile 字段投影成表单），默认值要经 readConfig 解包。
const resolved = Config({})
const defaults = readConfig(resolved)
check(
  Object.values(resolved).every(field => typeof field.get === 'function'),
  '全部配置字段都是 Volatile 引用(表单只投影 volatile 字段)',
)
check(defaults.baseURL === 'https://api.tavily.com', 'schema 提供 baseURL 默认值')
check(defaults.searchDepth === 'advanced', 'schema 提供 searchDepth 默认值')
check(defaults.maxResults === 7, 'schema 提供 maxResults 默认值')
check(defaults.topic === 'general', 'schema 提供 topic 默认值')
check(defaults.days === 0, 'schema 提供 days 默认值')
check(defaults.includeAnswer === false, 'schema 提供 includeAnswer 默认值')
check(defaults.snippetMaxChars === 600, 'schema 提供 snippetMaxChars 默认值')
check(defaults.apiKeyEnv === 'TAVILY_API_KEY', 'apiKeyEnv 默认指向 TAVILY_API_KEY')
check(Array.isArray(defaults.includeDomains) && defaults.includeDomains.length === 0, 'domain 列表默认空数组')
check(defaults.timeRange === undefined && defaults.startDate === undefined, '无默认的时间窗字段保持未设置')
check(defaults.toolsEnabled === true, 'schema 提供 toolsEnabled 默认值(开启)')
check(defaults.extractDepth === 'basic', 'schema 提供 extractDepth 默认值')
check(defaults.extractFormat === 'markdown', 'schema 提供 extractFormat 默认值')
check(defaults.timeoutSeconds === 120, 'schema 提供 timeoutSeconds 默认值')
check(defaults.contentMaxChars === 20000, 'schema 提供 contentMaxChars 默认值')
check(defaults.crawlLimit === 20, 'schema 提供 crawlLimit 默认值')
check(defaults.crawlMaxDepth === 2, 'schema 提供 crawlMaxDepth 默认值')
check(defaults.crawlMaxBreadth === 20, 'schema 提供 crawlMaxBreadth 默认值')
check(defaults.mapLimit === 50, 'schema 提供 mapLimit 默认值')
check(!Object.hasOwn(defaults, 'useMcp') && !Object.hasOwn(resolved, 'useMcp'), 'useMcp 配置字段已删除')
throws(() => Config({ searchDepth: 'nope' }), '非法 searchDepth 被拒绝')
throws(() => Config({ topic: 'sport' }), '非法 topic 被拒绝')
throws(() => Config({ maxResults: 99 }), 'maxResults 超上限被拒绝')
throws(() => Config({ maxResults: 0 }), 'maxResults 低于下限被拒绝')
throws(() => Config({ snippetMaxChars: 4 }), 'snippetMaxChars 过小被拒绝')
throws(() => Config({ startDate: '2026/01/01' }), '非 YYYY-MM-DD 日期被拒绝')
throws(() => Config({ chunksPerSource: 4 }), 'chunksPerSource 超范围被拒绝')
throws(() => Config({ toolsEnabled: 'yes' }), 'toolsEnabled 只接受 boolean')
throws(() => Config({ extractDepth: 'deep' }), '非法 extractDepth 被拒绝')
throws(() => Config({ extractFormat: 'html' }), '非法 extractFormat 被拒绝')
throws(() => Config({ timeoutSeconds: 4 }), 'timeoutSeconds 低于下限被拒绝')
throws(() => Config({ timeoutSeconds: 301 }), 'timeoutSeconds 超上限被拒绝')
throws(() => Config({ contentMaxChars: 999 }), 'contentMaxChars 低于下限被拒绝')
throws(() => Config({ crawlLimit: 0 }), 'crawlLimit 低于下限被拒绝')
throws(() => Config({ crawlLimit: 101 }), 'crawlLimit 超上限被拒绝')
throws(() => Config({ crawlMaxDepth: 6 }), 'crawlMaxDepth 超上限被拒绝')
throws(() => Config({ crawlMaxBreadth: 501 }), 'crawlMaxBreadth 超上限被拒绝')
throws(() => Config({ mapLimit: 0 }), 'mapLimit 低于下限被拒绝')
throws(() => Config({ mapLimit: 501 }), 'mapLimit 超上限被拒绝')

// ---- 2) 投影 ----
const project = (patch) => toProviderOptions(readConfig(Config(patch)))
const base = project({})
check(base.maxResults === 7 && base.searchDepth === 'advanced', '投影保留默认值')
check(base.apiKey === undefined, '未配置字面 key 时投影不含 apiKey')
check(base.apiKeyEnv === 'TAVILY_API_KEY', '投影带出 credential 引用')
check(project({ apiKey: '' }).apiKey === undefined, '空字符串字面 key 视为未设置')
check(project({ apiKey: 'tvly-x' }).apiKey === 'tvly-x', '字面 key 被投影')
check(project({ timeRange: 'week' }).timeRange === 'week', 'timeRange 被投影')
check(project({ snippetMaxChars: 120 }).snippetMaxChars === 120, 'snippetMaxChars 被投影')
check(!Object.hasOwn(base, 'useMcp'), 'toProviderOptions 不再含 useMcp')
check(
  ['toolsEnabled', 'extractDepth', 'extractFormat', 'timeoutSeconds', 'contentMaxChars',
    'crawlLimit', 'crawlMaxDepth', 'crawlMaxBreadth', 'mapLimit']
    .every(field => !Object.hasOwn(base, field)),
  'provider 选项不夹带原生工具字段',
)

// ---- 3) 请求体 ----
const body = (request, patch) => buildSearchBody(request, project(patch))
check(body({ query: 'q' }, {}).max_results === 7, '请求未给上限时用配置值')
check(body({ query: 'q', maxResults: 3 }, {}).max_results === 3, '请求要更少时尊重请求')
check(body({ query: 'q', maxResults: 20 }, { maxResults: 7 }).max_results === 7, '请求要更多时被配置封顶')
check(body({ query: 'q' }, { timeRange: 'month', days: 3 }).time_range === 'month', 'timeRange 优先于 days')
check(body({ query: 'q' }, { timeRange: 'month', days: 3 }).days === undefined, 'timeRange 生效时不发 days')
check(body({ query: 'q' }, { days: 3 }).days === 3, '仅配置 days 时发出 days')
check(body({ query: 'q' }, { days: 0 }).days === undefined, 'days=0 表示不设窗口，不出现在请求里')
check(body({ query: 'q' }, {}).include_domains === undefined, '空 includeDomains 不出现在请求里')
check(body({ query: 'q' }, { includeDomains: ['a.com'] }).include_domains?.[0] === 'a.com', 'includeDomains 有值时发出')
check(body({ query: 'q' }, { excludeDomains: ['b.com'] }).exclude_domains?.[0] === 'b.com', 'excludeDomains 有值时发出')
check(body({ query: 'q' }, { includeAnswer: true }).include_answer === true, 'include_answer 跟随配置')
check(body({ query: 'q' }, {}).include_raw_content === false, 'raw content 恒为 false')
check(body({ query: 'hello' }, {}).query === 'hello', 'query 原样透传')

// ---- 4) 响应归一化 ----
const options = project({ snippetMaxChars: 16 })
const mapped = toSearchResult({
  answer: 'summary',
  results: [
    { url: 'https://a.example', title: 'A', content: 'x'.repeat(20) },
    { url: '', title: 'no url', content: 'dropped' },
    { title: 'also dropped' },
    { url: 'https://d.example', content: 'short' },
  ],
}, options)
check(mapped.sources.length === 2, '无 URL 的结果被丢弃（4 条进 2 条出）')
check(mapped.sources[0].url === 'https://a.example', '源 URL 原样保留')
check(mapped.sources[0].snippet.length === 16 && mapped.sources[0].snippet.endsWith('…'), 'snippet 按 snippetMaxChars 截断并带省略号')
check(mapped.sources[1].title === undefined, '空 title 不出现')
check(mapped.sources[1].snippet === 'short', '短 snippet 不被改动')
check(mapped.content === '**Answer:** summary', 'answer 加 **Answer:** 标签')
check(mapped.truncated === false, 'truncated 由 seam 拥有，provider 恒为 false')
const noAnswer = toSearchResult({ results: [] }, options)
check(noAnswer.content === undefined, '无 answer 时 content 不出现')
check(toSearchResult({ answer: '' }, options).content === undefined, '空 answer 视为无 answer')

// ---- 5) 写入期校验 ----
throws(() => validateSection({ baseURL: 'not-a-url' }), '相对 baseURL 被拒绝')
throws(() => validateSection({ startDate: '2026-02-01', endDate: '2026-01-01' }), '倒置日期窗口被拒绝')
validateSection({ baseURL: 'http://127.0.0.1:8080', startDate: '2026-01-01', endDate: '2026-02-01' })
check(true, '合法 section 通过校验')
check(TAVILY_SETTINGS_NAMESPACE === 'web-search-tavily', '命名空间保持 web-search-tavily')

// ---- 6) 工具设置投影 ----
// 工具调用读的是配置的一个快照：只投影工具需要的字段，缺省值在投影里补齐。
const TOOL_SETTINGS_DEFAULTS = {
  baseURL: 'https://api.tavily.com',
  apiKeyEnv: 'TAVILY_API_KEY',
  toolsEnabled: true,
  extractDepth: 'basic',
  extractFormat: 'markdown',
  timeoutSeconds: 120,
  contentMaxChars: 20000,
  crawlLimit: 20,
  crawlMaxDepth: 2,
  crawlMaxBreadth: 20,
  mapLimit: 50,
}
const defaultToolSettings = toToolSettings(defaults)
check(sameFields(defaultToolSettings, TOOL_SETTINGS_DEFAULTS), 'toToolSettings 默认值与 schema 默认值逐字段一致')
check(sameFields(toToolSettings({}), TOOL_SETTINGS_DEFAULTS), 'toToolSettings 对空 section 也补齐全部默认值')
const configuredToolSettings = toToolSettings(readConfig(Config({
  apiKeyEnv: 'MY_TAVILY_KEY',
  toolsEnabled: false,
  extractDepth: 'advanced',
  extractFormat: 'text',
  timeoutSeconds: 30,
  contentMaxChars: 5000,
  crawlLimit: 5,
  crawlMaxDepth: 3,
  crawlMaxBreadth: 50,
  mapLimit: 10,
})))
check(
  sameFields(configuredToolSettings, {
    baseURL: 'https://api.tavily.com',
    apiKeyEnv: 'MY_TAVILY_KEY',
    toolsEnabled: false,
    extractDepth: 'advanced',
    extractFormat: 'text',
    timeoutSeconds: 30,
    contentMaxChars: 5000,
    crawlLimit: 5,
    crawlMaxDepth: 3,
    crawlMaxBreadth: 50,
    mapLimit: 10,
  }),
  'toToolSettings 跟随配置覆盖',
)
check(!Object.hasOwn(toToolSettings({ apiKey: '' }), 'apiKey'), '空字符串字面 key 不进入工具设置')
check(toToolSettings({ apiKey: 'tvly-x' }).apiKey === 'tvly-x', '字面 key 进入工具设置')
check(
  ['maxResults', 'searchDepth', 'topic', 'includeAnswer', 'days', 'timeRange', 'startDate', 'endDate',
    'includeDomains', 'excludeDomains', 'chunksPerSource', 'snippetMaxChars']
    .every(field => !Object.hasOwn(defaultToolSettings, field)),
  '工具设置不夹带搜索侧字段',
)

// ---- 7) 原生工具定义：schema 投影 + 注册接线 ----
// 7a) 定义本身用纯运行时替身声明：settings 只读、post 不联网。
/** A runtime double: no credential seam, no network; `post` replies with canned data. */
const fakeToolRuntime = (settings = defaultToolSettings, post = async () => ({})) => ({
  settings: () => settings,
  post,
})
const pureExtractTool = defineExtractTool(fakeToolRuntime())
const pureMapTool = defineMapTool(fakeToolRuntime())
const pureCrawlTool = defineCrawlTool(fakeToolRuntime())
const toolFor = { extract: pureExtractTool, map: pureMapTool, crawl: pureCrawlTool }
const schemaOf = definition => projectToolSchema(definition, true)
const hasRequired = (schema, keys) => Array.isArray(schema.required) && keys.every(key => schema.required.includes(key))

check(
  Object.keys(TAVILY_TOOL_NAMES).length === 3
  && sameJson(TAVILY_TOOL_NAMES, { extract: 'tavily_extract', map: 'tavily_map', crawl: 'tavily_crawl' }),
  'TAVILY_TOOL_NAMES 只含三个原生工具且名字固定',
)
check(inject.includes('web') && inject.includes('tools'), 'inject 声明 web 与 tools 两个服务')
check(
  Object.entries(toolFor).every(([key, definition]) => {
    const schema = schemaOf(definition)
    return schema.name === TAVILY_TOOL_NAMES[key] && typeof schema.description === 'string' && schema.description.length > 0
  }),
  '三个工具投影后的 name 与 TAVILY_TOOL_NAMES 一致且描述非空',
)
const extractSchema = schemaOf(pureExtractTool)
check(
  Object.keys(extractSchema).every(key => ['name', 'description', 'parameters', 'deferLoading'].includes(key)),
  'projectToolSchema 只投影模型可见字段(不带 execute/host/timeoutMs)',
)
check(extractSchema.parameters !== pureExtractTool.parameters && sameJson(extractSchema.parameters, pureExtractTool.parameters), '投影返回参数快照而不是注册对象本体')
check(sameJson(JSON.parse(JSON.stringify(extractSchema)), extractSchema), '投影结果本身可 JSON 序列化')
check(extractSchema.parameters.type === 'object', 'extract 参数根是 object schema')
check(hasRequired(extractSchema.parameters, ['urls']) && extractSchema.parameters.required.length === 1, 'extract 只要求 urls')
check(extractSchema.parameters.properties?.urls?.type === 'array' && extractSchema.parameters.properties?.urls?.items?.type === 'string', 'extract 的 urls 是字符串数组')
check(sameJson(extractSchema.parameters.properties?.depth?.enum, [...TAVILY_EXTRACT_DEPTHS]), 'extract 的 depth 枚举与宿主词汇表一致')
check(sameJson(extractSchema.parameters.properties?.format?.enum, [...TAVILY_EXTRACT_FORMATS]), 'extract 的 format 枚举与宿主词汇表一致')
const mapSchema = schemaOf(pureMapTool)
check(hasRequired(mapSchema.parameters, ['url']) && mapSchema.parameters.properties?.url?.type === 'string', 'map 要求单个 url')
check(mapSchema.parameters.properties?.maxDepth?.type === 'integer' && mapSchema.parameters.properties?.limit?.type === 'integer', 'map 的边界参数是 integer')
const crawlSchema = schemaOf(pureCrawlTool)
check(hasRequired(crawlSchema.parameters, ['url']) && crawlSchema.parameters.properties?.url?.type === 'string', 'crawl 要求单个 url')
check(crawlSchema.parameters.properties?.maxDepth?.type === 'integer' && crawlSchema.parameters.properties?.limit?.type === 'integer', 'crawl 的边界参数是 integer')
check(pureExtractTool.output.schema.additionalProperties === false, 'extract 输出 schema 封闭(additionalProperties:false)')
check(hasRequired(pureExtractTool.output.schema, ['results', 'failed', 'truncated']), 'extract 输出要求 results/failed/truncated')
check(pureExtractTool.output.schema.properties?.results?.items?.additionalProperties === false, 'extract 输出条目 schema 也封闭')
check(pureMapTool.output.schema.additionalProperties === false, 'map 输出 schema 封闭(additionalProperties:false)')
check(hasRequired(pureMapTool.output.schema, ['baseUrl', 'urls', 'truncated']), 'map 输出要求 baseUrl/urls/truncated')
check(pureCrawlTool.output.schema.additionalProperties === false, 'crawl 输出 schema 封闭(additionalProperties:false)')
check(hasRequired(pureCrawlTool.output.schema, ['baseUrl', 'pages', 'truncated']), 'crawl 输出要求 baseUrl/pages/truncated')
check(pureCrawlTool.output.schema.properties?.pages?.items?.additionalProperties === false, 'crawl 输出条目 schema 也封闭')
check(
  Object.values(toolFor).every(definition => typeof definition.execute === 'function'
    && typeof definition.output.render === 'function'
    && typeof definition.output.presentationMeta === 'function'
    && definition.host === 'independent'),
  '三个工具都可执行、声明 render/presentationMeta 且 host=independent',
)
check(pureExtractTool.isConcurrencySafe({ urls: ['https://example.com'] }) === true, '合法调用被判定为可并行')
check(pureExtractTool.isConcurrencySafe({}) === false, 'schema 非法参数下不声明可并行')

// 7b) 注册接线：apply 必须把 provider 与三个工具分别注册到对应服务。
const registeredProviders = []
const registeredTools = []
const registrationCtx = {
  web: { registerSearchProvider: provider => registeredProviders.push(provider) },
  tools: { register: definition => registeredTools.push(definition) },
  get: () => undefined,
}
apply(registrationCtx, Config({}))
check(registeredProviders.length === 1 && registeredProviders[0].id === 'tavily', 'apply 把搜索 provider 注册进 web seam')
check(
  sameJson(registeredTools.map(definition => definition.name),
    [TAVILY_TOOL_NAMES.extract, TAVILY_TOOL_NAMES.map, TAVILY_TOOL_NAMES.crawl]),
  'apply 按 extract/map/crawl 注册三个原生工具',
)
check(
  registeredTools.every(definition => typeof definition.execute === 'function'
    && definition.output?.schema?.additionalProperties === false),
  '注册出去的是可直接执行且输出 schema 封闭的完整定义',
)

// ---- 8) 工具参数校验 ----
const twentyUrls = Array.from({ length: 20 }, (_, index) => `https://example.com/${index}`)
const twentyOneUrls = [...twentyUrls, 'https://example.com/20']
throwsWith(
  () => assertExtractArgs({ urls: [] }),
  isToolArgsError,
  'assertExtractArgs 拒绝空 urls(ToolArgsError)',
)
throwsWith(
  () => assertExtractArgs({ urls: twentyOneUrls }),
  error => isToolArgsError(error) && error.message.includes('at most 20'),
  'assertExtractArgs 拒绝 21 个 URL 并说明上限',
)
assertExtractArgs({ urls: twentyUrls })
check(true, 'assertExtractArgs 接受 20 个 URL')
assertExtractArgs({ urls: ['https://example.com', 'http://example.com', 'https://example.com:8443/a'] })
check(true, 'assertExtractArgs 接受 http/https 与端口')
for (const url of ['example.com', 'ftp://example.com', 'javascript:alert(1)', '', 'file:///etc/passwd']) {
  throwsWith(() => assertExtractArgs({ urls: [url] }), isToolArgsError, `assertExtractArgs 拒绝非 http(s) URL（${JSON.stringify(url)}）`)
}
throwsWith(
  () => assertExtractArgs({ urls: ['https://ok.example', 'nope'] }),
  error => isToolArgsError(error) && error.violations?.length === 1,
  'assertExtractArgs 逐项报告非法 URL（带 violations 明细）',
)

assertMapArgs({ url: 'https://example.com' })
check(true, 'assertMapArgs 接受最小参数')
assertMapArgs({ url: 'https://example.com', maxDepth: 5, limit: 1 })
check(true, 'assertMapArgs 接受边界参数(maxDepth=5/limit=1)')
throwsWith(() => assertMapArgs({ url: 'example.com' }), isToolArgsError, 'assertMapArgs 拒绝非绝对 url')
for (const maxDepth of [0, 6, 2.5, -1]) {
  throwsWith(() => assertMapArgs({ url: 'https://example.com', maxDepth }), isToolArgsError, `assertMapArgs 拒绝越界 maxDepth=${maxDepth}`)
}
for (const limit of [0, -1, 1.5]) {
  throwsWith(() => assertMapArgs({ url: 'https://example.com', limit }), isToolArgsError, `assertMapArgs 拒绝非法 limit=${limit}`)
}

assertCrawlArgs({ url: 'https://example.com' })
check(true, 'assertCrawlArgs 接受最小参数')
assertCrawlArgs({ url: 'https://example.com', maxDepth: 5, limit: 100 })
check(true, 'assertCrawlArgs 接受边界参数(maxDepth=5/limit=100)')
throwsWith(() => assertCrawlArgs({ url: 'nope' }), isToolArgsError, 'assertCrawlArgs 拒绝非绝对 url')
for (const maxDepth of [0, 6, 2.5, -1]) {
  throwsWith(() => assertCrawlArgs({ url: 'https://example.com', maxDepth }), isToolArgsError, `assertCrawlArgs 拒绝越界 maxDepth=${maxDepth}`)
}
for (const limit of [0, 101, 1.5]) {
  throwsWith(() => assertCrawlArgs({ url: 'https://example.com', limit }), isToolArgsError, `assertCrawlArgs 拒绝非法 limit=${limit}`)
}

// ---- 9) 工具请求体 ----
const withSettings = patch => toToolSettings({ ...defaults, ...patch })
check(
  sameJson(buildExtractBody({ urls: ['https://example.com'] }, defaultToolSettings), {
    urls: ['https://example.com'],
    extract_depth: 'basic',
    format: 'markdown',
  }),
  'extract body 缺省取设置值且不带 query',
)
check(
  sameJson(
    buildExtractBody({ urls: ['https://example.com'], query: 'rank', depth: 'advanced', format: 'text' }, defaultToolSettings),
    { urls: ['https://example.com'], query: 'rank', extract_depth: 'advanced', format: 'text' },
  ),
  'extract body 用参数覆盖设置',
)
check(!Object.hasOwn(buildExtractBody({ urls: ['https://example.com'], query: '' }, defaultToolSettings), 'query'), '空 query 不出现在 extract body')

const mapBudget = withSettings({ mapLimit: 3, crawlMaxDepth: 3, crawlMaxBreadth: 7 })
check(
  sameJson(buildMapBody({ url: 'https://example.com' }, mapBudget), {
    url: 'https://example.com',
    max_depth: 3,
    max_breadth: 7,
    limit: 3,
  }),
  'map body 缺省取设置(crawlMaxDepth/crawlMaxBreadth/mapLimit)',
)
check(
  sameJson(buildMapBody({ url: 'https://example.com', instructions: 'docs', maxDepth: 1 }, mapBudget), {
    url: 'https://example.com',
    instructions: 'docs',
    max_depth: 1,
    max_breadth: 7,
    limit: 3,
  }),
  'map body 用参数覆盖深度与 instructions;limit 仍受配置上限约束',
)
check(buildMapBody({ url: 'https://example.com', limit: 10 }, mapBudget).limit === 3, 'map body 的 limit 被配置上限压到 3（参数不得越权）')
check(buildMapBody({ url: 'https://example.com', limit: 1 }, mapBudget).limit === 1, 'map body 允许参数要更少(limit=1)')
check(!Object.hasOwn(buildMapBody({ url: 'https://example.com', instructions: '' }, mapBudget), 'instructions'), '空 instructions 不出现在 map body')
check(buildMapBody({ url: 'https://example.com', limit: 999 }, withSettings({ mapLimit: 500 })).limit === 500, 'map body 的 limit 不超过 Tavily 硬上限 500')

const crawlBudget = withSettings({
  crawlLimit: 2,
  crawlMaxDepth: 3,
  crawlMaxBreadth: 7,
  timeoutSeconds: 45,
  extractDepth: 'advanced',
  extractFormat: 'text',
})
check(
  sameJson(buildCrawlBody({ url: 'https://example.com' }, crawlBudget), {
    url: 'https://example.com',
    max_depth: 3,
    max_breadth: 7,
    limit: 2,
    extract_depth: 'advanced',
    format: 'text',
    timeout: 45,
  }),
  'crawl body 缺省取设置(深度/广度/页面预算/抽取深度与格式/超时)',
)
check(
  sameJson(buildCrawlBody({ url: 'https://example.com', instructions: 'find', maxDepth: 1 }, crawlBudget), {
    url: 'https://example.com',
    instructions: 'find',
    max_depth: 1,
    max_breadth: 7,
    limit: 2,
    extract_depth: 'advanced',
    format: 'text',
    timeout: 45,
  }),
  'crawl body 用参数覆盖深度与 instructions;limit 仍受配置上限约束',
)
check(buildCrawlBody({ url: 'https://example.com', limit: 10 }, crawlBudget).limit === 2, 'crawl body 的 limit 被配置上限压到 2（参数不得越权）')
check(buildCrawlBody({ url: 'https://example.com', limit: 1 }, crawlBudget).limit === 1, 'crawl body 允许参数要更少(limit=1)')
check(
  [5, 10, 120, 150, 300]
    .map(timeoutSeconds => buildCrawlBody({ url: 'https://example.com' }, withSettings({ timeoutSeconds })).timeout)
    .join(',') === '10,10,120,150,150',
  'crawl body 的 timeout 夹在 Tavily 的 10–150 区间',
)
check(!Object.hasOwn(buildCrawlBody({ url: 'https://example.com' }, crawlBudget), 'query'), 'crawl body 不携带 extract 的 query')

// ---- 10) 工具 execute 接线 ----
// 10a) 假 transport：execute 必须把 body/settings/signal 原样交给 transport，产出 canonical value。
/** A recording runtime double: replies with `reply`, or throws `failure` instead. */
function recordingToolRuntime({ settings = defaultToolSettings, reply = {}, failure } = {}) {
  const calls = []
  return {
    calls,
    runtime: {
      settings: () => settings,
      async post(path, requestBody, callSettings, signal) {
        calls.push({ path, body: requestBody, settings: callSettings, signal })
        if (failure !== undefined) throw failure
        return reply
      },
    },
  }
}

const extractRecorder = recordingToolRuntime({
  reply: {
    results: [{ url: 'https://a.example', raw_content: 'alpha' }],
    failed_results: [{ url: 'https://b.example', error: 'blocked' }],
  },
})
const abortController = new AbortController()
const extractValue = await defineExtractTool(extractRecorder.runtime).execute(
  { urls: ['https://a.example', 'https://b.example'] },
  { signal: abortController.signal },
)
check(extractRecorder.calls.length === 1 && extractRecorder.calls[0].path === '/extract', 'execute 只向 /extract 发一次请求')
check(
  sameJson(extractRecorder.calls[0].body,
    buildExtractBody({ urls: ['https://a.example', 'https://b.example'] }, defaultToolSettings)),
  'execute 发出的 body 由 buildExtractBody 构造',
)
check(extractRecorder.calls[0].settings === defaultToolSettings, 'execute 把本次调用的设置快照交给 transport')
check(extractRecorder.calls[0].signal === abortController.signal, 'execute 把调用方 signal 转发给 transport')
check(
  sameJson(extractValue, {
    results: [{ url: 'https://a.example', content: 'alpha', truncated: false }],
    failed: [{ url: 'https://b.example', error: 'blocked' }],
    truncated: false,
  }),
  'execute 用 toExtractValue 产出 canonical value',
)

const mapRecorder = recordingToolRuntime({
  settings: withSettings({ mapLimit: 3 }),
  reply: { base_url: 'https://example.com', results: ['https://example.com/a', 'https://example.com/b', 'https://example.com/c'] },
})
const mapValue = await defineMapTool(mapRecorder.runtime).execute({ url: 'https://example.com', limit: 10 }, {})
check(mapRecorder.calls[0].path === '/map' && mapRecorder.calls[0].body.limit === 3, 'execute 的 map limit 被配置上限压到 3（参数 10 不得越权）')
check(mapValue.urls.length === 3 && mapValue.truncated === true, 'map 响应达到预算 → truncated=true')

const crawlRecorder = recordingToolRuntime({
  settings: withSettings({ crawlLimit: 2, timeoutSeconds: 300, extractDepth: 'advanced', extractFormat: 'text' }),
  reply: { base_url: 'https://example.com', results: [{ url: 'https://example.com/a', raw_content: 'page' }] },
})
const crawlValue = await defineCrawlTool(crawlRecorder.runtime).execute({ url: 'https://example.com', limit: 10 }, {})
check(crawlRecorder.calls[0].path === '/crawl', 'execute 只向 /crawl 发请求')
check(crawlRecorder.calls[0].body.limit === 2 && crawlRecorder.calls[0].body.timeout === 150, 'execute 的 crawl body 用配置页面上限与 10–150 超时')
check(sameJson(crawlValue, {
  baseUrl: 'https://example.com',
  pages: [{ url: 'https://example.com/a', content: 'page', truncated: false }],
  truncated: false,
}), 'execute 用 toCrawlValue 产出 canonical value')

const disabledRecorder = recordingToolRuntime({ settings: withSettings({ toolsEnabled: false }) })
await rejectsWith(
  () => defineExtractTool(disabledRecorder.runtime).execute({ urls: ['https://example.com'] }, {}),
  error => error instanceof TavilyToolError && error.code === 'TAVILY_TOOLS_DISABLED',
  'toolsEnabled=false 时 execute 抛 TAVILY_TOOLS_DISABLED',
)
check(disabledRecorder.calls.length === 0, '被禁用的工具不发起任何请求')
throwsWith(
  () => assertToolsEnabled(withSettings({ toolsEnabled: false })),
  error => error instanceof TavilyToolError && error.code === 'TAVILY_TOOLS_DISABLED',
  'assertToolsEnabled 在关闭时抛 TAVILY_TOOLS_DISABLED',
)
assertToolsEnabled(defaultToolSettings)
check(true, 'assertToolsEnabled 在开启时放行')

const invalidRecorder = recordingToolRuntime()
await rejectsWith(
  () => defineExtractTool(invalidRecorder.runtime).execute({ urls: [] }, {}),
  isToolArgsError,
  '空 urls 在 execute 处被 ToolArgsError 拒绝',
)
await rejectsWith(
  () => defineMapTool(invalidRecorder.runtime).execute({}, {}),
  isToolArgsError,
  '缺 url 的 map 参数被 schema 校验拒绝',
)
await rejectsWith(
  () => defineCrawlTool(invalidRecorder.runtime).execute({ url: 'https://example.com', limit: 101 }, {}),
  isToolArgsError,
  '越界 limit 的 crawl 参数被 ToolArgsError 拒绝',
)
check(invalidRecorder.calls.length === 0, '参数非法时不发起任何请求')

const transportError = new TavilyToolError('Tavily API error (HTTP 429)', 'TAVILY_HTTP_ERROR')
const failingRecorder = recordingToolRuntime({ failure: transportError })
await rejectsWith(
  () => defineExtractTool(failingRecorder.runtime).execute({ urls: ['https://example.com'] }, {}),
  error => error === transportError,
  'transport 抛出的 TavilyToolError 原样上抛',
)

// 10b) createToolRuntime：真实 transport 的凭证、HTTP 错误词汇与取消传播（假 fetch，不联网）。
/** Run `run` while `fetch` is replaced by `impl`; records every call and always restores. */
async function withFetch(impl, run) {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    const call = { url: String(url), init }
    calls.push(call)
    return impl(call)
  }
  try {
    return { result: await run(), calls }
  } finally {
    globalThis.fetch = originalFetch
  }
}
/** Settle a promise into `{ value }` / `{ error }` so an expected rejection stays a PASS. */
const capture = async (thunk) => {
  try { return { value: await thunk() } } catch (error) { return { error } }
}
const jsonResponse = payload => new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } })

const keylessRuntime = createToolRuntime({ settings: () => defaultToolSettings, apiKey: async () => undefined })
await rejectsWith(
  () => keylessRuntime.post('/extract', { urls: ['https://example.com'] }, defaultToolSettings),
  error => error instanceof TavilyToolError && error.code === 'TAVILY_KEY_MISSING',
  'createToolRuntime 无 key 时抛 TAVILY_KEY_MISSING',
)

const literalSettings = { ...defaultToolSettings, apiKey: 'tvly-literal' }
const literalKeyRuntime = createToolRuntime({
  settings: () => literalSettings,
  apiKey: async () => { throw new Error('字面 key 存在时不应再解析凭证引用') },
})
const literalKeyCall = await withFetch(
  () => jsonResponse({ results: [{ url: 'https://example.com', raw_content: 'body' }], failed_results: [] }),
  () => capture(() => literalKeyRuntime.post('/extract', { urls: ['https://example.com'] }, literalSettings)),
)
check(literalKeyCall.calls.length === 1 && literalKeyCall.calls[0].url === 'https://api.tavily.com/extract', 'createToolRuntime POST 到 {baseURL}{path}')
check(literalKeyCall.calls[0]?.init.method === 'POST' && literalKeyCall.calls[0]?.init.redirect === 'error', 'transport 用 POST 且拒绝重定向(不让 token 重放)')
check(literalKeyCall.calls[0]?.init.headers.authorization === 'Bearer tvly-literal', 'transport 用字面 key 发 Bearer')
check(literalKeyCall.calls[0]?.init.headers['user-agent'] === USER_AGENT, 'transport 带插件 User-Agent')
check(sameJson(literalKeyCall.result.value, { results: [{ url: 'https://example.com', raw_content: 'body' }], failed_results: [] }), 'transport 返回解码后的 JSON')

const keyedRuntime = createToolRuntime({ settings: () => defaultToolSettings, apiKey: async () => 'tvly-secret' })
const httpErrorCall = await withFetch(
  () => new Response(JSON.stringify({ detail: 'quota exceeded' }), { status: 429 }),
  () => capture(() => keyedRuntime.post('/extract', {}, defaultToolSettings)),
)
check(
  httpErrorCall.result.error instanceof TavilyToolError
  && httpErrorCall.result.error.code === 'TAVILY_HTTP_ERROR'
  && httpErrorCall.result.error.message.includes('quota exceeded'),
  'HTTP 非 2xx → TAVILY_HTTP_ERROR 并保留响应 detail',
)
const badBodyCall = await withFetch(
  () => new Response('not json', { status: 200 }),
  () => capture(() => keyedRuntime.post('/extract', {}, defaultToolSettings)),
)
check(
  badBodyCall.result.error instanceof TavilyToolError && badBodyCall.result.error.code === 'TAVILY_INVALID_RESPONSE',
  '响应体不是 JSON → TAVILY_INVALID_RESPONSE',
)
const abortedController = new AbortController()
abortedController.abort()
const abortedCall = await withFetch(
  () => { throw new DOMException('aborted', 'AbortError') },
  () => capture(() => keyedRuntime.post('/extract', {}, defaultToolSettings, abortedController.signal)),
)
check(
  abortedCall.result.error instanceof DOMException && abortedCall.result.error.name === 'AbortError',
  '调用方取消原样传播(不包装成 TavilyToolError)',
)

// ---- 11) 工具响应映射 ----
const mixedExtract = toExtractValue({
  response_time: 0.2,
  results: [
    { url: 'https://a.example', raw_content: 'A' },
    { raw_content: 'no url, dropped' },
    { url: 'https://b.example' },
  ],
  failed_results: [
    { url: 'https://bad.example', error: 'timeout' },
    { error: 'no url, dropped' },
  ],
}, 1000)
check(mixedExtract.results.length === 2, 'extract 丢弃无 url 的成功条目')
check(mixedExtract.results[1].content === '' && mixedExtract.results[1].truncated === false, '缺 raw_content 时内容为空串且不算截断')
check(mixedExtract.failed.length === 1 && mixedExtract.failed[0].error === 'timeout', 'extract 保留失败条目并丢弃无 url 的失败条目')
check(mixedExtract.truncated === false, 'extract 无截断时 truncated=false')
const cappedExtract = toExtractValue({ results: [{ url: 'https://a.example', raw_content: 'z'.repeat(50) }], failed_results: [] }, 20)
check(cappedExtract.results[0].content.length === 20 && cappedExtract.results[0].content.endsWith('…') && cappedExtract.results[0].truncated, 'extract 按 maxChars 截断(含省略号)并标记页面截断')
check(cappedExtract.truncated === true, 'extract 任一页面截断 → 整体 truncated=true')
const atLimitExtract = toExtractValue({ results: [{ url: 'https://a.example', raw_content: 'x'.repeat(20) }], failed_results: [] }, 20)
check(atLimitExtract.results[0].truncated === false && atLimitExtract.results[0].content.length === 20, '正好等于上限不截断')
check(sameJson(capContent('abc', 3), { content: 'abc', truncated: false }) && sameJson(capContent('abcdef', 4), { content: 'abc…', truncated: true }), 'capContent 的截断口径与映射一致')

const mixedMap = toMapValue({ base_url: 'https://docs.example', results: ['https://a', 42, null, { url: 'https://x' }, 'https://b'] }, 2)
check(sameJson(mixedMap, { baseUrl: 'https://docs.example', urls: ['https://a', 'https://b'], truncated: true }), 'map 过滤非字符串并保留 base_url;达到 limit → truncated=true')
check(toMapValue({ results: ['https://a'] }, 5).truncated === false, 'map 未达 limit → truncated=false')
check(toMapValue({ results: [] }, 1).baseUrl === '' && toMapValue({ results: [] }, 1).truncated === false, 'map 缺 base_url 时回落空串')

const mixedCrawl = toCrawlValue({
  base_url: 'https://example.com',
  results: [
    { url: 'https://example.com/a', raw_content: 'A'.repeat(40) },
    { url: 7 },
    { url: 'https://example.com/b', raw_content: 'B' },
  ],
}, 20, 5)
check(mixedCrawl.pages.length === 2, 'crawl 丢弃无字符串 url 的条目')
check(mixedCrawl.pages[0].content.length === 20 && mixedCrawl.pages[0].truncated === true, 'crawl 按 maxChars 截断页面内容')
check(mixedCrawl.truncated === true, 'crawl 任一页面截断 → 整体 truncated=true')
check(toCrawlValue({ results: [{ url: 'https://a', raw_content: 'short' }] }, 100, 10).truncated === false, 'crawl 未达 limit 且未截断 → truncated=false')
check(toCrawlValue({ results: [{ url: 'https://a' }, { url: 'https://b' }] }, 100, 2).truncated === true, 'crawl 页面数达到 limit → truncated=true')
check(toCrawlValue({ results: [] }, 100, 10).baseUrl === '', 'crawl 缺 base_url 时回落空串')

for (const [label, fn] of [
  ['extract 返回 null', () => toExtractValue(null, 10)],
  ['extract 缺 results', () => toExtractValue({ failed_results: [] }, 10)],
  ['extract 缺 failed_results', () => toExtractValue({ results: [] }, 10)],
  ['extract results 不是数组', () => toExtractValue({ results: 'nope', failed_results: [] }, 10)],
  ['map 返回 null', () => toMapValue(null, 10)],
  ['map results 不是数组', () => toMapValue({ results: {} }, 10)],
  ['crawl 返回 null', () => toCrawlValue(null, 10, 5)],
  ['crawl results 不是数组', () => toCrawlValue({ results: 42 }, 10, 5)],
]) throwsWith(fn, isInvalidTavilyResponse, `${label} → TavilyToolError(TAVILY_INVALID_RESPONSE)`)

// ---- 12) 工具渲染与 presentationMeta ----
const renderValue = toExtractValue({
  results: [
    { url: 'https://a.example', raw_content: 'alpha' },
    { url: 'https://b.example', raw_content: 'bravo' },
  ],
  failed_results: [{ url: 'https://bad.example', error: 'blocked' }],
}, 100)
const extractBlocks = renderExtract(renderValue)
check(Array.isArray(extractBlocks) && extractBlocks.length === 1 && extractBlocks[0].type === 'text' && typeof extractBlocks[0].text === 'string', 'renderExtract 返回单个 text block')
const extractText = extractBlocks[0].text
check(extractText.includes('2 succeeded, 1 failed'), 'extract 渲染带成功/失败数量')
check(extractText.includes('https://a.example') && extractText.includes('https://b.example'), 'extract 渲染带每个成功 URL 与内容')
check(extractText.includes('Failed URLs:') && extractText.includes('- https://bad.example: blocked'), 'extract 渲染带失败 URL 列表')
check(!/[❯\u001b]/.test(extractText), 'extract 渲染文本不含 UI 标记/ANSI')

const renderMapValue = toMapValue({ base_url: 'https://docs.example', results: ['https://docs.example/a', 'https://docs.example/b'] }, 5)
const mapBlocks = renderMap(renderMapValue)
check(mapBlocks.length === 1 && mapBlocks[0].type === 'text', 'renderMap 返回单个 text block')
check(mapBlocks[0].text.includes('2 URLs') && mapBlocks[0].text.includes('https://docs.example/a') && mapBlocks[0].text.includes('https://docs.example/b'), 'map 渲染带数量与每个 URL')
check(!/[❯\u001b]/.test(mapBlocks[0].text), 'map 渲染文本不含 UI 标记/ANSI')

const renderCrawlValue = toCrawlValue({
  base_url: 'https://example.com',
  results: [
    { url: 'https://example.com/a', raw_content: 'page one' },
    { url: 'https://example.com/b', raw_content: 'page two' },
  ],
}, 100, 5)
const crawlBlocks = renderCrawl(renderCrawlValue)
check(crawlBlocks.length === 1 && crawlBlocks[0].type === 'text', 'renderCrawl 返回单个 text block')
check(crawlBlocks[0].text.includes('2 pages') && crawlBlocks[0].text.includes('--- [1] https://example.com/a ---') && crawlBlocks[0].text.includes('page one'), 'crawl 渲染带数量、页面标题行与内容')
check(!/[❯\u001b]/.test(crawlBlocks[0].text), 'crawl 渲染文本不含 UI 标记/ANSI')

const extractMeta = extractPresentationMeta(renderValue)
check(sameJson(Object.keys(extractMeta).sort(), ['entries', 'failed', 'kind', 'succeeded', 'truncated']), 'extract meta 形状固定(kind/计数/entries/truncated)')
check(extractMeta.kind === 'extract' && extractMeta.succeeded === 2 && extractMeta.failed === 1 && extractMeta.truncated === false, 'extract meta 计数正确')
check(extractMeta.entries.length === 3 && extractMeta.entries[0].status === 'ok' && extractMeta.entries[2].status === 'failed', 'extract meta 逐 URL 记录 ok/failed')
check(sameJson(JSON.parse(JSON.stringify(extractMeta)), extractMeta), 'extract meta 可 JSON 序列化不丢字段')
const manyExtract = toExtractValue({
  results: Array.from({ length: 60 }, (_, index) => ({ url: `https://example.com/${index}`, raw_content: 'x' })),
  failed_results: [],
}, 100)
check(extractPresentationMeta(manyExtract).entries.length === 50, 'extract meta 的 entries 封顶 50 条')

const mapMeta = mapPresentationMeta(renderMapValue)
check(sameJson(Object.keys(mapMeta).sort(), ['baseUrl', 'count', 'kind', 'sample', 'truncated']), 'map meta 形状固定(kind/baseUrl/计数/sample/truncated)')
check(mapMeta.kind === 'map' && mapMeta.count === 2 && mapMeta.sample.length === 2, 'map meta 计数与 sample 正确')
check(sameJson(JSON.parse(JSON.stringify(mapMeta)), mapMeta), 'map meta 可 JSON 序列化不丢字段')
const manyMap = toMapValue({ results: Array.from({ length: 25 }, (_, index) => `https://example.com/${index}`) }, 50)
check(mapPresentationMeta(manyMap).sample.length === 20, 'map meta 的 sample 封顶 20 条')

const crawlMeta = crawlPresentationMeta(renderCrawlValue)
check(sameJson(Object.keys(crawlMeta).sort(), ['baseUrl', 'entries', 'kind', 'pages', 'truncated']), 'crawl meta 形状固定(kind/baseUrl/计数/entries/truncated)')
check(crawlMeta.kind === 'crawl' && crawlMeta.pages === 2 && crawlMeta.entries.length === 2, 'crawl meta 计数与 entries 正确')
check(sameJson(JSON.parse(JSON.stringify(crawlMeta)), crawlMeta), 'crawl meta 可 JSON 序列化不丢字段')

check(sameJson(pureExtractTool.output.render({}, renderValue), renderExtract(renderValue)), 'extract 工具的 render 委托 renderExtract')
check(sameJson(pureExtractTool.output.presentationMeta({}, renderValue), extractPresentationMeta(renderValue)), 'extract 工具的 presentationMeta 委托 extractPresentationMeta')
check(sameJson(pureMapTool.output.render({}, renderMapValue), renderMap(renderMapValue)), 'map 工具的 render 委托 renderMap')
check(sameJson(pureMapTool.output.presentationMeta({}, renderMapValue), mapPresentationMeta(renderMapValue)), 'map 工具的 presentationMeta 委托 mapPresentationMeta')
check(sameJson(pureCrawlTool.output.render({}, renderCrawlValue), renderCrawl(renderCrawlValue)), 'crawl 工具的 render 委托 renderCrawl')
check(sameJson(pureCrawlTool.output.presentationMeta({}, renderCrawlValue), crawlPresentationMeta(renderCrawlValue)), 'crawl 工具的 presentationMeta 委托 crawlPresentationMeta')

// ---- 13) 工具错误词汇与已删除的 MCP 交接导出 ----
const toolError = new TavilyToolError('boom', 'TAVILY_HTTP_ERROR')
check(toolError instanceof HarnessError && toolError instanceof Error, 'TavilyToolError 继承 HarnessError')
check(toolError.code === 'TAVILY_HTTP_ERROR' && toolError.message === 'boom', 'TavilyToolError 保留稳定 code 与人类可读消息')
const cause = new Error('cause')
check(new TavilyToolError('x', 'TAVILY_REQUEST_FAILED', { cause }).cause === cause, 'TavilyToolError 支持 cause 链')
check(
  ['TAVILY_KEY_MISSING', 'TAVILY_TOOLS_DISABLED', 'TAVILY_TIMEOUT', 'TAVILY_REQUEST_FAILED', 'TAVILY_HTTP_ERROR', 'TAVILY_INVALID_RESPONSE']
    .every(code => new TavilyToolError('x', code).code === code),
  '六个 TAVILY_* 错误码原样保留',
)
const hostExports = await import('../lib/index.js')
check(!('TAVILY_MCP_TOOLS' in hostExports) && !('mcpHandoffText' in hostExports), 'MCP 交接模式的导出已删除')
check('defineExtractTool' in hostExports && 'defineMapTool' in hostExports && 'defineCrawlTool' in hostExports, '三个工具的 define 函数作为公开 seam 导出')

// ---- 搜索可用性判定 ----
const withResolver = { ...project({}), resolveApiKey: async () => 'k' }
check(new TavilySearchProvider(() => withResolver).available(), '有解析器时可用')
check(new TavilySearchProvider(() => project({})).available() === false, '既无字面 key 也无解析器时不可用')
check(new TavilySearchProvider(() => ({ ...withResolver, baseURL: 'nope' })).available() === false, '相对 URL 时不可用')
check(new TavilySearchProvider(() => ({ ...withResolver, maxResults: 0 })).available() === false, '结果上限非法时不可用')

// ---- 搜索错误分类 ----
const aborted = toProviderError(new DOMException('aborted', 'AbortError'), 'ctx')
check(aborted.code === 'WEB_ABORTED', '取消被映射为 WEB_ABORTED')
const failedError = toProviderError(new Error('boom'), 'Tavily search request failed')
check(failedError.code === 'WEB_PROVIDER_ERROR' && failedError.message.includes('boom'), '其它故障映射为 WEB_PROVIDER_ERROR 并保留原因')

// ---- 可选：真实请求 ----
/** `--live` 的 key：优先环境变量，其次 `~/.dsh/.credentials.yaml` 的同名条目。 */
function liveApiKey() {
  const fromEnvironment = process.env.TAVILY_API_KEY
  if (fromEnvironment !== undefined && fromEnvironment.length > 0) return fromEnvironment
  try {
    const credentials = readFileSync(join(homedir(), '.dsh', '.credentials.yaml'), 'utf8')
    const match = /^\s*TAVILY_API_KEY:\s*(.+?)\s*$/m.exec(credentials)
    return match?.[1]?.replace(/^['"]|['"]$/g, '')
  } catch {
    return undefined
  }
}
const liveKey = process.argv.includes('--live') ? liveApiKey() : undefined
if (liveKey !== undefined) {
  const liveOptions = {
    ...project({ maxResults: 2 }),
    resolveApiKey: async () => liveKey,
  }
  const live = new TavilySearchProvider(() => liveOptions)
  // 网络故障会被收成可读的 FAIL（而不是未捕获异常），线上偶发超时也能看到汇总。
  const liveSearch = await capture(() => live.search({ query: 'DeepSeek Harness 插件开发', maxResults: 5 }))
  check(
    liveSearch.error === undefined && liveSearch.value.sources.length > 0 && liveSearch.value.sources.length <= 2,
    liveSearch.error !== undefined
      ? `真实搜索失败：${liveSearch.error.message}`
      : `真实搜索返回 ${liveSearch.value.sources.length} 条（≤ 配置上限 2）`,
  )
  check(
    liveSearch.error === undefined
    && typeof liveSearch.value.sources[0]?.url === 'string'
    && liveSearch.value.sources[0].url.startsWith('http'),
    '真实搜索结果的 URL 可用',
  )

  // 工具走真实 createToolRuntime（真实 HTTP）；不跑 crawl（费用/耗时）。
  const liveRuntime = createToolRuntime({ settings: () => defaultToolSettings, apiKey: async () => liveKey })
  const liveExtract = await capture(() => defineExtractTool(liveRuntime).execute({ urls: ['https://example.com'] }, {}))
  check(
    liveExtract.error === undefined && liveExtract.value.results.length >= 1 && liveExtract.value.results[0].content.length > 0,
    liveExtract.error !== undefined
      ? `真实 extract 失败：${liveExtract.error.message}`
      : `真实 extract 返回 ${liveExtract.value.results.length} 个页面且内容非空`,
  )
  const liveMap = await capture(() => defineMapTool(liveRuntime).execute({ url: 'https://example.com', limit: 5 }, {}))
  check(
    liveMap.error === undefined
    && Array.isArray(liveMap.value.urls)
    && liveMap.value.urls.every(url => typeof url === 'string')
    && liveMap.value.urls.length <= 5,
    liveMap.error !== undefined
      ? `真实 map 失败：${liveMap.error.message}`
      : `真实 map 返回 ${liveMap.value.urls.length} 个 URL 的数组（≤ limit 5）`,
  )
  check(
    liveMap.error === undefined && liveMap.value.baseUrl.includes('example.com'),
    liveMap.error !== undefined ? '真实 map 的 base_url 不可用（请求失败）' : `真实 map 返回 base_url（${liveMap.value.baseUrl}）`,
  )
} else {
  console.log('SKIP  真实请求（加 --live 且环境变量或 ~/.dsh/.credentials.yaml 提供 TAVILY_API_KEY 时执行）')
}

// ---- 14) 卡片字段表与宿主是单一事实源 ----
const hostDefaults = Config({})
const NO_SCHEMA_DEFAULT = new Set(['apiKey', 'timeRange', 'startDate', 'endDate'])
// 文案不再内联在字段表里:每个可见字符串都经 Client locale 服务取词,所以这里
// 钉住"字段指向的 key 在两种语言里都有非空文案",以及字段表本身不回流文案。
const hasCopy = (table, key) => typeof table[key] === 'string' && table[key].length > 0
for (const spec of FIELDS) {
  check(
    hasCopy(en, spec.labelKey) && hasCopy(zh, spec.labelKey),
    `字段 ${spec.field} 的标签在 en/zh 都有文案`,
  )
  check(
    hasCopy(en, spec.hintKey) && hasCopy(zh, spec.hintKey),
    `字段 ${spec.field} 的提示在 en/zh 都有文案`,
  )
  if (spec.invalidKey !== undefined) {
    check(
      hasCopy(en, spec.invalidKey) && hasCopy(zh, spec.invalidKey),
      `字段 ${spec.field} 的非法文案在 en/zh 都有文案`,
    )
  }
  check(
    hostDefaults[spec.field] !== undefined || NO_SCHEMA_DEFAULT.has(spec.field),
    `字段 ${spec.field} 在宿主 schema 里有对应项`,
  )
  if (spec.kind === 'select') check((spec.options?.length ?? 0) > 0, `select 字段 ${spec.field} 有选项`)
}
check(
  FIELDS.every(spec => spec.label === undefined && spec.hint === undefined && spec.invalidLabel === undefined),
  '字段表只存 key,不内联文案',
)
throws(() => fieldSpec('nope'), '未知字段名立即报错(不漏渲染空控件)')
// Each half inlines `src/shared.ts`, so the halves are separate bundle copies:
// equality here is by VALUE (which is what catches a drifted copy), not identity.
const sameValues = (left, right) => JSON.stringify(left) === JSON.stringify(right)
check(sameValues(fieldSpec('searchDepth').options, TAVILY_SEARCH_DEPTHS), '搜索深度选项与宿主词汇表一致(同一份 shared 源)')
check(sameValues(fieldSpec('topic').options, TAVILY_TOPICS), '主题选项与宿主词汇表一致')
check(sameValues(fieldSpec('timeRange').options, TAVILY_TIME_RANGES), '时间范围选项与宿主词汇表一致')
check(fieldSpec('maxResults').min === 1 && fieldSpec('maxResults').max === 20, 'maxResults 上下限与 schema 一致')
check(fieldSpec('chunksPerSource').max === 3, 'chunksPerSource 上限与 schema 一致')
check(fieldSpec('snippetMaxChars').min === 16, 'snippetMaxChars 下限与 schema 一致')
check(fieldSpec('toolsEnabled').kind === 'boolean', 'toolsEnabled 是 boolean 字段')
check(sameValues(fieldSpec('extractDepth').options, TAVILY_EXTRACT_DEPTHS), 'extractDepth 选项与宿主词汇表一致(同一份 shared 源)')
check(sameValues(fieldSpec('extractFormat').options, TAVILY_EXTRACT_FORMATS), 'extractFormat 选项与宿主词汇表一致(同一份 shared 源)')
check(fieldSpec('timeoutSeconds').min === 5 && fieldSpec('timeoutSeconds').max === 300, 'timeoutSeconds 上下限与 schema 一致')
check(fieldSpec('contentMaxChars').min === 1000, 'contentMaxChars 下限与 schema 一致')
check(fieldSpec('crawlLimit').min === 1 && fieldSpec('crawlLimit').max === 100, 'crawlLimit 上下限与 schema 一致')
check(fieldSpec('crawlMaxDepth').min === 1 && fieldSpec('crawlMaxDepth').max === 5, 'crawlMaxDepth 上下限与 schema 一致')
check(fieldSpec('crawlMaxBreadth').min === 1 && fieldSpec('crawlMaxBreadth').max === 500, 'crawlMaxBreadth 上下限与 schema 一致')
check(fieldSpec('mapLimit').min === 1 && fieldSpec('mapLimit').max === 500, 'mapLimit 上下限与 schema 一致')
check(!FIELDS.some(spec => spec.field === 'useMcp'), '字段表不再包含 useMcp')
// 宿主 schema 是 z.string().pattern(YYYY_MM_DD)：两个日期字段必须声明 format，
// 否则 text 控件对任何非空草稿都放行，`2026-1-1` 会一路走到 Save 才被宿主拒绝。
check(fieldSpec('startDate').format === 'date' && fieldSpec('endDate').format === 'date', 'startDate/endDate 声明 format=date')
check(
  fieldSpec('startDate').invalidKey === 'field.startDate.invalid'
  && fieldSpec('endDate').invalidKey === 'field.endDate.invalid',
  'startDate/endDate 带各自的非法文案 key',
)

// ---- 14b) 字典本身:两种语言的 key 集合必须逐字一致(无缺翻译) ----
const enKeys = Object.keys(en).sort()
const zhKeys = Object.keys(zh).sort()
check(sameValues(enKeys, zhKeys), `en/zh 字典 key 集合完全一致(各 ${enKeys.length} 个 key,无缺翻译)`)
check(
  enKeys.every(key => en[key].length > 0 && zh[key].length > 0),
  '每个字典 key 在 en/zh 里都是非空文案',
)

// ---- 15) 草稿规则 ----
const numberSpec = fieldSpec('maxResults')
check(isValidDraft(numberSpec, '3') && !isValidDraft(numberSpec, '99') && !isValidDraft(numberSpec, 'x'), '数字草稿按上下限校验')
check(isValidDraft(numberSpec, ''), '空草稿 = 继承 base,始终合法')
check(isValidDraft(fieldSpec('searchDepth'), 'advanced') && !isValidDraft(fieldSpec('searchDepth'), 'nope'), '枚举草稿按选项校验')
// 日期草稿：形状对 + 真实存在。`2026-1-1` 被宿主的 pattern 拒绝，`2026-02-31`
// 匹配 pattern 却是非法日历日，两者都必须在 Save 之前拦下。
const startSpec = fieldSpec('startDate')
const endSpec = fieldSpec('endDate')
check(
  isValidDraft(startSpec, '2026-01-01') && isValidDraft(startSpec, '2028-02-29'),
  '日期草稿接受 YYYY-MM-DD 与闰日',
)
check(
  !isValidDraft(startSpec, '2026-1-1')
  && !isValidDraft(startSpec, '2026/01/01')
  && !isValidDraft(startSpec, '2026-02-31')
  && !isValidDraft(startSpec, '2026-13-01')
  && !isValidDraft(startSpec, '2026-00-10')
  && !isValidDraft(startSpec, 'not-a-date'),
  '日期草稿拒绝非 YYYY-MM-DD 形状与非法日历日',
)
check(!isValidDraft(endSpec, '2027-02-29') && isValidDraft(endSpec, '2027-02-28'), '日期草稿按平年/闰年判定二月天数')
check(isValidDraft(startSpec, ''), '空日期草稿仍然合法(继承 base)')
check(coerceDraft(startSpec, '2026-01-01') === '2026-01-01', '日期草稿按字符串原样写入(不下发 Date/时间戳)')
check(coerceDraft(numberSpec, '5') === 5, '数字草稿转成 number')
check(JSON.stringify(coerceDraft(fieldSpec('includeDomains'), 'a.com, b.com ,')) === '["a.com","b.com"]', 'textlist 草稿去空白去空项')
check(coerceDraft(fieldSpec('toolsEnabled'), 'true') === true, 'boolean 草稿转成 true')
check(booleanText(false) === 'false', 'booleanText 生成 wire 形式')
check(stringOf(['a', 'b']) === 'a, b' && stringOf(3) === '3' && stringOf(undefined) === '', 'stringOf 渲染各层值')
check(credentialRefIn({ status: 'ready', value: { apiKeyEnv: 'MY_KEY' }, user: {}, writable: true }) === 'MY_KEY', 'credentialRefIn 读取声明的引用')
check(credentialRefIn({ status: 'ready', value: {}, user: {}, writable: true }) === 'TAVILY_API_KEY', 'credentialRefIn 回落默认引用')
check(credentialRefOf('X') === 'X' && credentialRefOf({ ref: 'Y' }) === 'Y' && credentialRefOf({}) === undefined, 'credentialRefOf 兼容两种事件载荷')

// ---- 16) 卡片写入器（stub 服务）----
const tick = () => new Promise(resolve => setTimeout(resolve, 0))

/**
 * Stub the two services the form binds. The scope models a host that persists:
 * `set`/`unset` update the snapshot's user layer, which is exactly what the form
 * re-reads to confirm a write landed. Each flag injects one failure mode.
 */
function harness({
  configured = true,
  failSet = false,
  failDescribe = false,
  throwOnSet = false,
  silentDrop = false,
  gate = null,
} = {}) {
  const state = {
    writes: [], unsets: [], describeCalls: [], setCalls: [], listeners: [], scopeDisposed: 0, remoteDisposed: 0,
  }
  const snapshot = {
    status: 'ready',
    // A real section always carries the schema's defaults, so the stub does too.
    value: { apiKeyEnv: 'TAVILY_API_KEY', maxResults: 7, topic: 'general', toolsEnabled: true, snippetMaxChars: 600 },
    user: {},
    writable: true,
  }
  const scope = {
    getSnapshot: () => snapshot,
    subscribe: (listener) => { state.listeners.push(listener); return () => { state.scopeDisposed++ } },
    set: async (field, value) => {
      state.writes.push([field, value])
      if (gate !== null) await gate
      if (throwOnSet) throw new Error('transport down')
      if (silentDrop) return
      snapshot.user = { ...snapshot.user, [field]: value }
    },
    unset: async (field) => {
      state.unsets.push(field)
      if (gate !== null) await gate
      if (throwOnSet) throw new Error('transport down')
      if (silentDrop) return
      const next = { ...snapshot.user }
      delete next[field]
      snapshot.user = next
    },
  }
  const remote = {
    $on: (event, listener) => { state.listeners.push({ event, listener }); return () => { state.remoteDisposed++ } },
    credentials: {
      describe: async (refs) => {
        state.describeCalls.push(refs)
        if (failDescribe) throw new Error('credentials unavailable')
        return { ok: true, value: { [refs[0]]: { configured, writable: true } } }
      },
      set: async (ref, value) => { state.setCalls.push([ref, value]); if (failSet) throw new Error('write refused') },
    },
  }
  return { scope, remote, state }
}

const main = harness()
const form = new CardForm(main.scope, main.remote)
await tick()
check(main.state.describeCalls.length === 1 && Array.isArray(main.state.describeCalls[0]), '凭证读取用位置参数数组调用 remote.credentials.describe')
check(main.state.describeCalls[0]?.[0] === 'TAVILY_API_KEY', '读取的引用来自 section 的 apiKeyEnv')
check(form.keyState().configured === true, '徽标反映凭证域的 configured')
form.editKey('tvly-x')
check(form.keyState().dirty === true && form.shell().dirty === false, '密钥草稿只影响凭证平面,不污染设置 draft')
await form.save()
check(
  main.state.setCalls.length === 1 && main.state.setCalls[0][0] === 'TAVILY_API_KEY' && main.state.setCalls[0][1] === 'tvly-x',
  '保存走 remote.credentials.set(ref, value)（位置参数）',
)
check(form.keyState().staged === '' && form.keyState().dirty === false, '保存成功后清空密钥草稿')

form.edit('maxResults', '3')
check(form.shell().dirty === true && form.shell().invalid === false, '合法数字草稿进入 dirty')
check(JSON.stringify(form.plan()) === '[{"kind":"set","field":"maxResults","value":3}]', 'plan 给出待写入的具体值(纯数据)')
await form.save()
check(JSON.stringify(main.state.writes) === '[["maxResults",3]]', '保存把草稿强转后写入 scope.set')
check(form.shell().dirty === false && form.plan().length === 0, '保存成功后清空设置草稿')

form.clear('topic')
await form.save()
check(main.state.unsets[0] === 'topic', 'clear 走 scope.unset(字段)')

// 空文本 = 继承 base:必须规划成 clear（set(field, undefined) 会被 merge patch 跳过）
form.edit('topic', '')
check(JSON.stringify(form.plan()) === '[{"kind":"clear","field":"topic"}]', '空文本草稿规划为 clear')
await form.save()
check(main.state.unsets[1] === 'topic' && form.shell().dirty === false, '空文本保存走 unset')

// 非法草稿:整批拒绝(含凭证),不产生任何写入
form.edit('maxResults', '99')
check(form.shell().invalid === true && form.plan()[0]?.kind === 'refused', '非法草稿标记 refused 且 shell.invalid 为真')
const beforeMixed = { writes: main.state.writes.length, sets: main.state.setCalls.length }
form.editKey('tvly-late')
await form.save()
check(
  main.state.writes.length === beforeMixed.writes && main.state.setCalls.length === beforeMixed.sets,
  '任一草稿非法 → 整个保存被拒(设置与凭证都不写)',
)
check(form.shell().failed === true && form.keyState().staged === 'tvly-late', '被拒的保存标记 failed 并保留密钥草稿')
form.discard()
check(form.plan().length === 0 && form.keyState().staged === '', 'discard 同时清掉设置与密钥草稿')

// 非法日期草稿同样整批拒绝：绝不让 `2026-1-1` 走到宿主 schema 才失败
form.edit('startDate', '2026-1-1')
check(form.shell().invalid === true && form.plan()[0]?.kind === 'refused', '非法日期草稿标记 refused')
const beforeBadDate = main.state.writes.length
await form.save()
check(main.state.writes.length === beforeBadDate, '非法日期草稿不产生任何写入')
form.discard()
form.edit('startDate', '2026-01-01')
check(form.shell().invalid === false, '合法日期草稿不标红')
await form.save()
check(JSON.stringify(main.state.writes.at(-1)) === '["startDate","2026-01-01"]', '合法日期草稿按字符串写入 scope.set')

form.edit('toolsEnabled', 'false')
check(form.booleanField('toolsEnabled') === false, 'booleanField 读取草稿')
form.discard()
check(form.booleanField('toolsEnabled') === true, 'discard 后回到 section 的值')

const invalidation = main.state.listeners.find(entry => entry?.event === 'credentials/reference-updated')
const readsBefore = main.state.describeCalls.length
invalidation?.listener('TAVILY_API_KEY')
await tick()
check(main.state.describeCalls.length === readsBefore + 1, '凭证失效事件触发重读')
form.dispose()
check(main.state.scopeDisposed === 1 && main.state.remoteDisposed === 1, 'dispose 释放 scope 与 remote 订阅')

// 宿主"接受调用但没有落盘":必须判失败并保留草稿,绝不能显示成功
const silent = harness({ silentDrop: true })
const silentForm = new CardForm(silent.scope, silent.remote)
await tick()
silentForm.edit('topic', 'news')
await silentForm.save()
check(silentForm.shell().failed === true && silentForm.plan().length === 1, '宿主接受但未落盘 → 判失败并保留草稿')
silentForm.dispose()

// 写入 reject:不得逃逸成 unhandled rejection,且失败可见
const throwing = harness({ throwOnSet: true })
const throwingForm = new CardForm(throwing.scope, throwing.remote)
await tick()
throwingForm.edit('topic', 'news')
await throwingForm.save()
check(throwingForm.shell().failed === true && throwingForm.plan().length === 1, '写入 reject → 标记失败并保留草稿')
throwingForm.dispose()

// 并发 save 只执行一次
const concurrent = harness()
const concurrentForm = new CardForm(concurrent.scope, concurrent.remote)
await tick()
concurrentForm.edit('topic', 'news')
await Promise.all([concurrentForm.save(), concurrentForm.save()])
check(concurrent.state.writes.length === 1, '并发 save 只执行一次(重入保护)')
concurrentForm.dispose()

// 保存期间的新编辑不能被 save 清掉
let release = () => {}
const gate = new Promise(resolve => { release = resolve })
const gated = harness({ gate })
const gatedForm = new CardForm(gated.scope, gated.remote)
await tick()
gatedForm.edit('topic', 'news')
gatedForm.edit('maxResults', '3')
const inFlight = gatedForm.save()
await tick()
gatedForm.edit('chunksPerSource', '2')
release()
await inFlight
check(
  JSON.stringify(gatedForm.plan()) === '[{"kind":"set","field":"chunksPerSource","value":2}]',
  '保存期间的新编辑留在草稿里,不被 save 清掉',
)
gatedForm.dispose()

const refusedCredential = harness({ failSet: true })
const refusedCredentialForm = new CardForm(refusedCredential.scope, refusedCredential.remote)
await tick()
refusedCredentialForm.editKey('tvly-y')
await refusedCredentialForm.save()
check(refusedCredentialForm.shell().failed === true && refusedCredentialForm.keyState().staged === 'tvly-y', '凭证写入被拒时保留草稿并标记失败')
check(
  refusedCredentialForm.keyState().unknown === false && refusedCredentialForm.keyState().configured === true,
  '凭证写入被拒不改动 unknown/configured(拒绝只说明卡片层面的失败)',
)
refusedCredentialForm.dispose()

const readFail = harness({ failDescribe: true })
const readFailForm = new CardForm(readFail.scope, readFail.remote)
await tick()
check(readFailForm.keyState().configured === false, '凭证读取失败不致命,卡片仍可用')
check(readFailForm.keyState().unknown === true, '凭证读取失败标 unknown,而不是宣称"未配置"')
readFailForm.edit('topic', 'news')
await readFailForm.save()
check(JSON.stringify(readFail.state.writes) === '[["topic","news"]]', '凭证平面故障不影响设置写入')
readFailForm.dispose()

// ---- 17) 凭证三态(unknown)与来源层(source) ----
// 依据 reference/subsystems/credentials.md:`describe(ref)` 回答
// `{ configured, source?, writable }`,本地提供方把由启动环境/凭证文件等只读层供值的
// 引用报告为 `writable:false`;`source` 是 provider 定义的层 id。因此卡片必须把
// "还没问到 / 问不到"与"问到了且没有值"分开,并在只读时说出是哪一层在遮蔽。

/**
 * 凭证平面的脚本化替身:每次 `describe` 按顺序消费一条剧本,用完后重复最后一条。
 * 剧本条目:
 *   `{ configured, writable, source? }` 成功应答(省略 source = 应答里没有该字段)
 *   `{ ok: false }`                    领域拒绝(应答 ok=false)
 *   `{ reject: true }`                 传输层 reject
 *   `{ pending: true }`                永不回答
 * 另外记录 `credentials/reference-updated` 监听器,便于 `invalidate()` 触发重读。
 */
function credentialPlane({ script = [], failSet = false } = {}) {
  const state = { describes: 0, setCalls: [], events: [], snapshotPublishes: 0 }
  const snapshot = { status: 'ready', value: { apiKeyEnv: 'TAVILY_API_KEY' }, user: {}, writable: true }
  const listeners = new Set()
  const scope = {
    getSnapshot: () => snapshot,
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    set: async (field, value) => { snapshot.user = { ...snapshot.user, [field]: value } },
    unset: async (field) => {
      const next = { ...snapshot.user }
      delete next[field]
      snapshot.user = next
    },
  }
  const remote = {
    $on: (event, listener) => {
      if (event === 'credentials/reference-updated') state.events.push(listener)
      return () => {}
    },
    credentials: {
      describe: async (refs) => {
        const index = state.describes++
        const entry = script[Math.min(index, script.length - 1)] ?? { configured: false, writable: true }
        if (entry.pending === true) return new Promise(() => {})
        if (entry.reject === true) throw new Error('credentials unavailable')
        if (entry.ok === false) return { ok: false, value: {} }
        return {
          ok: true,
          value: {
            [refs[0]]: {
              configured: entry.configured,
              writable: entry.writable,
              ...entry.source === undefined ? {} : { source: entry.source },
            },
          },
        }
      },
      set: async (ref, value) => {
        state.setCalls.push([ref, value])
        if (failSet) throw new Error('write refused')
      },
    },
  }
  return {
    scope,
    remote,
    snapshot,
    state,
    invalidate: (ref = 'TAVILY_API_KEY') => { for (const listener of [...state.events]) listener(ref) },
  }
}

/** 断言一条凭证状态,输出够诊断的差异。 */
function sameCredential(actual, expected) {
  return actual.unknown === expected.unknown
    && actual.configured === expected.configured
    && actual.writable === expected.writable
    && actual.source === expected.source
}

// 17.1 宿主未应答:unknown 为真,且不能把初始的 configured:false 当事实
const unanswered = credentialPlane({ script: [{ pending: true }] })
const unansweredForm = new CardForm(unanswered.scope, unanswered.remote)
check(unansweredForm.keyState().unknown === true, '宿主未应答时 keyState().unknown 为真(首帧不宣称"未配置")')
await tick()
check(unansweredForm.keyState().unknown === true && unansweredForm.keyState().configured === false, '等待应答期间保持 unknown,configured 只是"上次已知"')
unansweredForm.dispose()

// 17.2 describe reject:保留上次已知值,只把 unknown 置真
const rejected = credentialPlane({
  script: [{ configured: true, writable: false, source: 'env' }, { reject: true }],
})
const rejectedForm = new CardForm(rejected.scope, rejected.remote)
await tick()
check(
  sameCredential(rejectedForm.keyState(), { unknown: false, configured: true, writable: false, source: 'env' }),
  '成功应答写入 configured/writable/source 且 unknown=false',
)
rejected.invalidate()
await tick()
check(
  sameCredential(rejectedForm.keyState(), { unknown: true, configured: true, writable: false, source: 'env' }),
  'describe reject → unknown=true 且保留上次已知的 configured/writable/source',
)
rejectedForm.dispose()

// 17.3 应答 ok:false:与 reject 同样进入 unknown,不回落成"未配置"
const notOk = credentialPlane({
  script: [{ configured: true, writable: true, source: 'file' }, { ok: false }],
})
const notOkForm = new CardForm(notOk.scope, notOk.remote)
await tick()
notOk.invalidate()
await tick()
check(
  sameCredential(notOkForm.keyState(), { unknown: true, configured: true, writable: true, source: 'file' }),
  'describe 返回 ok:false → unknown=true 且保留上次已知值',
)
notOkForm.dispose()

// 17.4 成功应答省略 source:必须清掉上一次报告的层,不能残留
const layerCleared = credentialPlane({
  script: [{ configured: true, writable: false, source: 'env' }, { configured: false, writable: true }],
})
const layerClearedForm = new CardForm(layerCleared.scope, layerCleared.remote)
await tick()
check(layerClearedForm.keyState().source === 'env', '首次应答报告 source=env')
layerCleared.invalidate()
await tick()
check(
  sameCredential(layerClearedForm.keyState(), { unknown: false, configured: false, writable: true, source: undefined }),
  '应答省略 source → 清掉旧层(source=undefined)且 unknown=false',
)
layerClearedForm.dispose()

// 17.5 同值重复应答不触发多余 publish;值真变了才 publish
const steady = credentialPlane({
  script: [
    { configured: true, writable: false, source: 'env' },
    { configured: true, writable: false, source: 'env' },
    { configured: true, writable: true, source: 'user-env' },
  ],
})
const steadyForm = new CardForm(steady.scope, steady.remote)
await tick()
let credentialPublishes = 0
steadyForm.subscribe(() => { credentialPublishes++ })
steady.invalidate()
await tick()
check(credentialPublishes === 0 && steadyForm.keyState().unknown === false, '同值重复应答不触发多余 publish')
steady.invalidate()
await tick()
check(
  credentialPublishes === 1
  && sameCredential(steadyForm.keyState(), { unknown: false, configured: true, writable: true, source: 'user-env' }),
  '值真的变化时 publish 一次并带上新 source',
)
steadyForm.dispose()

// 17.6 凭证写入成功、随后的重读失败:写入仍算成功,但状态变 unknown
const writeThenFail = credentialPlane({
  script: [{ configured: false, writable: true }, { reject: true }],
})
const writeThenFailForm = new CardForm(writeThenFail.scope, writeThenFail.remote)
await tick()
check(writeThenFailForm.keyState().unknown === false, '写入前先有已知状态')
writeThenFailForm.editKey('tvly-x')
await writeThenFailForm.save()
check(writeThenFail.state.setCalls.length === 1 && writeThenFail.state.setCalls[0][1] === 'tvly-x', '凭证写入发出')
check(writeThenFailForm.shell().failed === false, '写入成功但重读失败 → save 不算失败')
check(
  writeThenFailForm.keyState().unknown === true && writeThenFailForm.keyState().staged === '',
  '重读失败 → unknown=true(不宣称"未配置"),草稿仍按写入已落盘清空',
)
writeThenFailForm.dispose()

// 17.7 凭证写入被拒:卡片级 failed 负责呈现,凭证读取状态不被这次拒绝改动
// (已知状态下的拒绝在 §16 的 refusedCredentialForm 上断言;这里补 unknown 状态。)
const refusedWhileUnknown = credentialPlane({ script: [{ pending: true }], failSet: true })
const refusedWhileUnknownForm = new CardForm(refusedWhileUnknown.scope, refusedWhileUnknown.remote)
refusedWhileUnknownForm.editKey('tvly-z')
await refusedWhileUnknownForm.save()
check(
  refusedWhileUnknownForm.shell().failed === true && refusedWhileUnknownForm.keyState().unknown === true,
  'unknown 状态下凭证写入被拒 → shell.failed 为真,unknown 保持为真',
)
refusedWhileUnknownForm.dispose()

if (failed > 0) { console.error(`\n${failed} 项检查未通过`); process.exit(1) }
console.log('\n全部通过')
