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
 *      再用假 `fetch` 校验 `createToolRuntime` 的 key 池 Bearer/换 key/HTTP 错误
 *      词汇/取消传播；
 *  11. 工具响应映射（extract 成功/失败分离与截断、map/crawl 过滤与 truncated）；
 *  12. 工具渲染（单个 text block、数与 URL、失败列表、无 UI 标记）与
 *      presentationMeta（形状固定且可 JSON 序列化）；
 *  13. 工具错误词汇（`TavilyToolError` 是 `HarnessError`，code 稳定）与已删除的
 *      MCP 交接导出。
 *  14. 多 key：`Config.apiKeyEnvs` 默认值与写入期校验、`TavilyKeyPool` 的轮询/
 *      去重/advance、`withKeyRotation` 的换 key/非换 key/空池/全失败分支，以及
 *      provider、`apply` 注册池与工具 runtime 在 401/429/432/433 时换 key、
 *      403 等请求级状态不换 key 的端到端行为。
 *
 * 卡片模型（lib/card-model.js，无 React）：
 *  15. 字段表与宿主 schema/词汇表是单一事实源（选项数组是同一份值），字段只存
 *      文案 key，且每个 key 在 en/zh 两张字典里都非空（字典 key 集合逐一对应）；
 *  16. 草稿校验与强转规则；
 *  17. `CardForm` 的写入器 —— 用 stub 服务驱动，回归"凭证域挂错服务"那类事故；
 *  18. 凭证三态（`unknown`）与来源层（`source`）—— "没问到/问不到"不得冒充"未配置"，
 *      只读引用要能说出是哪一层在遮蔽，事件重读失败不得清空已知状态；
 *  19. 多 key 行模型 —— 默认回退行、`apiKeyEnvs` 顺序、`addKey`/`renameKey`/
 *      `removeKey`、引用列表事务与 `describe` 64 个一批的分块读取。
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
import { WebError } from '@deepseek-ai/dsh-web'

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
  isRetryableKeyStatus,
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
  TavilyKeyPool,
  RetryWithNextKey,
  toCrawlValue,
  toExtractValue,
  toMapValue,
  toProviderError,
  toProviderOptions,
  toSearchResult,
  toToolSettings,
  USER_AGENT,
  validateSection,
  withKeyRotation,
} from '../lib/index.js'
import {
  booleanText,
  CardForm,
  coerceDraft,
  credentialRefIn,
  credentialRefOf,
  credentialRefsIn,
  en,
  FIELDS,
  fieldSpec,
  isValidDraft,
  isValidCredentialRef,
  nextKeyRef,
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
check(Array.isArray(defaults.apiKeyEnvs) && defaults.apiKeyEnvs.length === 0, 'schema 提供 apiKeyEnvs 默认值(空数组)')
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
throws(() => Config({ apiKeyEnvs: [1] }), 'apiKeyEnvs 只接受字符串数组')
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
check(sameJson(base.apiKeyEnvs, []), '缺省时 apiKeyEnvs 投影为空数组')
check(!('resolveApiKey' in base), 'provider 选项不再含 resolveApiKey(key 池接管)')
check(project({ apiKey: '' }).apiKey === undefined, '空字符串字面 key 视为未设置')
check(project({ apiKey: 'tvly-x' }).apiKey === 'tvly-x', '字面 key 被投影')
check(sameJson(project({ apiKeyEnvs: ['KEY_A', 'KEY_B'] }).apiKeyEnvs, ['KEY_A', 'KEY_B']), 'apiKeyEnvs 被投影')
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
  apiKeyEnvs: ['TAVILY_API_KEY'],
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
    apiKeyEnvs: ['MY_TAVILY_KEY'],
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
check(!Object.hasOwn(defaultToolSettings, 'apiKey'), '工具设置不再含字面 apiKey(key 池接管)')
check(sameJson(toToolSettings({ apiKeyEnvs: ['KEY_A', 'KEY_B'] }).apiKeyEnvs, ['KEY_A', 'KEY_B']), 'apiKeyEnvs 非空时工具设置原样使用')
check(sameJson(toToolSettings({ apiKeyEnvs: [] }).apiKeyEnvs, ['TAVILY_API_KEY']), 'apiKeyEnvs 为空时回退默认引用')
check(sameJson(toToolSettings({ apiKeyEnv: 'SINGLE_KEY' }).apiKeyEnvs, ['SINGLE_KEY']), 'apiKeyEnvs 为空时回退 [apiKeyEnv]')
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

// 10b) createToolRuntime：真实 transport 的 key 池 Bearer、HTTP 错误词汇与取消传播（假 fetch，不联网）。
/** Run `run` while `fetch` is replaced by `impl`; records every call and always restores. */
async function withFetch(impl, run) {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    const call = { url: String(url), init }
    calls.push(call)
    return impl(call, calls.length - 1)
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
const statusResponse = (status, detail) => new Response(JSON.stringify({ detail }), { status })
/** A pool over fixed plain keys, as the credential seam would resolve them. */
const poolOf = (...keys) => new TavilyKeyPool(async () => keys.map(key => ({ key })))
const extractReply = { results: [{ url: 'https://example.com', raw_content: 'body' }], failed_results: [] }

const singleKeyRuntime = createToolRuntime({ settings: () => defaultToolSettings, keyPool: poolOf('tvly-secret') })
const singleKeyCall = await withFetch(
  () => jsonResponse(extractReply),
  () => capture(() => singleKeyRuntime.post('/extract', { urls: ['https://example.com'] }, defaultToolSettings)),
)
check(singleKeyCall.calls.length === 1 && singleKeyCall.calls[0].url === 'https://api.tavily.com/extract', 'createToolRuntime POST 到 {baseURL}{path}')
check(singleKeyCall.calls[0]?.init.method === 'POST' && singleKeyCall.calls[0]?.init.redirect === 'error', 'transport 用 POST 且拒绝重定向(不让 token 重放)')
check(singleKeyCall.calls[0]?.init.headers.authorization === 'Bearer tvly-secret', 'transport 用池里的 key 发 Bearer')
check(singleKeyCall.calls[0]?.init.headers['user-agent'] === USER_AGENT, 'transport 带插件 User-Agent')
check(sameJson(singleKeyCall.result.value, extractReply), 'transport 返回解码后的 JSON')

const emptyPoolRuntime = createToolRuntime({ settings: () => defaultToolSettings, keyPool: poolOf() })
const emptyPoolCall = await capture(() => emptyPoolRuntime.post('/extract', {}, defaultToolSettings))
check(
  emptyPoolCall.error instanceof TavilyToolError
  && emptyPoolCall.error.code === 'TAVILY_KEY_MISSING'
  && emptyPoolCall.error.message.includes('TAVILY_API_KEY'),
  'createToolRuntime 空池时抛 TAVILY_KEY_MISSING 且消息含 references',
)

const badRequestCall = await withFetch(
  () => statusResponse(400, 'bad request'),
  () => capture(() => singleKeyRuntime.post('/extract', {}, defaultToolSettings)),
)
check(
  badRequestCall.calls.length === 1
  && badRequestCall.result.error instanceof TavilyToolError
  && badRequestCall.result.error.code === 'TAVILY_HTTP_ERROR'
  && badRequestCall.result.error.message.includes('bad request'),
  '非 401/429/432/433 的 HTTP 错误不换 key，抛 TAVILY_HTTP_ERROR 并保留 detail',
)
const badBodyCall = await withFetch(
  () => new Response('not json', { status: 200 }),
  () => capture(() => singleKeyRuntime.post('/extract', {}, defaultToolSettings)),
)
check(
  badBodyCall.result.error instanceof TavilyToolError && badBodyCall.result.error.code === 'TAVILY_INVALID_RESPONSE',
  '响应体不是 JSON → TAVILY_INVALID_RESPONSE',
)
const abortedController = new AbortController()
abortedController.abort()
const abortedCall = await withFetch(
  () => { throw new DOMException('aborted', 'AbortError') },
  () => capture(() => singleKeyRuntime.post('/extract', {}, defaultToolSettings, abortedController.signal)),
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

// ---- 14) 多 key：配置校验、轮询池与换 key ----
check(
  ['TavilyKeyPool', 'withKeyRotation', 'RetryWithNextKey', 'isRetryableKeyStatus']
    .every(name => typeof hostExports[name] === 'function'),
  '多 key 池的公开 seam 导出齐全',
)

// 14a) 配置与写入期校验（validateSection 抛普通 Error，不是 TavilyToolError）。
const multiKeyConfig = readConfig(Config({ apiKeyEnvs: ['KEY_A', 'KEY_B'] }))
check(sameJson(multiKeyConfig.apiKeyEnvs, ['KEY_A', 'KEY_B']), 'schema 读入 apiKeyEnvs 列表')
validateSection({ apiKeyEnvs: ['A', '_B2', 'TAVILY_API_KEY'] })
check(true, '合法 POSIX 标识符引用通过校验')
for (const ref of ['1BAD', 'A-B', 'A B', '', '$KEY']) {
  throwsWith(
    () => validateSection({ apiKeyEnvs: [ref] }),
    error => error.message.includes('apiKeyEnvs[0]') && error.message.includes('POSIX-style'),
    `validateSection 拒绝非 POSIX 引用 ${JSON.stringify(ref)}（消息带下标）`,
  )
}
throwsWith(
  () => validateSection({ apiKeyEnvs: ['1BAD'] }),
  error => error instanceof Error && !(error instanceof HarnessError),
  'apiKeyEnvs 校验抛普通 Error（不冒充 HarnessError code 契约）',
)
throwsWith(
  () => validateSection({ apiKeyEnvs: ['KEY_A', 'KEY_A'] }),
  error => error.message.includes('must not repeat'),
  'validateSection 拒绝重复引用',
)

// 14b) 轮询池：ordered() 的数组顺序就是轮转后的顺序，slot 只用于回写游标。
const keysOf = entries => entries.map(entry => entry.key)
const pool = new TavilyKeyPool(async () => [
  { key: 'k1', ref: 'KEY_1' },
  { key: 'k2', ref: 'KEY_2' },
  { key: 'k3', ref: 'KEY_3' },
])
const poolFirst = await pool.ordered()
check(
  sameJson(keysOf(poolFirst), ['k1', 'k2', 'k3']) && sameJson(poolFirst.map(entry => entry.slot), [0, 1, 2]),
  'ordered() 首次按配置顺序给出且首元素即下一次首选',
)
check(poolFirst[0].ref === 'KEY_1', 'ordered() 保留 credential 引用的 ref')
pool.advance(poolFirst[0])
const poolSecond = await pool.ordered()
check(
  sameJson(keysOf(poolSecond), ['k2', 'k3', 'k1']) && poolSecond[0].slot === 1,
  'advance 后从下一 slot 轮转(数组顺序即轮转顺序)',
)
pool.advance(poolSecond[0])
const poolThird = await pool.ordered()
check(sameJson(keysOf(poolThird), ['k3', 'k1', 'k2']), '连续 advance 继续轮转')
pool.advance(poolThird[0])
check(sameJson(keysOf(await pool.ordered()), ['k1', 'k2', 'k3']), '轮转一圈后回到原顺序')

const dedupePool = new TavilyKeyPool(async () => [
  { key: 'k1', ref: 'KEY_1' },
  { key: 'k1', ref: 'KEY_1_DUP' },
  { key: 'k2', ref: 'KEY_2' },
  { key: '', ref: 'EMPTY' },
])
const deduped = await dedupePool.ordered()
check(sameJson(keysOf(deduped), ['k1', 'k2']), 'ordered() 去重相同 key 值并跳过空 key')
check(deduped[0].ref === 'KEY_1', '去重保留首个引用的 ref')
check(sameJson(await new TavilyKeyPool(async () => []).ordered(), []), '空来源返回空池')
let poolResolutions = 0
const resolvingPool = new TavilyKeyPool(async () => {
  poolResolutions++
  return [{ key: `k${poolResolutions}` }]
})
const resolvedFirst = await resolvingPool.ordered()
const resolvedSecond = await resolvingPool.ordered()
check(
  poolResolutions === 2 && resolvedFirst[0].key === 'k1' && resolvedSecond[0].key === 'k2',
  '每次 ordered() 重新解析 key(不缓存凭证)',
)

// 14c) 换 key 的判定与信号。
check([401, 429, 432, 433].every(isRetryableKeyStatus), '401/429/432/433 可换 key')
check([200, 201, 400, 403, 404, 500, 0].every(status => !isRetryableKeyStatus(status)), '其它 HTTP 状态(含 403)不换 key')
check(!isRetryableKeyStatus(403), '403 不换 key(URL 不支持,请求级)')
const rotationSignal = new RetryWithNextKey(429, 'quota')
check(
  rotationSignal instanceof Error && rotationSignal.name === 'RetryWithNextKey'
  && rotationSignal.status === 429 && rotationSignal.detail === 'quota',
  'RetryWithNextKey 携带 status/detail',
)

// 14d) withKeyRotation 的分支。
const rotationPool = new TavilyKeyPool(async () => [{ key: 'k1' }, { key: 'k2' }, { key: 'k3' }])
const failoverAttempts = []
const failoverValue = await withKeyRotation({
  pool: rotationPool,
  attempt: async (key, entry) => {
    failoverAttempts.push(`${key}@${entry.slot}`)
    if (key === 'k1') throw new RetryWithNextKey(429, 'quota-k1')
    return key
  },
  onEmpty: () => new Error('no keys'),
  onExhausted: () => new Error('all failed'),
})
check(failoverValue === 'k2' && sameJson(failoverAttempts, ['k1@0', 'k2@1']), 'withKeyRotation 在 RetryWithNextKey 时换下一把 key 并成功')
check(keysOf(await rotationPool.ordered())[0] === 'k3', '换 key 成功后游标推进到成功 slot 之后')
const nonRetryAttempts = []
await rejectsWith(
  () => withKeyRotation({
    pool: new TavilyKeyPool(async () => [{ key: 'k1' }, { key: 'k2' }]),
    attempt: async (key) => { nonRetryAttempts.push(key); throw new Error('bad request') },
    onEmpty: () => new Error('no keys'),
    onExhausted: () => new Error('all failed'),
  }),
  error => error.message === 'bad request',
  'withKeyRotation 对非 RetryWithNextKey 错误立刻上抛',
)
check(sameJson(nonRetryAttempts, ['k1']), '非 retryable 错误不尝试下一把 key')
await rejectsWith(
  () => withKeyRotation({
    pool: new TavilyKeyPool(async () => []),
    attempt: async () => 'unused',
    onEmpty: () => new Error('no keys'),
    onExhausted: () => new Error('all failed'),
  }),
  error => error.message === 'no keys',
  'withKeyRotation 空池抛 onEmpty',
)
let exhaustedReport
const exhaustedAttempts = []
await rejectsWith(
  () => withKeyRotation({
    pool: new TavilyKeyPool(async () => [{ key: 'k1' }, { key: 'k2' }]),
    attempt: async (key) => {
      exhaustedAttempts.push(key)
      throw new RetryWithNextKey(429, `quota-${key}`)
    },
    onEmpty: () => new Error('no keys'),
    onExhausted: (last, tried) => {
      exhaustedReport = { detail: last?.detail, status: last?.status, tried }
      return new Error('all failed')
    },
  }),
  error => error.message === 'all failed',
  'withKeyRotation 全失败抛 onExhausted',
)
check(
  sameJson(exhaustedAttempts, ['k1', 'k2']) && exhaustedReport.tried === 2
  && exhaustedReport.detail === 'quota-k2' && exhaustedReport.status === 429,
  'onExhausted 收到最后 detail 与尝试次数',
)

// 14e) provider 的 search：429/432 换 key，403 等请求级状态不换，全失败 WEB_PROVIDER_ERROR。
const searchPayload = { results: [{ url: 'https://a.example', title: 'A', content: 'body' }] }
const searchProviderOptions = project({ maxResults: 2 })
const searchProviderWith = pool => new TavilySearchProvider(() => searchProviderOptions, pool)
const rotatingSearch = await withFetch(
  (call, index) => index === 0 ? statusResponse(429, 'rate limited') : jsonResponse(searchPayload),
  () => capture(() => searchProviderWith(poolOf('bad-key', 'good-key')).search({ query: 'q' })),
)
check(rotatingSearch.calls.length === 2, 'search 在 429 后换下一把 key')
check(
  rotatingSearch.calls[0]?.init.headers.authorization === 'Bearer bad-key'
  && rotatingSearch.calls[1]?.init.headers.authorization === 'Bearer good-key',
  'search 的两次尝试使用池中不同 key',
)
check(
  sameJson(rotatingSearch.result.value?.sources, [{ url: 'https://a.example', title: 'A', snippet: 'body' }])
  && rotatingSearch.result.value?.truncated === false,
  '换 key 后返回归一化搜索结果',
)
// 432 = Key/Plan 额度用尽(官方语义),正是多 key 要救的状态。
const quotaSearch = await withFetch(
  (call, index) => index === 0 ? statusResponse(432, 'plan credits exhausted') : jsonResponse(searchPayload),
  () => capture(() => searchProviderWith(poolOf('quota-key', 'next-key')).search({ query: 'q' })),
)
check(
  quotaSearch.calls.length === 2
  && quotaSearch.calls[0]?.init.headers.authorization === 'Bearer quota-key'
  && quotaSearch.calls[1]?.init.headers.authorization === 'Bearer next-key'
  && quotaSearch.result.value?.sources?.length === 1,
  'search 在 432(额度用尽) 时换 key 再成功',
)
const exhaustedSearch = await withFetch(
  () => statusResponse(429, 'quota exceeded'),
  () => capture(() => searchProviderWith(poolOf('k1', 'k2')).search({ query: 'q' })),
)
check(exhaustedSearch.calls.length === 2, 'search 全 429 时每把 key 都尝试一次')
check(
  exhaustedSearch.result.error instanceof WebError && exhaustedSearch.result.error.code === 'WEB_PROVIDER_ERROR',
  'search 全 429 → WEB_PROVIDER_ERROR',
)
check(
  String(exhaustedSearch.result.error?.message).includes('All 2 configured Tavily keys failed')
  && String(exhaustedSearch.result.error?.message).includes('last error'),
  'search 全失败消息含尝试次数与最后错误',
)
const badSearch = await withFetch(
  () => statusResponse(400, 'bad request'),
  () => capture(() => searchProviderWith(poolOf('k1', 'k2')).search({ query: 'q' })),
)
check(
  badSearch.calls.length === 1
  && badSearch.result.error instanceof WebError
  && badSearch.result.error.code === 'WEB_PROVIDER_ERROR'
  && badSearch.result.error.message.includes('bad request'),
  'search 对非 401/429/432/433 不换 key，直接 WEB_PROVIDER_ERROR 并保留 detail',
)
// 403 = URL is not supported(请求级,与 key 无关) → 不得换 key 重试。
// Tavily 的错误体是嵌套的 `{ detail: { error } }`：detail 的具体原因必须保留。
const unsupportedSearch = await withFetch(
  () => new Response(JSON.stringify({ detail: { error: '[403] URL is not supported' } }), { status: 403 }),
  () => capture(() => searchProviderWith(poolOf('k1', 'k2')).search({ query: 'q' })),
)
check(
  unsupportedSearch.calls.length === 1
  && unsupportedSearch.result.error instanceof WebError
  && unsupportedSearch.result.error.code === 'WEB_PROVIDER_ERROR'
  && unsupportedSearch.result.error.message.includes('[403] URL is not supported'),
  'search 对 403(URL 不支持,请求级) 不换 key，且保留嵌套 detail',
)
const unprocessableSearch = await withFetch(
  () => new Response('not json', { status: 200 }),
  () => capture(() => searchProviderWith(poolOf('k1')).search({ query: 'q' })),
)
check(
  unprocessableSearch.result.error instanceof WebError
  && unprocessableSearch.result.error.code === 'WEB_PROVIDER_ERROR'
  && unprocessableSearch.result.error.message.includes('unprocessable'),
  'search 的 JSON 解析失败仍 WEB_PROVIDER_ERROR',
)

// 14f) apply 的池接线：字面 key 最高优先、apiKeyEnvs 顺序生效、回退 apiKeyEnv，
// 并且搜索与原生工具共享同一个轮询池。
function activationHarness({ patch = {}, credentials = {} } = {}) {
  const providers = []
  const tools = []
  const ctx = {
    web: { registerSearchProvider(provider) { providers.push(provider) } },
    tools: { register(definition) { tools.push(definition) } },
    get(name) {
      if (name === 'credentials') return { resolve: async ref => ({ value: credentials[ref] }) }
      if (name === 'launchEnvironment') return { get: () => undefined }
      return undefined
    },
  }
  apply(ctx, Config(patch))
  return { provider: providers[0], tools }
}
const literalHarness = activationHarness({
  patch: { apiKey: 'tvly-literal', apiKeyEnvs: ['KEY_A'] },
  credentials: { KEY_A: 'k-env-a' },
})
const literalFirstSearch = await withFetch(
  () => jsonResponse(searchPayload),
  () => capture(() => literalHarness.provider.search({ query: 'q' })),
)
const literalSecondSearch = await withFetch(
  () => jsonResponse(searchPayload),
  () => capture(() => literalHarness.provider.search({ query: 'q' })),
)
check(
  literalFirstSearch.calls.length === 1
  && literalFirstSearch.calls[0]?.init.headers.authorization === 'Bearer tvly-literal',
  'apply 的池把字面 key 排在第一',
)
check(
  literalSecondSearch.calls.length === 1
  && literalSecondSearch.calls[0]?.init.headers.authorization === 'Bearer k-env-a',
  '下一次搜索轮转到 credential 引用',
)
const refsHarness = activationHarness({
  patch: { apiKeyEnvs: ['KEY_A', 'KEY_B'] },
  credentials: { KEY_A: 'k1', KEY_B: 'k2' },
})
const refsRotated = await withFetch(
  (call, index) => index === 0 ? statusResponse(429, 'quota') : jsonResponse(searchPayload),
  () => capture(() => refsHarness.provider.search({ query: 'q' })),
)
check(
  refsRotated.calls.length === 2
  && refsRotated.calls[0]?.init.headers.authorization === 'Bearer k1'
  && refsRotated.calls[1]?.init.headers.authorization === 'Bearer k2'
  && refsRotated.result.value?.sources?.length === 1,
  'apply 按 apiKeyEnvs 顺序解析并在 429 时换 key',
)
const fallbackHarness = activationHarness({
  patch: { apiKeyEnv: 'SINGLE_KEY' },
  credentials: { SINGLE_KEY: 'k-single' },
})
const fallbackHarnessCall = await withFetch(
  () => jsonResponse(searchPayload),
  () => capture(() => fallbackHarness.provider.search({ query: 'q' })),
)
check(
  fallbackHarnessCall.calls[0]?.init.headers.authorization === 'Bearer k-single',
  'apiKeyEnvs 为空时 apply 回退 [apiKeyEnv]',
)
throws(() => activationHarness({ patch: { apiKeyEnvs: ['BAD-REF'] } }), 'apply 在激活期拒绝非法 apiKeyEnvs 引用')

const sharedHarness = activationHarness({
  patch: { apiKeyEnvs: ['KEY_A', 'KEY_B'] },
  credentials: { KEY_A: 'shared-1', KEY_B: 'shared-2' },
})
const sharedSearchCall = await withFetch(
  () => jsonResponse(searchPayload),
  () => capture(() => sharedHarness.provider.search({ query: 'q' })),
)
const sharedExtract = sharedHarness.tools.find(definition => definition.name === TAVILY_TOOL_NAMES.extract)
const sharedToolCall = await withFetch(
  () => jsonResponse(extractReply),
  () => capture(() => sharedExtract.execute({ urls: ['https://example.com'] }, {})),
)
check(
  sharedSearchCall.calls[0]?.init.headers.authorization === 'Bearer shared-1'
  && sharedToolCall.calls[0]?.init.headers.authorization === 'Bearer shared-2',
  '搜索与原生工具共享同一个轮询池(一次搜索推进后工具用下一把 key)',
)

// 14g) 工具 runtime 在 429/432 时换 key；403 不换；全失败映射 TAVILY_HTTP_ERROR 并带尝试次数。
const rotatingToolRuntime = createToolRuntime({ settings: () => defaultToolSettings, keyPool: poolOf('t1', 't2') })
const rotatingToolCall = await withFetch(
  (call, index) => index === 0 ? statusResponse(429, 'quota') : jsonResponse(extractReply),
  () => capture(() => rotatingToolRuntime.post('/extract', { urls: ['https://example.com'] }, defaultToolSettings)),
)
check(
  rotatingToolCall.calls.length === 2
  && rotatingToolCall.calls[0]?.init.headers.authorization === 'Bearer t1'
  && rotatingToolCall.calls[1]?.init.headers.authorization === 'Bearer t2',
  '工具 transport 在 429 时换下一把 key',
)
check(sameJson(rotatingToolCall.result.value, extractReply), '工具换 key 后返回解码后的 JSON')
const quotaToolCall = await withFetch(
  (call, index) => index === 0 ? statusResponse(432, 'plan credits exhausted') : jsonResponse(extractReply),
  () => capture(() => createToolRuntime({
    settings: () => defaultToolSettings,
    keyPool: poolOf('q1', 'q2'),
  }).post('/extract', { urls: ['https://example.com'] }, defaultToolSettings)),
)
check(
  quotaToolCall.calls.length === 2
  && quotaToolCall.calls[0]?.init.headers.authorization === 'Bearer q1'
  && quotaToolCall.calls[1]?.init.headers.authorization === 'Bearer q2',
  '工具 transport 在 432(额度用尽) 时换下一把 key',
)
const unsupportedToolCall = await withFetch(
  () => new Response(JSON.stringify({ detail: { error: '[403] URL is not supported' } }), { status: 403 }),
  () => capture(() => createToolRuntime({
    settings: () => defaultToolSettings,
    keyPool: poolOf('t1', 't2'),
  }).post('/extract', {}, defaultToolSettings)),
)
check(
  unsupportedToolCall.calls.length === 1
  && unsupportedToolCall.result.error instanceof TavilyToolError
  && unsupportedToolCall.result.error.code === 'TAVILY_HTTP_ERROR'
  && unsupportedToolCall.result.error.message.includes('[403] URL is not supported'),
  '工具 transport 对 403(请求级) 不换 key，且保留嵌套 detail',
)
const exhaustedToolCall = await withFetch(
  () => statusResponse(429, 'quota'),
  () => capture(() => createToolRuntime({
    settings: () => defaultToolSettings,
    keyPool: poolOf('t1', 't2'),
  }).post('/extract', {}, defaultToolSettings)),
)
check(
  exhaustedToolCall.calls.length === 2
  && exhaustedToolCall.result.error instanceof TavilyToolError
  && exhaustedToolCall.result.error.code === 'TAVILY_HTTP_ERROR'
  && exhaustedToolCall.result.error.message.includes('All 2 configured Tavily keys failed')
  && exhaustedToolCall.result.error.message.includes('last error'),
  '工具全 key 失败 → TAVILY_HTTP_ERROR 且消息含尝试次数与最后错误',
)

// ---- 搜索可用性判定 ----
// available() 仍是本地廉价判断（任一 credential 来源 + baseURL/maxResults 合法），
// 不读凭证库：key 池在每次操作时解析。
const availabilityPool = new TavilyKeyPool(async () => [])
const availableWith = patch => new TavilySearchProvider(
  () => ({ ...project({}), ...patch }),
  availabilityPool,
).available()
check(availableWith({}) === true, '默认有 apiKeyEnv 引用时可用')
check(availableWith({ apiKeyEnv: '', apiKeyEnvs: ['KEY_A'] }) === true, 'apiKeyEnvs 非空时可用')
check(availableWith({ apiKeyEnv: '', apiKeyEnvs: [] }) === false, '无任何 credential 来源时不可用')
check(availableWith({ apiKey: 'tvly-x', apiKeyEnv: '', apiKeyEnvs: [] }) === true, '仅字面 key 时可用')
check(availableWith({ baseURL: 'nope' }) === false, '相对 URL 时不可用')
check(availableWith({ maxResults: 0 }) === false, '结果上限非法时不可用')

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
  /** A one-key pool over the live credential, the shape apply() builds for one reference. */
  const livePool = () => new TavilyKeyPool(async () => [{ key: liveKey, ref: 'TAVILY_API_KEY' }])

  // 1) 旧行为：默认配置（apiKeyEnv 引用）经池解析后真实搜索。
  const live = new TavilySearchProvider(() => project({ maxResults: 2 }), livePool())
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

  // 2) 新增：显式 apiKeyEnvs 配置与旧行为等价（同一个 credential 引用）。
  const envsOptions = toProviderOptions(readConfig(Config({ apiKeyEnvs: ['TAVILY_API_KEY'], maxResults: 2 })))
  check(sameJson(envsOptions.apiKeyEnvs, ['TAVILY_API_KEY']), 'apiKeyEnvs 配置被投影为引用列表')
  const envsLive = new TavilySearchProvider(() => envsOptions, livePool())
  const envsSearch = await capture(() => envsLive.search({ query: 'DeepSeek Harness 插件开发', maxResults: 5 }))
  check(
    envsSearch.error === undefined && envsSearch.value.sources.length > 0 && envsSearch.value.sources.length <= 2,
    envsSearch.error !== undefined
      ? `apiKeyEnvs 配置的真实搜索失败：${envsSearch.error.message}`
      : `apiKeyEnvs 配置的真实搜索返回 ${envsSearch.value.sources.length} 条（≤ 配置上限 2）`,
  )

  // 工具走真实 createToolRuntime（真实 HTTP）；不跑 crawl（费用/耗时）。
  const liveRuntime = createToolRuntime({ settings: () => defaultToolSettings, keyPool: livePool() })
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

// ---- 15) 卡片字段表与宿主是单一事实源 ----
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

// ---- 15b) 字典本身:两种语言的 key 集合必须逐字一致(无缺翻译) ----
const enKeys = Object.keys(en).sort()
const zhKeys = Object.keys(zh).sort()
check(sameValues(enKeys, zhKeys), `en/zh 字典 key 集合完全一致(各 ${enKeys.length} 个 key,无缺翻译)`)
check(
  enKeys.every(key => en[key].length > 0 && zh[key].length > 0),
  '每个字典 key 在 en/zh 里都是非空文案',
)

// ---- 16) 草稿规则 ----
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

// ---- 17) 卡片写入器（stub 服务）----
const tick = () => new Promise(resolve => setTimeout(resolve, 0))

/**
 * Stub the two services the form binds. The scope models a host that persists:
 * `set`/`unset` update the snapshot's user layer AND re-resolve `value` from
 * base + user (a real host re-reads after a write), which is exactly what the
 * form re-reads to confirm a write landed. Each flag injects one failure mode.
 */
function harness({
  configured = true,
  configuredFor = undefined,
  section = {},
  failSet = false,
  failDescribe = false,
  throwOnSet = false,
  silentDrop = false,
  gate = null,
} = {}) {
  const state = {
    writes: [], unsets: [], describeCalls: [], setCalls: [], order: [], listeners: [], scopeDisposed: 0, remoteDisposed: 0,
  }
  // A real section always carries the schema's defaults, so the stub does too.
  const baseValue = {
    apiKeyEnv: 'TAVILY_API_KEY',
    maxResults: 7,
    topic: 'general',
    toolsEnabled: true,
    snippetMaxChars: 600,
    ...section,
  }
  const snapshot = { status: 'ready', value: { ...baseValue }, user: {}, writable: true }
  const scope = {
    getSnapshot: () => snapshot,
    subscribe: (listener) => { state.listeners.push(listener); return () => { state.scopeDisposed++ } },
    set: async (field, value) => {
      state.writes.push([field, value])
      state.order.push(['set', field])
      if (gate !== null) await gate
      if (throwOnSet) throw new Error('transport down')
      if (silentDrop) return
      snapshot.user = { ...snapshot.user, [field]: value }
      // A real host re-reads the schema-resolved value after a write.
      snapshot.value = { ...baseValue, ...snapshot.user }
    },
    unset: async (field) => {
      state.unsets.push(field)
      state.order.push(['unset', field])
      if (gate !== null) await gate
      if (throwOnSet) throw new Error('transport down')
      if (silentDrop) return
      const next = { ...snapshot.user }
      delete next[field]
      snapshot.user = next
      snapshot.value = { ...baseValue, ...snapshot.user }
    },
  }
  const remote = {
    $on: (event, listener) => { state.listeners.push({ event, listener }); return () => { state.remoteDisposed++ } },
    credentials: {
      describe: async (refs) => {
        state.describeCalls.push([...refs])
        state.order.push(['describe', [...refs]])
        if (failDescribe) throw new Error('credentials unavailable')
        const value = {}
        for (const ref of refs) value[ref] = { configured: configuredFor?.[ref] ?? configured, writable: true }
        return { ok: true, value }
      },
      set: async (ref, value) => {
        state.setCalls.push([ref, value])
        state.order.push(['credential-set', ref])
        if (failSet) throw new Error('write refused')
      },
    },
  }
  return { scope, remote, state, snapshot }
}

/** The first (and, for a legacy one-key section, the only) key row. */
const keyRowOf = form => form.keyRows()[0]

const main = harness()
const form = new CardForm(main.scope, main.remote)
await tick()
check(main.state.describeCalls.length === 1 && Array.isArray(main.state.describeCalls[0]), '凭证读取用位置参数数组调用 remote.credentials.describe')
check(sameJson(main.state.describeCalls[0], ['TAVILY_API_KEY']), '默认老配置只读取 1 个引用')
check(form.keyRows().length === 1 && form.keyRows()[0].id === 'base:0:TAVILY_API_KEY', '默认老配置渲染 1 行且行 id 稳定')
check(keyRowOf(form).configured === true, '行徽标反映凭证域的 configured')
form.editKeyValue(keyRowOf(form).id, 'tvly-x')
check(
  keyRowOf(form).dirty === true && form.plan().length === 0 && form.shell().dirty === true,
  '密钥草稿进入 dirty,但不产生设置 plan',
)
await form.save()
check(
  main.state.setCalls.length === 1 && main.state.setCalls[0][0] === 'TAVILY_API_KEY' && main.state.setCalls[0][1] === 'tvly-x',
  '保存走 remote.credentials.set(ref, value)（位置参数）',
)
check(
  keyRowOf(form).staged === '' && keyRowOf(form).dirty === false && form.shell().dirty === false,
  '保存成功后清空密钥草稿',
)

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
form.editKeyValue(keyRowOf(form).id, 'tvly-late')
await form.save()
check(
  main.state.writes.length === beforeMixed.writes && main.state.setCalls.length === beforeMixed.sets,
  '任一草稿非法 → 整个保存被拒(设置与凭证都不写)',
)
check(form.shell().failed === true && keyRowOf(form).staged === 'tvly-late', '被拒的保存标记 failed 并保留密钥草稿')
form.discard()
check(form.plan().length === 0 && keyRowOf(form).staged === '' && form.shell().dirty === false, 'discard 同时清掉设置与密钥草稿')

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
refusedCredentialForm.editKeyValue(keyRowOf(refusedCredentialForm).id, 'tvly-y')
await refusedCredentialForm.save()
check(
  refusedCredentialForm.shell().failed === true && keyRowOf(refusedCredentialForm).staged === 'tvly-y',
  '凭证写入被拒时保留草稿并标记失败',
)
check(
  keyRowOf(refusedCredentialForm).unknown === false && keyRowOf(refusedCredentialForm).configured === true,
  '凭证写入被拒不改动 unknown/configured(拒绝只说明卡片层面的失败)',
)
refusedCredentialForm.dispose()

const readFail = harness({ failDescribe: true })
const readFailForm = new CardForm(readFail.scope, readFail.remote)
await tick()
check(keyRowOf(readFailForm).configured === false, '凭证读取失败不致命,卡片仍可用')
check(keyRowOf(readFailForm).unknown === true, '凭证读取失败标 unknown,而不是宣称"未配置"')
readFailForm.edit('topic', 'news')
await readFailForm.save()
check(JSON.stringify(readFail.state.writes) === '[["topic","news"]]', '凭证平面故障不影响设置写入')
readFailForm.dispose()

// ---- 18) 凭证三态(unknown)与来源层(source) ----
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
 * 每次应答覆盖请求里的全部引用(多行卡片会一次读多行);另外记录
 * `credentials/reference-updated` 监听器,便于 `invalidate()` 触发重读。
 */
function credentialPlane({ script = [], failSet = false } = {}) {
  const state = { describes: 0, setCalls: [], events: [] }
  const snapshot = { status: 'ready', value: { apiKeyEnv: 'TAVILY_API_KEY' }, user: {}, writable: true }
  const scope = {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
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
        const value = {}
        for (const ref of refs) {
          value[ref] = {
            configured: entry.configured,
            writable: entry.writable,
            ...entry.source === undefined ? {} : { source: entry.source },
          }
        }
        return { ok: true, value }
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

/** 断言一条行凭证状态,输出够诊断的差异(行状态与旧三态字段同名)。 */
function sameCredential(actual, expected) {
  return actual.unknown === expected.unknown
    && actual.configured === expected.configured
    && actual.writable === expected.writable
    && actual.source === expected.source
}

// 18.1 宿主未应答:unknown 为真,且不能把初始的 configured:false 当事实
const unanswered = credentialPlane({ script: [{ pending: true }] })
const unansweredForm = new CardForm(unanswered.scope, unanswered.remote)
check(keyRowOf(unansweredForm).unknown === true, '宿主未应答时 keyRows()[0].unknown 为真(首帧不宣称"未配置")')
await tick()
check(
  keyRowOf(unansweredForm).unknown === true && keyRowOf(unansweredForm).configured === false,
  '等待应答期间保持 unknown,configured 只是"上次已知"',
)
unansweredForm.dispose()

// 18.2 describe reject:保留上次已知值,只把 unknown 置真
const rejected = credentialPlane({
  script: [{ configured: true, writable: false, source: 'env' }, { reject: true }],
})
const rejectedForm = new CardForm(rejected.scope, rejected.remote)
await tick()
check(
  sameCredential(keyRowOf(rejectedForm), { unknown: false, configured: true, writable: false, source: 'env' }),
  '成功应答写入 configured/writable/source 且 unknown=false',
)
rejected.invalidate()
await tick()
check(
  sameCredential(keyRowOf(rejectedForm), { unknown: true, configured: true, writable: false, source: 'env' }),
  'describe reject → unknown=true 且保留上次已知的 configured/writable/source',
)
check(
  keyRowOf(rejectedForm).unknown === true
  && keyRowOf(rejectedForm).configured === true
  && keyRowOf(rejectedForm).writable === false
  && keyRowOf(rejectedForm).source === 'env',
  '事件重读失败不清空已知状态(回归修复: reloadKey 保留旧 facts)',
)
rejectedForm.dispose()

// 18.3 应答 ok:false:与 reject 同样进入 unknown,不回落成"未配置"
const notOk = credentialPlane({
  script: [{ configured: true, writable: true, source: 'file' }, { ok: false }],
})
const notOkForm = new CardForm(notOk.scope, notOk.remote)
await tick()
notOk.invalidate()
await tick()
check(
  sameCredential(keyRowOf(notOkForm), { unknown: true, configured: true, writable: true, source: 'file' }),
  'describe 返回 ok:false → unknown=true 且保留上次已知值',
)
check(
  keyRowOf(notOkForm).unknown === true
  && keyRowOf(notOkForm).configured === true
  && keyRowOf(notOkForm).writable === true
  && keyRowOf(notOkForm).source === 'file',
  'ok:false 失败不清空已知状态(回归修复)',
)
notOkForm.dispose()

// 18.4 成功应答省略 source:必须清掉上一次报告的层,不能残留
const layerCleared = credentialPlane({
  script: [{ configured: true, writable: false, source: 'env' }, { configured: false, writable: true }],
})
const layerClearedForm = new CardForm(layerCleared.scope, layerCleared.remote)
await tick()
check(keyRowOf(layerClearedForm).source === 'env', '首次应答报告 source=env')
layerCleared.invalidate()
await tick()
check(
  sameCredential(keyRowOf(layerClearedForm), { unknown: false, configured: false, writable: true, source: undefined }),
  '应答省略 source → 清掉旧层(source=undefined)且 unknown=false',
)
layerClearedForm.dispose()

// 18.5 每次应答刷新都会 publish;同值保持状态,值变化带上新 source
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
check(
  credentialPublishes === 1 && steadyForm.keyRows()[0].unknown === false && steadyForm.keyRows()[0].source === 'env',
  '同值重复应答刷新一次,行状态保持(configured/source 不被清掉)',
)
steady.invalidate()
await tick()
check(
  credentialPublishes === 2
  && sameCredential(keyRowOf(steadyForm), { unknown: false, configured: true, writable: true, source: 'user-env' }),
  '值真的变化时刷新并带上新 source',
)
steadyForm.dispose()

// 18.6 凭证写入成功、随后的重读失败:写入仍算成功,但状态变 unknown
const writeThenFail = credentialPlane({
  script: [{ configured: false, writable: true }, { reject: true }],
})
const writeThenFailForm = new CardForm(writeThenFail.scope, writeThenFail.remote)
await tick()
check(keyRowOf(writeThenFailForm).unknown === false, '写入前先有已知状态')
writeThenFailForm.editKeyValue(keyRowOf(writeThenFailForm).id, 'tvly-x')
await writeThenFailForm.save()
check(writeThenFail.state.setCalls.length === 1 && writeThenFail.state.setCalls[0][1] === 'tvly-x', '凭证写入发出')
check(writeThenFailForm.shell().failed === false, '写入成功但重读失败 → save 不算失败')
check(
  keyRowOf(writeThenFailForm).unknown === true && keyRowOf(writeThenFailForm).staged === '',
  '重读失败 → unknown=true(不宣称"未配置"),草稿仍按写入已落盘清空',
)
writeThenFailForm.dispose()

// 18.7 凭证写入被拒:卡片级 failed 负责呈现,凭证读取状态不被这次拒绝改动
// (已知状态下的拒绝在 §17 的 refusedCredentialForm 上断言;这里补 unknown 状态。)
const refusedWhileUnknown = credentialPlane({ script: [{ pending: true }], failSet: true })
const refusedWhileUnknownForm = new CardForm(refusedWhileUnknown.scope, refusedWhileUnknown.remote)
refusedWhileUnknownForm.editKeyValue(keyRowOf(refusedWhileUnknownForm).id, 'tvly-z')
await refusedWhileUnknownForm.save()
check(
  refusedWhileUnknownForm.shell().failed === true && keyRowOf(refusedWhileUnknownForm).unknown === true,
  'unknown 状态下凭证写入被拒 → shell.failed 为真,unknown 保持为真',
)
refusedWhileUnknownForm.dispose()

// ---- 19) 多 key 行模型：默认行、引用列表、命名/改名/移除与分批读取 ----
// 19a) 纯 helper：引用列表、默认命名、POSIX 校验。
check(sameJson(credentialRefsIn({ value: {} }), ['TAVILY_API_KEY']), 'credentialRefsIn 空 section 回退默认引用')
check(sameJson(credentialRefsIn({ value: { apiKeyEnv: 'MY_KEY' } }), ['MY_KEY']), 'credentialRefsIn 回退 apiKeyEnv')
check(
  sameJson(credentialRefsIn({ value: { apiKeyEnvs: ['KEY_A', 'KEY_B'] } }), ['KEY_A', 'KEY_B']),
  'credentialRefsIn 非空 apiKeyEnvs 优先且保序',
)
check(
  sameJson(credentialRefsIn({ value: { apiKeyEnvs: [], apiKeyEnv: 'MY_KEY' } }), ['MY_KEY']),
  'credentialRefsIn 空 apiKeyEnvs 回退 apiKeyEnv',
)
check(
  sameJson(credentialRefsIn({ value: { apiKeyEnvs: ['KEY_A', '', 'KEY_B'] } }), ['KEY_A', 'KEY_B']),
  'credentialRefsIn 过滤空引用',
)
check(sameJson(credentialRefsIn({ value: { apiKeyEnvs: 'nope' } }), ['TAVILY_API_KEY']), 'credentialRefsIn 非数组回退默认引用')

check(nextKeyRef(new Set()) === 'TAVILY_API_KEY', 'nextKeyRef 首个默认名')
check(nextKeyRef(new Set(['TAVILY_API_KEY'])) === 'TAVILY_API_KEY_2', 'nextKeyRef 第二个默认名 _2')
check(nextKeyRef(new Set(['TAVILY_API_KEY', 'TAVILY_API_KEY_2'])) === 'TAVILY_API_KEY_3', 'nextKeyRef 继续递增 _3')
check(
  nextKeyRef(new Set(['TAVILY_API_KEY', 'TAVILY_API_KEY_2', 'TAVILY_API_KEY_3'])) === 'TAVILY_API_KEY_4',
  'nextKeyRef 越过已占用的连续后缀',
)
check(nextKeyRef(new Set(['OTHER_REF'])) === 'TAVILY_API_KEY', 'nextKeyRef 默认名未被占用时仍用 TAVILY_API_KEY')
check(nextKeyRef(new Set(['TAVILY_API_KEY_2'])) === 'TAVILY_API_KEY', 'nextKeyRef 只跳过真正占用的名字')

check(['A', '_A1', 'TAVILY_API_KEY_2'].every(isValidCredentialRef), 'isValidCredentialRef 接受 POSIX 标识符')
check(
  ['', '1A', 'A-B', 'A B', '$X'].every(ref => !isValidCredentialRef(ref)),
  'isValidCredentialRef 拒绝非 POSIX 引用',
)

// 19b) 默认行与 apiKeyEnvs 顺序。
const singleKey = harness()
const singleKeyForm = new CardForm(singleKey.scope, singleKey.remote)
await tick()
check(
  singleKeyForm.keyRows().length === 1 && singleKeyForm.keyRows()[0].ref === 'TAVILY_API_KEY',
  '旧单 key 配置打开为 1 行(apiKeyEnv 回退)',
)
check(
  singleKeyForm.keyRows()[0].id === 'base:0:TAVILY_API_KEY' && singleKeyForm.keyRows()[0].refInvalid === false,
  'section 行带稳定 id 且引用合法',
)
check(
  ['id', 'ref', 'staged', 'dirty', 'saving', 'configured', 'source', 'writable', 'unknown', 'refInvalid', 'refDuplicate']
    .every(field => field in singleKeyForm.keyRows()[0]),
  'KeyRowState 暴露视图需要的全部字段',
)

const customFallback = harness({ section: { apiKeyEnv: 'CUSTOM_KEY' } })
const customFallbackForm = new CardForm(customFallback.scope, customFallback.remote)
await tick()
check(
  sameJson(customFallbackForm.keyRows().map(row => row.ref), ['CUSTOM_KEY']),
  'apiKeyEnvs 缺失时回退 apiKeyEnv 作为唯一行的引用',
)

const orderedKeys = harness({ section: { apiKeyEnvs: ['KEY_A', 'KEY_B', 'KEY_C'] } })
const orderedKeysForm = new CardForm(orderedKeys.scope, orderedKeys.remote)
await tick()
check(
  sameJson(orderedKeysForm.keyRows().map(row => row.ref), ['KEY_A', 'KEY_B', 'KEY_C']),
  'apiKeyEnvs 顺序映射为行顺序(轮换顺序)',
)
check(new Set(orderedKeysForm.keyRows().map(row => row.id)).size === 3, '多行 id 唯一')
check(
  orderedKeys.state.describeCalls.length === 1 && sameJson(orderedKeys.state.describeCalls[0], ['KEY_A', 'KEY_B', 'KEY_C']),
  '同一批引用一次性 describe(不超过 64)',
)
orderedKeysForm.dispose()
customFallbackForm.dispose()

// 19c) addKey / renameKey / removeKey / discard。
const naming = harness()
const namingForm = new CardForm(naming.scope, naming.remote)
await tick()
namingForm.addKey()
check(
  sameJson(namingForm.keyRows().map(row => row.ref), ['TAVILY_API_KEY', 'TAVILY_API_KEY_2']),
  'addKey 自动命名第一个新行 _2',
)
check(namingForm.keyRows()[1].id === 'key-1' && namingForm.keyRows()[1].staged === '', 'addKey 生成稳定唯一 id 与空草稿')
namingForm.addKey()
check(
  sameJson(namingForm.keyRows().map(row => row.ref), ['TAVILY_API_KEY', 'TAVILY_API_KEY_2', 'TAVILY_API_KEY_3']),
  'addKey 继续自动命名 _3',
)
check(namingForm.shell().dirty === true && namingForm.shell().invalid === false, '新增行让卡片进入 dirty 且不标红')

const renamedRowId = namingForm.keyRows()[1].id
namingForm.editKeyValue(renamedRowId, 'typed')
namingForm.renameKey(renamedRowId, 'MY_TAVILY_KEY')
check(
  namingForm.keyRows()[1].ref === 'MY_TAVILY_KEY' && namingForm.keyRows()[1].staged === 'typed',
  'renameKey 改引用但保留已输入值',
)
check(namingForm.keyRows()[1].id === renamedRowId, 'renameKey 保持行 id 不变')
namingForm.renameKey(renamedRowId, 'BAD-REF')
check(
  namingForm.keyRows()[1].refInvalid === true && namingForm.shell().invalid === true,
  '非法引用立即标 refInvalid/shell.invalid',
)
const beforeBadRef = {
  writes: naming.state.writes.length,
  unsets: naming.state.unsets.length,
  sets: naming.state.setCalls.length,
}
await namingForm.save()
check(
  naming.state.writes.length === beforeBadRef.writes
  && naming.state.unsets.length === beforeBadRef.unsets
  && naming.state.setCalls.length === beforeBadRef.sets,
  '非法引用拒绝整批保存(设置与凭证都不写)',
)
check(
  namingForm.shell().failed === true && namingForm.keyRows()[1].staged === 'typed',
  '被拒的保存标记 failed 并保留行草稿',
)
namingForm.renameKey(renamedRowId, 'TAVILY_API_KEY')
check(
  namingForm.keyRows()[1].refDuplicate === true && namingForm.shell().invalid === true,
  '重复引用立即标 refDuplicate/shell.invalid',
)
namingForm.renameKey(renamedRowId, 'MY_TAVILY_KEY')
check(
  namingForm.keyRows()[1].refDuplicate === false && namingForm.shell().invalid === false,
  'renameKey 改回合法唯一引用后恢复',
)
namingForm.removeKey('missing-row-id')
check(namingForm.keyRows().length === 3, 'removeKey 对未知 id 是 no-op')
namingForm.discard()
check(
  sameJson(namingForm.keyRows().map(row => row.ref), ['TAVILY_API_KEY']),
  'discard 丢弃新增/改名行,回到 section 的有效行',
)
check(
  namingForm.keyRows().every(row => row.staged === '') && namingForm.shell().dirty === false,
  'discard 清空行草稿与 dirty',
)
namingForm.dispose()

// removeKey 只改列表,不写凭证;移除全部行后保存走 unset。
const removal = harness()
const removalForm = new CardForm(removal.scope, removal.remote)
await tick()
removalForm.addKey()
const removedRowId = removalForm.keyRows()[1].id
removalForm.editKeyValue(removedRowId, 'typed-then-removed')
removalForm.removeKey(removedRowId)
check(sameJson(removalForm.keyRows().map(row => row.ref), ['TAVILY_API_KEY']), 'removeKey 只移除该行')
check(removal.state.setCalls.length === 0, 'removeKey 不写任何凭证')
check(removalForm.shell().dirty === false, '删回与 section 相同的列表后不再 dirty')
removalForm.removeKey(removalForm.keyRows()[0].id)
check(removalForm.keyRows().length === 0 && removalForm.shell().dirty === true, '移除全部行后 keyRows 为空且 dirty')
await removalForm.save()
check(
  sameJson(removal.state.unsets, ['apiKeyEnvs']) && removal.state.writes.length === 0,
  '空列表保存走 scope.unset(apiKeyEnvs),不写空数组',
)
check(removal.state.setCalls.length === 0, '空列表保存不写任何凭证')
check(
  sameJson(removalForm.keyRows().map(row => row.ref), ['TAVILY_API_KEY']) && removalForm.shell().dirty === false,
  'unset 成功后重新显示 section 的回退行且不再 dirty',
)
removalForm.dispose()

// 19d) 保存事务:先写引用列表,再按行顺序写凭证,每行用 describe 确认。
const transaction = harness()
const transactionForm = new CardForm(transaction.scope, transaction.remote)
await tick()
transactionForm.addKey()
const [transactionFirst, transactionSecond] = transactionForm.keyRows()
transactionForm.editKeyValue(transactionFirst.id, 'first-secret')
transactionForm.editKeyValue(transactionSecond.id, 'second-secret')
check(transactionForm.plan().length === 0 && transactionForm.shell().dirty === true, 'key 行草稿不进入 settings plan')
await transactionForm.save()
check(
  sameJson(transaction.state.writes, [['apiKeyEnvs', ['TAVILY_API_KEY', 'TAVILY_API_KEY_2']]]),
  '保存先写 apiKeyEnvs 引用列表',
)
check(
  sameJson(transaction.state.setCalls, [
    ['TAVILY_API_KEY', 'first-secret'],
    ['TAVILY_API_KEY_2', 'second-secret'],
  ]),
  '随后按行顺序写每个凭证',
)
const refsWriteAt = transaction.state.order.findIndex(entry => entry[0] === 'set' && entry[1] === 'apiKeyEnvs')
const firstCredentialAt = transaction.state.order.findIndex(entry => entry[0] === 'credential-set')
check(refsWriteAt >= 0 && firstCredentialAt > refsWriteAt, '引用列表先于凭证写入(落地的 key 一定可达)')
check(
  transaction.state.describeCalls.some(refs => sameJson(refs, ['TAVILY_API_KEY']))
  && transaction.state.describeCalls.some(refs => sameJson(refs, ['TAVILY_API_KEY_2'])),
  '每行写入后用 describe([ref]) 确认 configured',
)
check(
  transactionForm.keyRows().every(row => row.staged === '' && row.dirty === false) && transactionForm.shell().dirty === false,
  '全部成功后才清空行草稿与 dirty',
)
transactionForm.dispose()

// 19e) 保存期间的新值保留,只清本次成功写入的旧值。
let releaseKey = () => {}
const keyGate = new Promise(resolve => { releaseKey = resolve })
const gatedKeys = harness({ gate: keyGate })
const gatedKeysForm = new CardForm(gatedKeys.scope, gatedKeys.remote)
await tick()
gatedKeysForm.addKey()
gatedKeysForm.editKeyValue(gatedKeysForm.keyRows()[1].id, 'first')
const gatedKeySave = gatedKeysForm.save()
await tick()
check(
  gatedKeysForm.keyRows()[1].saving === true && gatedKeysForm.shell().saving === true,
  '保存中行与卡片都标记 saving',
)
gatedKeysForm.editKeyValue(gatedKeysForm.keyRows()[1].id, 'second')
releaseKey()
await gatedKeySave
check(
  sameJson(gatedKeys.state.setCalls, [['TAVILY_API_KEY_2', 'first']])
  && gatedKeysForm.keyRows()[1].staged === 'second',
  '保存期间的新值保留,只清本次写入的旧值',
)
check(gatedKeysForm.shell().saving === false && gatedKeysForm.shell().dirty === true, '保存结束清除 saving,新值仍算未保存')
gatedKeysForm.dispose()

// 19f) describe 按 64 个一批分块：130 行 → 64/64/2。
const manyRefs = Array.from({ length: 130 }, (_, index) => `ROTATION_KEY_${index + 1}`)
const batched = harness({ section: { apiKeyEnvs: manyRefs } })
const batchedForm = new CardForm(batched.scope, batched.remote)
await tick()
await tick()
check(batchedForm.keyRows().length === 130, '130 行的 section 全部渲染')
check(
  sameJson(batched.state.describeCalls.map(batch => batch.length), [64, 64, 2]),
  'describe 按 64 个一批分块(130 行 → 64/64/2)',
)
check(
  batchedForm.keyRows().every(row => row.configured === true && row.unknown === false),
  '分块读取的 configured 结果写回每一行',
)
batchedForm.dispose()

// 19g) 多行混合 summary 的数据与文案（summary 由 config-card 的 keySummary 渲染）。
const mixedSummary = harness({
  section: { apiKeyEnvs: ['KEY_A', 'KEY_B'] },
  configuredFor: { KEY_A: true, KEY_B: false },
})
const mixedSummaryForm = new CardForm(mixedSummary.scope, mixedSummary.remote)
await tick()
const mixedRows = mixedSummaryForm.keyRows()
check(
  mixedRows.length === 2 && mixedRows.filter(row => row.configured).length === 1,
  '多行混合 configured 状态(供 summary.secretPartial 判定 1/2)',
)
check(mixedRows.every(row => row.unknown === false), '多行都已应答时 unknown=false')
check(
  ['summary.secretSet', 'summary.secretUnset', 'summary.secretUnknown', 'summary.secretPartial']
    .every(key => hasCopy(en, key) && hasCopy(zh, key)),
  '密钥 summary 四条文案在 en/zh 都有',
)
check(
  en['summary.secretPartial'].includes('{configured}') && en['summary.secretPartial'].includes('{total}')
  && zh['summary.secretPartial'].includes('{configured}') && zh['summary.secretPartial'].includes('{total}'),
  '多行 summary 文案带 {configured}/{total} 占位符',
)
mixedSummaryForm.dispose()

if (failed > 0) { console.error(`\n${failed} 项检查未通过`); process.exit(1) }
console.log('\n全部通过')
