/**
 * Copy for the Tavily configuration page, routed through the Client locale
 * service (the in-box pages do the same — `ui-plugin.md`: "Route visible UI text
 * through the Client locale service").
 *
 * KEYS ARE FLAT, dotted strings: `t('field.maxResults.hint')` looks up the exact
 * key `field.maxResults.hint`, so no path-resolution semantics are assumed.
 * `card-model.ts` stores keys, never copy, which keeps the model free of language
 * and lets `pnpm test` assert that every field points at one.
 * @module dsh-tavily-search-plugin/client/locales
 */

const keys = {
  'summary.secretSet': ['key configured', '密钥已配置'],
  'summary.secretUnset': ['key not configured', '密钥未配置'],
  'summary.secretUnknown': ['key state unknown', '密钥状态未知'],
  'summary.secretPartial': ['{configured}/{total} keys configured', '{configured}/{total} 个密钥已配置'],
  'summary.dirty': ['unsaved changes', '有未保存改动'],
  'summary.failed': ['last save did not fully apply', '上次保存未全部生效'],
  'summary.readOnly': ['read-only', '只读'],
  'state.unmounted.title': ['Settings services unavailable', '设置服务不可用'],
  'state.unmounted.body': [
    'The plugin did not receive configForms / remote, so the page cannot mount. Check that the profile mounts its settings surface (the web profile does).',
    '插件未拿到 configForms / remote 服务,配置页无法挂载。检查 profile 是否挂载了设置界面(web profile 默认挂载)。',
  ],
  'state.unavailable.title': ['Entry "{ns}" is not writable right now', '条目 "{ns}" 当前不可写'],
  'state.unavailable.body': [
    'Two causes: the entry is not served by the Host (plugin missing or disabled), or this connection keeps configuration in memory (a non-loopback page does not persist). The host half is unaffected — every search still reads this entry\'s config.',
    '两种成因:该条目没有被宿主服务(插件未安装或被禁用),或当前连接把配置保留在内存里(非 loopback 页面不落盘)。host 半不受影响,`ctx.web` 每次搜索仍会读取本条目配置。',
  ],
  'state.unavailable.remedy': [
    'Open the page from the address dsh web printed on the Host machine to get a persistable configuration surface; see the plugin README for whether the entry is served.',
    '在 DSH 主机本机用 dsh web 打印的地址打开页面,可以拿到可持久化的配置面;条目是否被服务见插件 README 的故障排查章节。',
  ],
  'state.loading.title': ['Reading configuration…', '正在读取配置…'],
  'state.loading.body': [
    'Waiting for the Host\'s first settings.describe answer; the form switches to editable as soon as it arrives.',
    '等待 host 端首次回答 settings.describe;到达后卡片会自动切换为可编辑状态。',
  ],
  'readOnly.note': [
    'This settings document is read-only (memory mode or a read-only provider); changes are not persisted.',
    '当前设置文档为只读(memory 模式或只读 provider),所有改动不会持久化。',
  ],
  'key.label': ['API key', 'API key'],
  'key.saving': ['saving…', '保存中…'],
  'key.dirty': ['unsaved', '未保存'],
  'key.configured': ['configured', '已配置'],
  'key.unconfigured': ['not configured', '未配置'],
  'key.placeholder.replace': ['Configured — type a new value to replace', '已配置——输入新值以替换'],
  'key.placeholder.enter': ['Enter a Tavily API key (tvly-...)', '输入 Tavily API Key (tvly-...)'],
  'key.hint': [
    'Stored in the DSH credential domain only (reference {ref}); never returned with the settings document.',
    '写入后仅存于 DSH 凭证域(引用 {ref}),不会随 settings 文档回传。',
  ],
  'key.unknown': ['state unknown', '状态未知'],
  'key.readOnlyNote': [
    'The value comes from {source}, which shadows this reference: the credentials domain refuses writes from here (one would appear to succeed while resolution kept returning that layer\u2019s value). Change it there instead.',
    '当前值由{source}提供并遮蔽该引用,凭证域会拒绝从这里写入(否则会表面写入成功、解析却仍返回该层的值)。请改在那一层设置。',
  ],
  'key.source.env': ['the launch environment', '启动环境'],
  'key.source.projectEnv': ['the project environment', '项目环境'],
  'key.source.userEnv': ['the user environment', '用户环境'],
  'key.source.file': ['the stored credential file', '凭证文件'],
  'key.source.unknown': ['another layer', '另一层'],
  'key.source.other': ['an outer source ({source})', '外层来源({source})'],
  'keys.title': ['API keys', 'API 密钥'],
  'keys.add': ['Add key', '添加密钥'],
  'keys.hint': [
    'Calls rotate round-robin across these references; a non-empty list wins over the single-reference setting.',
    '这些引用之间轮询使用;非空列表优先于单引用字段。',
  ],
  'keys.empty': [
    'No references listed — saving falls back to the single-reference setting.',
    '列表为空——保存后回退到单引用字段。',
  ],
  'keys.removeHint': [
    'Removing a row only stops using that reference; the stored credential is not deleted.',
    '删除行只会停止使用该引用,不会删除已存凭证。',
  ],
  'keys.remove': ['Remove', '删除'],
  'keys.remove.aria': ['Remove key entry {ref}', '删除密钥行 {ref}'],
  'keys.ref.label': ['Reference name', '引用名'],
  'keys.ref.hint': [
    'POSIX identifier; the credential is stored under this name.',
    'POSIX 标识符;凭证以该名称存储。',
  ],
  'keys.ref.invalid': [
    'Use letters, digits and underscore, starting with a letter or underscore',
    '只能使用字母、数字与下划线,且以字母或下划线开头',
  ],
  'keys.ref.duplicate': ['This reference is already used by another row', '该引用已被另一行使用'],
  'footer.failed': [
    'The save did not fully apply; drafts that did not land are kept — fix and retry.',
    '保存未全部生效;未落盘的草稿已保留,请修正或重试。',
  ],
  'footer.discard': ['Discard', '放弃'],
  'footer.save': ['Save', '保存'],
  'footer.saving': ['Saving…', '保存中…'],
  'badge.overridden': ['overridden', '已覆盖'],
  'badge.reset': ['reset', '重置'],
  'invalid.fallback': ['Invalid value', '取值不合法'],
  'field.unset': ['(not set)', '(未设置)'],
  'field.baseURL.label': ['Endpoint', '接口地址'],
  'field.baseURL.hint': [
    'Defaults to https://api.tavily.com; /search is appended by the plugin.',
    '默认 https://api.tavily.com,/search 由插件自动追加。',
  ],
  'field.maxResults.label': ['Max results per search', '每次搜索最多结果数'],
  'field.maxResults.hint': [
    'Upper bound on results Tavily returns per search (1–20); default 7.',
    'Tavily 每次搜索返回的结果数上限(1–20),默认 7。',
  ],
  'field.maxResults.invalid': ['Must be an integer from 1 to 20', '必须是 1–20 的整数'],
  'field.searchDepth.label': ['Search depth', '搜索深度'],
  'field.searchDepth.hint': [
    'basic/fast/ultra-fast cost 1 credit, advanced costs 2.',
    'basic/fast/ultra-fast 计 1 credit,advanced 计 2 credits。',
  ],
  'field.topic.label': ['Topic', '主题类别'],
  'field.topic.hint': [
    'news favours fresh headlines, general is broad search, finance covers market data.',
    'news 偏向实时新闻;general 为通用搜索;finance 为财经数据。',
  ],
  'field.timeRange.label': ['Time range', '时间范围'],
  'field.timeRange.hint': [
    'Tavily\'s current time-window form; it wins over "days back".',
    'Tavily 较新的时间窗形式(优先于「回溯天数」)。',
  ],
  'field.days.label': ['Days back', '回溯天数'],
  'field.days.hint': [
    'Only effective with topic=news; 0 means no window (legacy field — prefer Time range).',
    '仅 topic=news 时生效;0 表示不限时间窗(旧版字段,建议改用「时间范围」)。',
  ],
  'field.days.invalid': ['Must be an integer ≥ 0', '必须是 ≥ 0 的整数'],
  'field.startDate.label': ['Start date', '起始日期'],
  'field.startDate.hint': [
    'Only results published/updated after this date, formatted YYYY-MM-DD.',
    '仅返回该日期之后发布/更新的结果,格式 YYYY-MM-DD。',
  ],
  'field.startDate.invalid': ['Must be a real date in YYYY-MM-DD form', '必须是 YYYY-MM-DD 形式的合法日期'],
  'field.endDate.label': ['End date', '截止日期'],
  'field.endDate.hint': [
    'Only results published/updated before this date, formatted YYYY-MM-DD.',
    '仅返回该日期之前发布/更新的结果,格式 YYYY-MM-DD。',
  ],
  'field.endDate.invalid': ['Must be a real date in YYYY-MM-DD form', '必须是 YYYY-MM-DD 形式的合法日期'],
  'field.chunksPerSource.label': ['Chunks per source', '每源内容块数'],
  'field.chunksPerSource.hint': [
    'Content fragments returned per source (1–3); controls the content length.',
    '每个来源返回的内容片段数(1–3),控制 content 长度。',
  ],
  'field.chunksPerSource.invalid': ['Must be an integer from 1 to 3', '必须是 1–3 的整数'],
  'field.snippetMaxChars.label': ['Snippet cap', '单条摘录上限'],
  'field.snippetMaxChars.hint': [
    'Character cap per source body, ellipsis included; default 600. This is the gate on context use.',
    '每个来源正文的字符上限(含末尾省略号),默认 600;这是控制上下文占用的闸门。',
  ],
  'field.snippetMaxChars.invalid': ['Must be an integer ≥ 16', '必须是 ≥ 16 的整数'],
  'field.includeDomains.label': ['Include domains', '包含域名'],
  'field.includeDomains.hint': [
    'Comma separated; restrict results to these domains (up to 300).',
    '逗号分隔,结果仅限定这些域名(最多 300 个)。',
  ],
  'field.excludeDomains.label': ['Exclude domains', '排除域名'],
  'field.excludeDomains.hint': [
    'Comma separated; drop results from these domains (up to 150).',
    '逗号分隔,从结果中排除这些域名(最多 150 个)。',
  ],
  title: ['Tavily', 'Tavily'],
  description: [
    'Web search through the Tavily API, plus native extract / map / crawl tools.',
    '让网页搜索走 Tavily API,并提供原生 extract / map / crawl 工具。',
  ],
  'field.toolsEnabled.label': ['Extraction tools', '提取类工具'],
  'field.toolsEnabled.hint': [
    'Offer the tavily_extract / tavily_map / tavily_crawl tools to the model. Off keeps only web_search.',
    '向模型提供 tavily_extract / tavily_map / tavily_crawl 三个工具;关闭后只保留 web_search。',
  ],
  'field.extractDepth.label': ['Extraction depth', '提取深度'],
  'field.extractDepth.hint': [
    'advanced also reads tables and embedded content and costs twice the credits.',
    'advanced 会额外读取表格与嵌入内容,消耗双倍 credits。',
  ],
  'field.extractFormat.label': ['Content format', '内容格式'],
  'field.extractFormat.hint': [
    'markdown keeps structure; text is plainer and can be slower.',
    'markdown 保留结构;text 更朴素但可能更慢。',
  ],
  'field.timeoutSeconds.label': ['Tool timeout (s)', '工具超时(秒)'],
  'field.timeoutSeconds.hint': [
    'Longest a single tool call may run before it is stopped (5–300s).',
    '单次工具调用最长运行时间(5–300 秒),超过即中止。',
  ],
  'field.timeoutSeconds.invalid': ['Must be an integer from 5 to 300', '必须是 5–300 的整数'],
  'field.contentMaxChars.label': ['Content cap (characters)', '单页内容上限(字符)'],
  'field.contentMaxChars.hint': [
    'Per-page cap for extracted content, ellipsis included. Cut content is reported as truncated.',
    '每个页面的提取内容上限(含省略号);被截断会在结果里标注。',
  ],
  'field.contentMaxChars.invalid': ['Must be an integer ≥ 1000', '必须是 ≥ 1000 的整数'],
  'field.crawlLimit.label': ['Crawl page budget', '爬取页数预算'],
  'field.crawlLimit.hint': [
    'Pages one crawl may process (1–100). Credits are spent per page.',
    '单次爬取最多处理的页面数(1–100);credits 按页消耗。',
  ],
  'field.crawlLimit.invalid': ['Must be an integer from 1 to 100', '必须是 1–100 的整数'],
  'field.crawlMaxDepth.label': ['Crawl / map depth', '爬取/映射深度'],
  'field.crawlMaxDepth.hint': [
    'How far from the seed URL crawl and map may follow links (1–5).',
    '爬取与映射从种子 URL 向外跟随链接的层数(1–5)。',
  ],
  'field.crawlMaxDepth.invalid': ['Must be an integer from 1 to 5', '必须是 1–5 的整数'],
  'field.crawlMaxBreadth.label': ['Crawl / map breadth', '爬取/映射广度'],
  'field.crawlMaxBreadth.hint': [
    'Links followed per level of the tree (1–500).',
    '树的每一层最多跟随的链接数(1–500)。',
  ],
  'field.crawlMaxBreadth.invalid': ['Must be an integer from 1 to 500', '必须是 1–500 的整数'],
  'field.mapLimit.label': ['Map page budget', '地图页数预算'],
  'field.mapLimit.hint': [
    'URLs one map may process (1–500). Mapping is far cheaper than crawling.',
    '单次站点映射最多处理的 URL 数(1–500);映射远比爬取便宜。',
  ],
  'field.mapLimit.invalid': ['Must be an integer from 1 to 500', '必须是 1–500 的整数'],
  'tool.extract.title': ['Tavily extract', 'Tavily 提取'],
  'tool.map.title': ['Tavily site map', 'Tavily 站点地图'],
  'tool.crawl.title': ['Tavily crawl', 'Tavily 爬取'],
  'tool.preparing': ['Preparing…', '准备中…'],
  'tool.running': ['Running…', '执行中…'],
  'tool.failed': ['Failed', '失败'],
  'tool.truncated': ['truncated', '已截断'],
  'tool.showDetails': ['Show details', '展开详情'],
  'tool.hideDetails': ['Hide details', '收起详情'],
  'tool.summary.urls': ['{count} URLs', '{count} 个链接'],
  'tool.summary.pages': ['{count} pages', '{count} 个页面'],
  'tool.summary.failed': ['{failed} failed', '{failed} 失败'],
  'tool.summary.results': ['{ok} extracted · {failed} failed', '{ok} 成功 · {failed} 失败'],
} as const

/** Every copy key, with its English and Simplified Chinese text. */
export type CopyKey = keyof typeof keys

/** English copy table (the Client locale service takes a flat key → text map). */
export const en: Record<string, string> = Object.fromEntries(
  Object.entries(keys).map(([key, pair]) => [key, pair[0]]),
)

/** Simplified Chinese copy table. */
export const zh: Record<string, string> = Object.fromEntries(
  Object.entries(keys).map(([key, pair]) => [key, pair[1]]),
)
