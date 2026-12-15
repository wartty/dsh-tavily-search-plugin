/**
 * 客户端**视图层**渲染回归测试（无浏览器、无网络、无外部依赖）。
 *
 * `lib/client.js` 是给浏览器模块加载器用的 CJS 工厂：加载时调用
 * `window.__ModuleLoader__.load({ id, factory })` 注册自己，factory 的 `require`
 * 只依赖 `react`。因此这个脚本自带三件替身，就能在 Node 里真正渲染出组件树：
 *   1. 假 `window`（接住 factory）与假 `document`（样式注入用）；
 *   2. 极简 React：`createElement` + `useState` / `useSyncExternalStore` /
 *      `useCallback` / `useId`，加上一个"setState 后整树同步重渲染"的渲染器，
 *      元素树就是普通对象（`{ type, props, children }`），不需要 DOM；
 *   3. stub cordis 服务：`slots` / `configForms` / `locale` / `remote`。
 *
 * 然后真的调用 `apply(ctx)`，把插槽注册拿到的组件按**宿主的 props 合并顺序**
 * （`...injected, ...ownerProps`，owner 胜出，见
 * `dsh-client-ui-renderer/lib/client.js:771-777`）渲染出来。覆盖的缺陷：
 *   R1 0.3 四槽注册：`plugins.item` 一份 + **keyed** `tool.call.toolview` 三份
 *      （key 分别是 tavily_extract / tavily_map / tavily_crawl）；`settings.plugins.tab`
 *      必须保持零注册（旧设置区由只读 inventory 接管，第三方配置页只属于 manager）
 *   R2 折叠头移除：`view: 'page'` 直接渲染表单体 —— page 树里不得再出现
 *      `.dstav-header` / `aria-expanded` 按钮 / chevron；`view: 'summary'` 不受影响
 *   R3 配置卡片字段：MCP 引导面板与 `useMcp` 已删；`FIELDS` 21 项全部渲染出
 *      label/控件；9 个新工具字段（toolsEnabled / extractDepth / extractFormat /
 *      6 个数字字段）的控件类型、词表与越界校验
 *   T1 工具对话卡片：preparing / start / result 三阶段、meta 计数、truncated、
 *      失败 code、`content`/`argsRaw` 的展开体、宿主 disclosure 与本地回退、
 *      en 语言，以及 `summarize` / `detailsText` 的分支（bundle 只导出
 *      `apply`/`inject`，用注册组件做探针，见 §14h）
 *   F1 prop 撞名（owner 的 `form` 顶掉控制器 → 崩溃 + entry 被除名）
 *   F2 日期草稿必须在视图里可见地标红
 *   F5 根元素不是 `li`
 *   F6 加载期 summary 不得谎报"只读"
 *   F8 label/aria-describedby 的程序化关联、实例内唯一 id、双卡片不撞 id
 *
 * 运行前提：先构建（`pnpm run build` / `./node_modules/.bin/tsdown`）——
 * 需要 `lib/client.js`（被测组件）与 `lib/card-model.js`（FIELDS / 文案表作为
 * 断言期望值）。
 */

import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

let failed = 0
const check = (ok, label) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`); if (!ok) failed++ }

/** 运行 `fn`，把"不该抛却抛了"记成一条失败断言而不是让整个脚本崩掉。 */
function noThrow(fn, label) {
  try {
    const value = fn()
    check(true, label)
    return value
  } catch (error) {
    check(false, `${label}（抛错：${error?.message ?? error}）`)
    return undefined
  }
}

// ---- 1) 极简 React ----

const isElement = node => typeof node === 'object' && node !== null && !Array.isArray(node)

/** 元素树的全部文本（按作者顺序用空格拼接）。 */
function textOf(node) {
  if (Array.isArray(node)) return node.map(textOf).join(' ')
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (!isElement(node)) return ''
  return (node.children ?? []).map(textOf).join(' ')
}

/** 深度优先找出所有满足条件的**宿主元素**。 */
function findAll(nodes, predicate) {
  const hits = []
  const walk = list => {
    for (const node of list) {
      if (!isElement(node)) continue
      if (predicate(node)) hits.push(node)
      walk(node.children ?? [])
    }
  }
  walk(Array.isArray(nodes) ? nodes : [nodes])
  return hits
}

const classList = node => String(node.props?.className ?? '').split(/\s+/).filter(Boolean)
const byClass = (nodes, name) => findAll(nodes, node => classList(node).includes(name))

/**
 * 造一个 React 替身。每个 `mount()` 拥有自己的 hook 表，所以同一进程里可以同时
 * 挂多份卡片（F8 的"双卡片 id 不冲突"就靠这个）；`useId` 的计数器是模块级的，
 * 与真实 React 一样在整篇文档内唯一。
 */
function createReact() {
  let hookRecord = null
  let hookSchedule = null
  let idSeq = 0

  function useSlot() {
    if (hookRecord === null) throw new Error('dsh-tavily-search-plugin test: hook called outside a component render')
    const index = hookRecord.cursor++
    if (hookRecord.slots[index] === undefined) hookRecord.slots[index] = { value: undefined }
    return { slot: hookRecord.slots[index], schedule: hookSchedule }
  }

  function useState(initial) {
    const { slot, schedule } = useSlot()
    if (slot.value === undefined) slot.value = typeof initial === 'function' ? initial() : initial
    const setState = next => {
      const value = typeof next === 'function' ? next(slot.value) : next
      if (Object.is(value, slot.value)) return
      slot.value = value
      schedule()
    }
    return [slot.value, setState]
  }

  function useCallback(fn, deps) {
    const { slot } = useSlot()
    const changed = slot.deps === undefined || deps === undefined
      || deps.length !== slot.deps.length
      || deps.some((dep, index) => !Object.is(dep, slot.deps[index]))
    if (changed) {
      slot.value = fn
      slot.deps = deps === undefined ? undefined : [...deps]
    }
    return slot.value
  }

  function useSyncExternalStore(subscribe, getSnapshot) {
    const { slot, schedule } = useSlot()
    if (slot.subscribe !== subscribe) {
      if (typeof slot.unsubscribe === 'function') slot.unsubscribe()
      slot.subscribe = subscribe
      const stop = subscribe(() => schedule())
      slot.unsubscribe = typeof stop === 'function' ? stop : undefined
    }
    return getSnapshot()
  }

  function useId() {
    const { slot } = useSlot()
    if (slot.value === undefined) slot.value = `:r${idSeq++}:`
    return slot.value
  }

  function createElement(type, props, ...children) {
    const next = { ...(props ?? {}) }
    const key = next.key ?? null
    delete next.key
    next.children = children
    return { type, props: next, key, children }
  }

  function mount(type, props) {
    const records = new Map()
    let rendering = false
    let dirty = false
    let tree = []

    function walk(node, parentPath, index, out) {
      if (node === null || node === undefined || typeof node === 'boolean') return
      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i++) walk(node[i], `${parentPath}.${index}`, i, out)
        return
      }
      if (typeof node === 'string' || typeof node === 'number') {
        out.push(String(node))
        return
      }
      const keySuffix = node.key === null || node.key === undefined ? '' : `#${String(node.key)}`
      const nodePath = `${parentPath}.${index}${keySuffix}`
      if (typeof node.type === 'function') {
        let record = records.get(nodePath)
        if (record === undefined) {
          record = { slots: [], cursor: 0 }
          records.set(nodePath, record)
        }
        const previousRecord = hookRecord
        const previousSchedule = hookSchedule
        hookRecord = record
        hookSchedule = schedule
        record.cursor = 0
        let rendered
        try {
          rendered = node.type({ ...node.props })
        } finally {
          hookRecord = previousRecord
          hookSchedule = previousSchedule
        }
        walk(rendered, nodePath, 0, out)
        return
      }
      const host = { type: node.type, props: node.props, children: [] }
      out.push(host)
      const children = Array.isArray(node.children) ? node.children : []
      for (let i = 0; i < children.length; i++) walk(children[i], nodePath, i, host.children)
    }

    function build() {
      const out = []
      rendering = true
      try {
        walk({ type, props: { ...props }, key: null, children: [] }, 'root', 0, out)
      } finally {
        rendering = false
      }
      return out
    }

    function flush() {
      tree = build()
      // 渲染期 setState（React 的 render-phase update）会在 build 期间置 dirty。
      let guard = 0
      while (dirty && guard++ < 100) {
        dirty = false
        tree = build()
      }
    }

    function schedule() {
      if (rendering) {
        dirty = true
        return
      }
      flush()
    }

    flush()
    return {
      get tree() { return tree },
      get text() { return textOf(tree) },
      rerender: flush,
    }
  }

  return { createElement, useState, useCallback, useSyncExternalStore, useId, mount }
}

// ---- 2) 加载构建产物：假 window / document + factory 握手 ----

const CLIENT_BUNDLE = new URL('../lib/client.js', import.meta.url)
if (!existsSync(fileURLToPath(CLIENT_BUNDLE))) {
  console.error('缺少 lib/client.js —— 请先构建（./node_modules/.bin/tsdown）')
  process.exit(1)
}

const loadCalls = []
globalThis.window = {
  __ModuleLoader__: {
    load(entry) { loadCalls.push(entry) },
  },
}
// 样式注入会碰这几个 API；测试不关心 CSS，只要不炸。
globalThis.document = {
  querySelector: () => null,
  createElement: () => ({ dataset: {} }),
  head: { appendChild() {} },
}

await import(CLIENT_BUNDLE.href)

const react = createReact()
check(loadCalls.length === 1 && loadCalls[0].id === 'dsh-tavily-search-plugin', '构建产物通过 window.__ModuleLoader__.load 注册自己')
const clientModule = loadCalls[0].factory(name => {
  if (name === 'react') return react
  throw new Error(`测试替身没有提供模块 "${name}"`)
})
check(typeof clientModule.apply === 'function' && Array.isArray(clientModule.inject), 'factory 导出 apply 与 inject 服务清单')

// ---- 2b) 加载模型产物：FIELDS / 文案表作为断言的期望值 ----

// 配置卡片由 client bundle 里内联的一份 FIELDS 驱动；`lib/card-model.js` 是同一
// 声明的独立构建。拿它当期望值，两侧漂移时（字段少一个、文案键写错）当场发现。
const CARD_MODEL_BUNDLE = new URL('../lib/card-model.js', import.meta.url)
if (!existsSync(fileURLToPath(CARD_MODEL_BUNDLE))) {
  console.error('缺少 lib/card-model.js —— 请先构建（./node_modules/.bin/tsdown）')
  process.exit(1)
}
const { FIELDS, en: EN_COPY, zh: ZH_COPY } = await import(CARD_MODEL_BUNDLE.href)

check(Array.isArray(FIELDS) && FIELDS.length === 21, `模型声明 21 个配置字段（实际 ${FIELDS?.length}）`)
const kindsOf = kind => FIELDS.filter(spec => spec.kind === kind)
check(
  kindsOf('boolean').length === 1 && kindsOf('select').length === 5 && kindsOf('number').length === 10,
  `字段构成：1 个布尔 + 5 个下拉 + 10 个数字（实际 ${kindsOf('boolean').length}/${kindsOf('select').length}/${kindsOf('number').length}；本轮新增 9 个工具字段）`,
)
check(
  Object.keys(EN_COPY).length === Object.keys(ZH_COPY).length && Object.keys(ZH_COPY).length > 0,
  '模型导出键数一致的 zh/en 文案表',
)

// ---- 3) stub cordis 服务 ----

const DEFAULTS = Object.freeze({
  apiKeyEnv: 'TAVILY_API_KEY',
  baseURL: 'https://api.tavily.com',
  maxResults: 7,
  searchDepth: 'advanced',
  topic: 'general',
  chunksPerSource: 1,
  snippetMaxChars: 600,
  toolsEnabled: true,
  extractDepth: 'basic',
  extractFormat: 'markdown',
  timeoutSeconds: 120,
  contentMaxChars: 20_000,
  crawlLimit: 20,
  crawlMaxDepth: 2,
  crawlMaxBreadth: 20,
  mapLimit: 50,
})

/**
 * 造一个假的浏览器 cordis 上下文。
 * @param locale 初始语言。
 * @param snapshot 初始配置快照（F6 用它伪造 loading / 只读）。
 * @param services 传 false 模拟设置服务缺失的 profile。
 * @param credential 凭证域的应答剧本：`{ configured, writable, source? }` 成功应答、
 *   `'reject'` 传输层拒绝、`'ok-false'` 领域拒绝、`'pending'` 永不回答。
 *   可在两次读取之间改写 `harness.state.credential`，再用 `harness.invalidate()` 触发重读。
 */
function createHarness({
  locale = 'zh',
  snapshot: snapshotOverrides = {},
  services = true,
  credential = { configured: true, writable: true },
} = {}) {
  const state = {
    registrations: [],
    warnings: [],
    dictionaries: new Map(),
    listeners: new Set(),
    setCalls: [],
    locale,
    credentialWrites: [],
    credential,
    describeCalls: 0,
    credentialEvents: [],
  }
  const snapshot = {
    status: 'ready',
    value: { ...DEFAULTS },
    user: {},
    writable: true,
    ...snapshotOverrides,
  }
  const publish = () => { for (const listener of [...state.listeners]) listener() }
  const interpolate = (text, params) => params === undefined
    ? text
    : text.replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match))

  // 宿主 ConfigFormLike 的最小子集：写入落到 user 层，正好是卡片保存后复读的那层。
  const configForm = {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      state.listeners.add(listener)
      return () => { state.listeners.delete(listener) }
    },
    async set(field, value) {
      state.setCalls.push([field, value])
      snapshot.user = { ...snapshot.user, [field]: value }
      snapshot.value = { ...snapshot.value, [field]: value }
      publish()
    },
    async unset(field) {
      state.setCalls.push([field, undefined])
      const next = { ...snapshot.user }
      delete next[field]
      snapshot.user = next
      publish()
    },
  }
  const remote = {
    $on(event, listener) {
      if (event === 'credentials/reference-updated') state.credentialEvents.push(listener)
      return () => {
        state.credentialEvents = state.credentialEvents.filter(entry => entry !== listener)
      }
    },
    credentials: {
      async describe(refs) {
        state.describeCalls++
        const spec = state.credential
        if (spec === 'pending') return new Promise(() => {})
        if (spec === 'reject') throw new Error('credentials unavailable')
        if (spec === 'ok-false') return { ok: false, value: {} }
        return {
          ok: true,
          value: {
            [refs[0]]: {
              configured: spec.configured,
              writable: spec.writable,
              // 省掉 source 才是"应答里没有这个字段"，传 undefined 也一样。
              ...spec.source === undefined ? {} : { source: spec.source },
            },
          },
        }
      },
      async set(ref, value) { state.credentialWrites.push([ref, value]) },
    },
  }
  const configForms = {
    get() { return configForm },
    whileServed(namespaces, register) { register(); return () => {} },
  }

  const ctx = {
    effect(fn) { const result = fn(); return typeof result === 'function' ? result : () => {} },
    logger: { warn: message => state.warnings.push(String(message)), info() {} },
    get(name) {
      if (!services) return undefined
      if (name === 'configForms') return configForms
      if (name === 'remote') return remote
      return undefined
    },
    slots: {
      inject(name, register) {
        // 宿主在插槽声明后调用回调；这里立刻调用，等价于"两个宿主都在场"。
        const dispose = register()
        return typeof dispose === 'function' ? dispose : () => {}
      },
      register(options, component) {
        state.registrations.push({ options, component })
        return () => {}
      },
    },
    locale: {
      register(namespace, dicts) {
        state.dictionaries.set(namespace, dicts)
        return () => { state.dictionaries.delete(namespace) }
      },
      bind(namespace) {
        return (key, params) => {
          const table = state.dictionaries.get(namespace)?.[state.locale] ?? {}
          return interpolate(table[key] ?? key, params)
        }
      },
    },
  }

  return {
    ctx,
    state,
    snapshot,
    publish,
    registration: name => state.registrations.find(entry => entry.options.name === name),
    registrations: name => state.registrations.filter(entry => entry.options.name === name),
    /** 触发 `credentials/reference-updated`，让卡片重读凭证状态（宿主事件路径）。 */
    invalidate: (ref = 'TAVILY_API_KEY') => { for (const listener of [...state.credentialEvents]) listener(ref) },
  }
}

/** 宿主合并顺序：`...kit, ...injected, ...slotInjected.props, ...ownerProps`（owner 胜出）。 */
const mergeProps = (registration, ownerProps = {}) => ({ ...registration.options.inject(), ...ownerProps })

/** 按 label 文案找到它指向的控件 —— 顺便验证 `htmlFor`/`id` 是通的。 */
function controlForLabel(tree, labelText) {
  const label = findAll(tree, node => node.type === 'label' && textOf(node).trim() === labelText)[0]
  if (label === undefined) return undefined
  return findAll(tree, node => node.props?.id === label.props?.htmlFor)[0]
}

/**
 * 拆开 `aria-describedby`（它可以是空格分隔的 id 列表）并把每个 id 数一遍。
 * @returns `[{ id, nodes }]`，`nodes` 为该 id 在文档里的节点数。
 */
function describedByIds(tree, control) {
  const described = control?.props?.['aria-describedby']
  if (typeof described !== 'string' || described.length === 0) return []
  return described.split(/\s+/).filter(Boolean).map(id => ({
    id,
    nodes: findAll(tree, node => node.props?.id === id),
  }))
}

/** API-key 那一行（`KeyField`），断言只在这行内部找控件/提示/只读解释。 */
function keyFieldOf(tree) {
  const label = findAll(tree, node => node.type === 'label' && textOf(node).trim() === 'API key')[0]
  const input = label === undefined ? undefined : findAll(tree, node => node.props?.id === label.props?.htmlFor)[0]
  const field = input === undefined ? undefined : findAll(tree, node => (
    classList(node).includes('dstav-field')
    && (node.children ?? []).some(child => isElement(child) && child.props?.id === input.props.id)
  ))[0]
  const children = field?.children ?? []
  const pick = name => children.find(child => isElement(child) && classList(child).includes(name))
  return { label, input, field, hint: pick('dstav-hint'), note: pick('dstav-read-only') }
}

const click = node => node.props?.onClick?.({})
const changeText = (node, value) => node.props?.onChange?.({ target: { value } })
const toggle = (node, checked) => node.props?.onChange?.({ target: { checked } })
const flushMicrotasks = () => new Promise(resolve => setImmediate(resolve))

// 0.2.2 起没有折叠头：`view: 'page'` 挂载即渲染表单体，不存在"展开"步骤 ——
// 旧的 expand() helper（点击 .dstav-header）随之删除；MCP 引导面板（useMcp →
// 复制配置）已从源码移除，对应的 openGuide/setClipboard helper 也一并删除。

// ---- 4) 注册契约（R1 四槽） + F1 ----

const harness = createHarness({ locale: 'zh' })
noThrow(() => clientModule.apply(harness.ctx), 'apply(ctx) 注册成功')
// 让 CardForm 构造时的首次凭证 describe 落地，后面才读得到"已配置"。
await flushMicrotasks()
const tab = harness.registration('settings.plugins.tab')
const item = harness.registration('plugins.item')
const toolCards = harness.registrations('tool.call.toolview')
check(item !== undefined, 'plugins.item 注册了一份条目')
check(tab === undefined, 'R1: settings.plugins.tab 零注册（0.2.2 旧设置区由只读 inventory 接管，配置页只属于 Plugin Manager）')
check(
  harness.state.registrations.length === 4,
  `R1: apply 共产生 4 份插槽注册 = 1 份 plugins.item + 3 份 tool.call.toolview（实际 ${harness.state.registrations.length}）`,
)
check(toolCards.length === 3, `R1: tool.call.toolview 注册三份（实际 ${toolCards.length}）`)
const wireKeys = toolCards.map(entry => entry.options.key)
check(
  ['tavily_extract', 'tavily_map', 'tavily_crawl'].every(key => wireKeys.includes(key)),
  `R1: 三张工具卡的 key 就是三个 wire 工具名（实际 ${wireKeys.join(', ') || '无'}）`,
)
check(
  toolCards.length === 3 && toolCards.every(entry => entry.component === toolCards[0].component),
  'R1: 三张工具卡共用同一个组件（按 wire 名分键，不复制实现）',
)
check(
  toolCards.length === 3 && toolCards.every(entry => entry.options.locale === 'web-search-tavily'),
  'R1: 工具卡注册同样声明 locale 命名空间（文案随语言切换）',
)
const KIND_BY_WIRE = { tavily_extract: 'extract', tavily_map: 'map', tavily_crawl: 'crawl' }
const toolInjectOk = toolCards.every(entry => {
  const injected = entry.options.inject()
  return injected.kind === KIND_BY_WIRE[entry.options.key] && typeof injected.t === 'function'
})
check(toolInjectOk, 'R1: 每张工具卡的 inject face 注入正确的 kind 与绑定的 t')
check(item?.options.id === 'web-search-tavily', '条目 id 仍是设置命名空间 web-search-tavily')
check(item?.options.locale === 'web-search-tavily', '条目注册声明 locale 命名空间')
const zhLabel = typeof item?.options.label === 'function' ? item.options.label() : undefined
check(zhLabel === 'Tavily', 'label thunk 经 locale 服务解析为「Tavily」（title 改为语言中立）')

const itemInjected = item.options.inject()
check(!('form' in itemInjected), 'F1: inject face 不占用 owner 保留名 form')
check('card' in itemInjected, 'F1: 控制器挂在 card 上')
check(!('view' in itemInjected), 'R1: 不注入 view —— 列表行与详情页的视图都由 manager（owner）传入')
check(typeof itemInjected.t === 'function', 'F1: inject face 同时注入绑定的 t')

// owner props 就是宿主的 PluginConfigViewProps：view + form:{state,mutate}。
const ownerForm = { state: { value: {} }, mutate() {} }
const itemProps = mergeProps(item, { view: 'page', form: ownerForm })
const pageView = noThrow(() => react.mount(item.component, itemProps), 'F1: 传入 owner 的 form prop 渲染 view=page 不抛错')
check(itemProps.card !== undefined && itemProps.form === ownerForm, 'F1: 注入的控制器仍在 card 上，owner 的 form 原样不动')
check(pageView !== undefined && pageView.tree[0]?.type === 'div', 'F1: 渲染出真实的卡片根元素')
check(pageView !== undefined && classList(pageView.tree[0]).includes('dstav-body'), 'R2: page 视图直接渲染表单体（根元素就是 .dstav-body，无折叠头包裹）')
check(pageView?.text.includes('每次搜索最多结果数') === true, 'F1: 控制器仍生效（字段标签照常渲染）')
check(controlForLabel(pageView?.tree ?? [], '每次搜索最多结果数')?.props?.value === '7', 'F1: 控件初值来自控制器读到的快照（maxResults=7）')
// 控制器 publish 后视图必须跟着更新：证明 useSyncExternalStore 订阅的是我们自己的 form。
itemProps.card.edit('maxResults', '9')
check(controlForLabel(pageView?.tree ?? [], '每次搜索最多结果数')?.props?.value === '9', 'F1: 控制器 publish 后视图同步重渲染（订阅没被 owner prop 切断）')

// ---- 4b) R2：折叠头移除的回归守卫 ----

// page 树里不得再出现任何折叠头痕迹：没有 .dstav-header、没有带 aria-expanded
// 的按钮、没有 chevron；标题/描述/summary 由 manager 详情页与它自己渲染的
// summary 行负责，卡片只剩表单体。
check(findAll(pageView?.tree ?? [], node => classList(node).includes('dstav-header')).length === 0, 'R2: page 树里没有 .dstav-header')
check(findAll(pageView?.tree ?? [], node => node.props?.['aria-expanded'] !== undefined).length === 0, 'R2: page 树里没有带 aria-expanded 的元素（无展开语义）')
check(findAll(pageView?.tree ?? [], node => classList(node).some(name => name.startsWith('dstav-chevron'))).length === 0, 'R2: page 树里没有 chevron 图标')
check(findAll(pageView?.tree ?? [], node => classList(node).includes('dstav-card-open')).length === 0, 'R2: page 树里没有 .dstav-card-open 展开态类')

// ---- 5) summary 视图 ----

const summaryProps = mergeProps(item, { view: 'summary' })
const summaryView = noThrow(() => react.mount(item.component, summaryProps), 'view=summary 渲染成功不抛错')
check(summaryView?.tree[0]?.type === 'span' && classList(summaryView.tree[0]).includes('dstav-summary'), 'summary 是 dstav-summary 一行')
check(summaryView?.text.includes('让网页搜索走 Tavily API') === true, 'summary 文案来自新的 description（zh）')
check(summaryView?.text.includes('原生 extract / map / crawl 工具') === true, 'summary 描述提到三个新工具（extract / map / crawl）')
check(summaryView?.text.includes('密钥已配置') === true, 'summary 带上凭证状态')
check(findAll(summaryView?.tree ?? [], node => classList(node).includes('dstav-header')).length === 0, 'R2: summary 视图同样没有 .dstav-header（一行 span 不受折叠头移除影响）')
check(findAll(summaryView?.tree ?? [], node => node.type === 'button').length === 0, 'R2: summary 行里没有任何按钮（旧头部的展开按钮/未保存徽标不再由卡片渲染）')

// ---- 6) t() 全链路 ----

const dictionaries = harness.state.dictionaries.get('web-search-tavily')
check(dictionaries !== undefined && typeof dictionaries.en?.title === 'string' && typeof dictionaries.zh?.title === 'string', '字典以 namespace 注册，en/zh 两半在同一次注册里')
check(dictionaries?.zh?.title === 'Tavily' && dictionaries?.en?.title === 'Tavily', 'title 文案是语言中立的「Tavily」')
// 0.2.2 起卡片自身不渲染标题（标题/描述由 manager 详情页负责），页面里的中文
// 文案改为验证 locale 驱动的表单体文本；标题的 locale 解析见上面 label thunk 断言。
check(pageView?.text.includes('保存') === true, '中文文案经 locale.bind 出现在渲染结果里（footer 的保存按钮）')
check(pageView?.text.includes('TAVILY_API_KEY') === true, 't(key, params) 的插值一路到视图（key.hint 的 {ref}）')

// 新字段文案：9 组字段文案（label/hint/invalid）都必须在 zh/en 两本字典里。
const fieldCopyKeys = FIELDS.flatMap(spec => [spec.labelKey, spec.hintKey, ...spec.invalidKey === undefined ? [] : [spec.invalidKey]])
check(
  fieldCopyKeys.every(key => typeof dictionaries?.zh?.[key] === 'string' && typeof dictionaries?.en?.[key] === 'string'),
  `FIELDS 的 ${fieldCopyKeys.length} 个 label/hint/invalid 文案键在 zh/en 字典里都存在`,
)
// 工具卡文案：3 个标题 + 6 个阶段/操作 + 4 个计数模板。
const TOOL_COPY_KEYS = [
  'tool.extract.title', 'tool.map.title', 'tool.crawl.title',
  'tool.preparing', 'tool.running', 'tool.failed', 'tool.truncated', 'tool.showDetails', 'tool.hideDetails',
  'tool.summary.urls', 'tool.summary.pages', 'tool.summary.results', 'tool.summary.failed',
]
check(
  TOOL_COPY_KEYS.every(key => typeof dictionaries?.zh?.[key] === 'string' && typeof dictionaries?.en?.[key] === 'string'),
  `工具卡 ${TOOL_COPY_KEYS.length} 个文案 key 在 zh/en 字典里都齐备`,
)
check(
  dictionaries?.zh?.['tool.summary.results'] === '{ok} 成功 · {failed} 失败'
  && dictionaries?.en?.['tool.summary.results'] === '{ok} extracted · {failed} failed',
  '工具卡计数模板保留 {ok}/{failed} 占位符（插值由 bindTranslate 负责）',
)

const englishHarness = createHarness({ locale: 'en' })
clientModule.apply(englishHarness.ctx)
const englishItem = englishHarness.registration('plugins.item')
const englishView = react.mount(englishItem.component, mergeProps(englishItem, { view: 'page' }))
check(typeof englishItem.options.label === 'function' && englishItem.options.label() === 'Tavily', 'en 语言下 label thunk 仍解析为「Tavily」')
const englishSummary = react.mount(englishItem.component, mergeProps(englishItem, { view: 'summary' }))
check(englishSummary.text.includes('Web search through the Tavily API') === true, 'en 语言下 summary 描述是英文（locale 切换生效）')
check(englishView.text.includes('Endpoint') === true, 'en 语言下字段标签是英文')
check(englishView.text.includes('Save') === true, 'en 语言下 footer 是英文（表单体整体跟随语言）')

// ---- 7) R3：配置卡片字段清单（MCP 引导面板已移除） ----

const fieldsHarness = createHarness({ locale: 'zh' })
clientModule.apply(fieldsHarness.ctx)
await flushMicrotasks()
const fieldsRegistration = fieldsHarness.registration('plugins.item')
const fieldsView = noThrow(
  () => react.mount(fieldsRegistration.component, mergeProps(fieldsRegistration, { view: 'page' })),
  '配置卡片（含 9 个新字段）渲染不抛错',
)

// 源码已删 MCP 引导面板与 useMcp：视图里不得再出现任何 .dstav-mcp* 节点或引导文案。
check(
  findAll(fieldsView?.tree ?? [], node => classList(node).some(name => name.startsWith('dstav-mcp'))).length === 0
  && fieldsView?.text.includes('复制配置') === false,
  'R3: 配置页不再渲染 MCP 引导面板（useMcp 字段与 mcp.* 文案已移除）',
)

// FIELDS 21 项全部渲染出 label + 控件，且 label.htmlFor 指向控件 id（现有 helper 配对）。
const unpaired = FIELDS.filter(spec => controlForLabel(fieldsView?.tree ?? [], ZH_COPY[spec.labelKey]) === undefined)
check(
  unpaired.length === 0,
  `R3: FIELDS 全部 ${FIELDS.length} 项都渲染出配对的 label 与控件${unpaired.length === 0 ? '' : `（缺失：${unpaired.map(spec => spec.field).join(', ')}）`}`,
)
const renderedLabels = findAll(fieldsView?.tree ?? [], node => node.type === 'label')
check(
  renderedLabels.length === FIELDS.length + 1,
  `R3: 卡片渲染 ${renderedLabels.length} 个 label = 21 个字段 + API key 行`,
)
check(
  byClass(fieldsView?.tree ?? [], 'dstav-field').length === FIELDS.length + 1,
  `R3: 卡片渲染 ${byClass(fieldsView?.tree ?? [], 'dstav-field').length} 个 .dstav-field = 21 个字段 + API key 行`,
)
check(
  byClass(fieldsView?.tree ?? [], 'dstav-header').length === 0
  && findAll(fieldsView?.tree ?? [], node => node.props?.['aria-expanded'] !== undefined).length === 0,
  'R3: 配置卡片仍无 .dstav-header、无展开步骤（挂载即表单体）',
)

// 布尔字段：toolsEnabled 是原生 checkbox，初值来自默认 true；切换走 staging（不写宿主）。
const toolsEnabledLabel = ZH_COPY['field.toolsEnabled.label']
const toolsEnabledInput = controlForLabel(fieldsView?.tree ?? [], toolsEnabledLabel)
check(
  toolsEnabledInput?.props?.type === 'checkbox' && toolsEnabledInput?.props?.checked === true,
  'R3: toolsEnabled 渲染为 checkbox 且初值取自默认 true',
)
toggle(toolsEnabledInput, false)
check(
  controlForLabel(fieldsView?.tree ?? [], toolsEnabledLabel)?.props?.checked === false,
  'R3: 取消 toolsEnabled 后 checkbox 跟随草稿（布尔编辑只进 staged，不直接写宿主）',
)
toggle(controlForLabel(fieldsView?.tree ?? [], toolsEnabledLabel), true)

/** 一个 `<select>` 的选项值列表（空串选项 = "继承下层"）。 */
const optionValues = control => (control?.children ?? [])
  .filter(child => isElement(child) && child.type === 'option')
  .map(child => child.props.value)

// 下拉字段：extractDepth / extractFormat 的选项必须等于共享词表（空值选项除外）。
const extractDepthSpec = FIELDS.find(spec => spec.field === 'extractDepth')
const extractFormatSpec = FIELDS.find(spec => spec.field === 'extractFormat')
const extractDepthSelect = controlForLabel(fieldsView?.tree ?? [], ZH_COPY['field.extractDepth.label'])
check(extractDepthSelect?.type === 'select', 'R3: extractDepth 渲染为 <select>')
check(
  JSON.stringify(optionValues(extractDepthSelect)) === JSON.stringify(['', 'basic', 'advanced']),
  `R3: extractDepth 选项 = 空值 + 词表 [basic, advanced]（实际 ${JSON.stringify(optionValues(extractDepthSelect))}）`,
)
check(extractDepthSelect?.props?.value === 'basic', 'R3: extractDepth 初值取自默认 basic')
const extractFormatSelect = controlForLabel(fieldsView?.tree ?? [], ZH_COPY['field.extractFormat.label'])
check(extractFormatSelect?.type === 'select', 'R3: extractFormat 渲染为 <select>')
check(
  JSON.stringify(optionValues(extractFormatSelect)) === JSON.stringify(['', 'markdown', 'text']),
  `R3: extractFormat 选项 = 空值 + 词表 [markdown, text]（实际 ${JSON.stringify(optionValues(extractFormatSelect))}）`,
)
check(extractFormatSelect?.props?.value === 'markdown', 'R3: extractFormat 初值取自默认 markdown')
check(
  JSON.stringify(optionValues(extractDepthSelect).slice(1)) === JSON.stringify(extractDepthSpec?.options)
  && JSON.stringify(optionValues(extractFormatSelect).slice(1)) === JSON.stringify(extractFormatSpec?.options),
  'R3: 两个下拉的非空选项与模型声明的词表逐项一致（不与请求体词表漂移）',
)

// 数字字段：输入 9999 —— 只应在"越过上界"的字段上出现 invalid 文案与 aria-invalid。
const timeoutLabel = ZH_COPY['field.timeoutSeconds.label']
const timeoutInput = controlForLabel(fieldsView?.tree ?? [], timeoutLabel)
check(timeoutInput?.props?.inputMode === 'numeric' || timeoutInput?.props?.type === 'text', 'R3: 新数字字段 timeoutSeconds 渲染为文本输入（inputMode=numeric）')
changeText(timeoutInput, '9999')
check(
  controlForLabel(fieldsView?.tree ?? [], timeoutLabel)?.props?.['aria-invalid'] === true
  && fieldsView?.text.includes('必须是 5–300 的整数') === true,
  'R3: timeoutSeconds=9999 越界 → aria-invalid + 专用 invalid 文案（不是通用页脚提示）',
)
changeText(controlForLabel(fieldsView?.tree ?? [], timeoutLabel), '300')
check(
  controlForLabel(fieldsView?.tree ?? [], timeoutLabel)?.props?.['aria-invalid'] === undefined,
  'R3: 改回合法值（上界 300）后 invalid 状态撤下',
)

const numericFields = kindsOf('number')
const numericMismatches = []
for (const spec of numericFields) {
  const label = ZH_COPY[spec.labelKey]
  const input = controlForLabel(fieldsView?.tree ?? [], label)
  if (input === undefined) {
    numericMismatches.push(`${spec.field}: 没有可配对的控件`)
    continue
  }
  changeText(input, '9999')
  const next = controlForLabel(fieldsView?.tree ?? [], label)
  // 9999 越过了所有声明的上界；没有上界的字段（days / snippetMaxChars /
  // contentMaxChars）在 min 之上，仍然合法 —— 这正是"只有草稿非法才标红"。
  const expectInvalid = spec.max !== undefined
  const ariaInvalid = next?.props?.['aria-invalid'] === true
  const invalidCopy = fieldsView?.text.includes(ZH_COPY[spec.invalidKey]) === true
  if (ariaInvalid !== expectInvalid) numericMismatches.push(`${spec.field}: aria-invalid=${ariaInvalid}，期望 ${expectInvalid}`)
  if (invalidCopy !== expectInvalid) numericMismatches.push(`${spec.field}: invalid 文案=${invalidCopy}，期望 ${expectInvalid}`)
}
check(
  numericMismatches.length === 0,
  `R3: ${numericFields.length} 个数字字段的 aria-invalid / invalid 文案只在上界越界时出现${numericMismatches.length === 0 ? '' : `（${numericMismatches.join('；')}）`}`,
)

// ---- 8) F5：根元素不是 li ----

check(pageView?.tree[0]?.type !== 'li', 'F5: 可编辑卡片根元素不是 li')
const unmountedProps = { t: itemInjected.t, view: 'page' }
const unmountedView = noThrow(() => react.mount(item.component, unmountedProps), '缺少控制器时渲染不抛错（诊断分支）')
check(unmountedView?.tree[0]?.type === 'div' && unmountedView.tree[0].type !== 'li', 'F5: statusCard 根元素也不是 li')
check(unmountedView?.text.includes('设置服务不可用') === true, '缺少控制器时走 state.unmounted 诊断文案')
check(findAll(pageView?.tree ?? [], node => node.type === 'li').length === 0, 'F5: 整棵卡片树里没有 li')
check(findAll(unmountedView?.tree ?? [], node => node.type === 'li').length === 0, 'F5: 诊断卡片树里也没有 li')

// ---- 9) F2：日期草稿在视图里可见地标红 ----

// 独立的 harness：日期草稿不与前面几节的草稿互相污染。
const dateHarness = createHarness({ locale: 'zh' })
clientModule.apply(dateHarness.ctx)
const dateView = react.mount(dateHarness.registration('plugins.item').component, mergeProps(dateHarness.registration('plugins.item'), { view: 'page' }))
const startInput = controlForLabel(dateView.tree, '起始日期')
check(startInput !== undefined && startInput?.props?.type === 'text', '起始日期渲染出文本控件')
changeText(startInput, '2026-1-1')
check(dateView.text.includes('必须是 YYYY-MM-DD 形式的合法日期') === true, 'F2: 非法日期草稿显示专用文案（不是通用页脚提示）')
check(controlForLabel(dateView.tree, '起始日期')?.props?.['aria-invalid'] === true, 'F2: 非法日期控件带 aria-invalid')
changeText(controlForLabel(dateView.tree, '起始日期'), '2026-01-01')
check(dateView.text.includes('必须是 YYYY-MM-DD 形式的合法日期') === false, 'F2: 改回合法日期后恢复提示')
check(controlForLabel(dateView.tree, '起始日期')?.props?.['aria-invalid'] === undefined, 'F2: 合法日期不再标 aria-invalid')

// ---- 10) F8：label / aria-describedby 的程序化关联与唯一 id ----

const ariaTree = dateView.tree
const labels = findAll(ariaTree, node => node.type === 'label')
const controls = findAll(ariaTree, node => ['input', 'select'].includes(node.type))
check(labels.length === controls.length && labels.length > 0, `每个控件都有一个 label（${labels.length} 对）`)
check(
  labels.every(label => controls.some(control => control.props.id === label.props.htmlFor)),
  'F8: 每个 label 的 htmlFor 都指向本卡片的控件 id',
)
check(
  controls.every(control => {
    const ids = describedByIds(ariaTree, control)
    return ids.length > 0 && ids.every(entry => entry.nodes.length === 1)
  }),
  'F8: 每个控件都用 aria-describedby 指向唯一的提示/非法文案节点',
)
const checkbox = findAll(ariaTree, node => node.type === 'input' && node.props.type === 'checkbox')[0]
check(checkbox !== undefined && checkbox.props.role === undefined && checkbox.props['aria-checked'] === undefined && typeof checkbox.props['aria-describedby'] === 'string', 'F8: toolsEnabled 保持原生 checkbox 语义（不加多余 role/aria-checked，只补 describedby）')
const idsInOneCard = findAll(ariaTree, node => typeof node.props?.id === 'string').map(node => node.props.id)
check(new Set(idsInOneCard).size === idsInOneCard.length, `F8: 单张卡片内 id 唯一（${idsInOneCard.length} 个）`)
check(idsInOneCard.some(id => id.includes(':r')) === true, 'F8: id 由 useId 派生，不再是写死的 dstav-api-key / dstav-<field>')

// 同一文档挂两份卡片（例如 Plugin Manager 列表行与详情页、或两个插件条目）时 id 不能撞。
const secondHarness = createHarness({ locale: 'zh' })
clientModule.apply(secondHarness.ctx)
const secondView = react.mount(secondHarness.registration('plugins.item').component, mergeProps(secondHarness.registration('plugins.item'), { view: 'page' }))
const idsInSecondCard = findAll(secondView.tree, node => typeof node.props?.id === 'string').map(node => node.props.id)
check(idsInSecondCard.length > 0 && idsInSecondCard.every(id => !idsInOneCard.includes(id)), 'F8: 两份卡片同文档时 id 互不冲突')

// ---- 11) F6：加载期 summary 不谎报只读 ----

const loadingHarness = createHarness({ locale: 'zh', snapshot: { status: 'loading', writable: false } })
clientModule.apply(loadingHarness.ctx)
const loadingView = react.mount(loadingHarness.registration('plugins.item').component, mergeProps(loadingHarness.registration('plugins.item'), { view: 'summary' }))
check(loadingView.text.includes('只读') === false, 'F6: status=loading 的 summary 不显示"只读"')
loadingHarness.snapshot.status = 'ready'
loadingHarness.publish()
check(loadingView.text.includes('只读') === true, 'F6: status=ready 且不可写时 summary 才追加"只读"')

// ---- 12) F3：凭证三态 —— "没问到 / 问不到" 不得冒充 "未配置" ----

/** 注册并挂一张 page 卡片（0.2.2 挂载即表单体，无需展开）；`settle` 时先等首次凭证读取落地。 */
async function mountPage(harness, { settle = true } = {}) {
  clientModule.apply(harness.ctx)
  if (settle) await flushMicrotasks()
  const registration = harness.registration('plugins.item')
  return react.mount(registration.component, mergeProps(registration, { view: 'page' }))
}

/** 注册并挂一行 summary（凭证读取先落地）。 */
async function mountSummary(harness) {
  clientModule.apply(harness.ctx)
  await flushMicrotasks()
  const registration = harness.registration('plugins.item')
  return react.mount(registration.component, mergeProps(registration, { view: 'summary' }))
}

// 宿主一直没有回答（describe 永不 settle）：unknown，而不是"未配置"。
const pendingHarness = createHarness({ locale: 'zh', credential: 'pending' })
const pendingView = await mountPage(pendingHarness)
const pendingKey = keyFieldOf(pendingView.tree)
check(
  pendingView.text.includes('状态未知') && pendingView.text.includes('未配置') === false,
  'F3: 未应答时 key 徽标显示"状态未知"，不出现"未配置"',
)
check(pendingKey.input?.props.disabled === false, 'F3: 状态未知时 key 输入框仍可用（不阻断一次无法排除的尝试）')
// 色调取自宿主 Tag 原语：unknown 是 warning（琥珀），不是灰底 neutral。
check(
  byClass(pendingView.tree, 'dstav-badge-warning').length === 1
  && byClass(pendingView.tree, 'dstav-badge-success').length === 0,
  'F3: 未应答徽标走宿主 Tag 的 warning 色调（不再是灰底 neutral）',
)
const knownSetPage = await mountPage(createHarness({ locale: 'zh', credential: { configured: true, writable: true } }))
check(
  byClass(knownSetPage.tree, 'dstav-badge-success').length === 1
  && byClass(knownSetPage.tree, 'dstav-badge-warning').length === 0,
  'F3: 已配置徽标走 success 色调',
)
const knownUnsetPage = await mountPage(createHarness({ locale: 'zh', credential: { configured: false, writable: true } }))
check(
  byClass(knownUnsetPage.tree, 'dstav-badge-outline').length === 1,
  'F3: 明确未配置徽标走 outline 色调（有描边、无填充）',
)

const pendingSummary = await mountSummary(createHarness({ locale: 'zh', credential: 'pending' }))
check(
  pendingSummary.text.includes('密钥状态未知') && pendingSummary.text.includes('密钥未配置') === false,
  'F3: summary 未应答时显示"密钥状态未知"，不含"密钥未配置"',
)

const knownSetSummary = await mountSummary(createHarness({ locale: 'zh', credential: { configured: true, writable: true } }))
check(
  knownSetSummary.text.includes('密钥已配置') && knownSetSummary.text.includes('密钥状态未知') === false,
  'F3: 明确应答已配置 → summary 显示"密钥已配置"',
)
const knownUnsetSummary = await mountSummary(createHarness({ locale: 'zh', credential: { configured: false, writable: true } }))
check(
  knownUnsetSummary.text.includes('密钥未配置') && knownUnsetSummary.text.includes('密钥状态未知') === false,
  'F3: 明确应答未配置 → summary 显示"密钥未配置"（与 unknown 区分开）',
)

const pendingEnglish = await mountSummary(createHarness({ locale: 'en', credential: 'pending' }))
check(pendingEnglish.text.includes('key state unknown'), 'F3: en 语言下未应答的 summary 是英文（key state unknown）')
const pendingEnglishPage = await mountPage(createHarness({ locale: 'en', credential: 'pending' }))
check(
  pendingEnglishPage.text.includes('state unknown') && pendingEnglishPage.text.includes('not configured') === false,
  'F3: en 语言下未应答的徽标是英文（state unknown）',
)

// ---- 13) F7：只读引用说出是哪一层在遮蔽 ----

const readOnlyHarness = createHarness({ locale: 'zh', credential: { configured: true, writable: false, source: 'env' } })
const readOnlyView = await mountPage(readOnlyHarness)
const readOnlyKey = keyFieldOf(readOnlyView.tree)
check(readOnlyKey.input?.props.disabled === true, 'F7: 只读引用（env）禁用 key 输入框')
check(
  readOnlyKey.note !== undefined && textOf(readOnlyKey.note).includes('启动环境'),
  'F7: 只读时渲染出来源层解释（env → 启动环境）',
)
const readOnlyDescribed = describedByIds(readOnlyView.tree, readOnlyKey.input)
check(
  readOnlyDescribed.length === 2
  && readOnlyDescribed.every(entry => entry.nodes.length === 1)
  && readOnlyDescribed.some(entry => entry.id === readOnlyKey.hint?.props.id)
  && readOnlyDescribed.some(entry => entry.id === readOnlyKey.note?.props.id),
  'F7: 只读解释的 id 与 hint id 同时出现在 aria-describedby 里',
)

const weirdSource = await mountPage(createHarness({ locale: 'zh', credential: { configured: true, writable: false, source: 'weird-layer' } }))
const weirdNote = keyFieldOf(weirdSource.tree).note
check(
  weirdNote !== undefined && textOf(weirdNote).includes('外层来源(weird-layer)'),
  'F7: 未知 source → 按 id 回落到"外层来源(weird-layer)"',
)

const noSource = await mountPage(createHarness({ locale: 'zh', credential: { configured: true, writable: false } }))
const noSourceNote = keyFieldOf(noSource.tree).note
check(
  noSourceNote !== undefined
  && textOf(noSourceNote).includes('另一层')
  && textOf(noSourceNote).includes('{source}') === false,
  'F7: source 缺失但只读 → 用"另一层"兜底（不出现未替换的 {source}）',
)

const writableWithSource = await mountPage(createHarness({ locale: 'zh', credential: { configured: true, writable: true, source: 'env' } }))
const writableKey = keyFieldOf(writableWithSource.tree)
const writableDescribed = describedByIds(writableWithSource.tree, writableKey.input)
check(
  writableKey.note === undefined
  && writableDescribed.length === 1
  && writableDescribed[0].id === writableKey.hint?.props.id,
  'F7: 可写且带 source → 不渲染只读解释，aria-describedby 只有 hint 一个 id',
)

// 宿主事件把状态从"问不到"变成"已知只读"时，视图要跟着补上解释并禁用输入框。
const liveHarness = createHarness({ locale: 'zh', credential: 'reject' })
const liveView = await mountPage(liveHarness)
const liveBefore = keyFieldOf(liveView.tree)
check(
  liveBefore.note === undefined && liveBefore.input?.props.disabled === false,
  'F7: 读取失败（unknown）时不渲染只读解释，输入框仍可用',
)
liveHarness.state.credential = { configured: true, writable: false, source: 'env' }
liveHarness.invalidate()
await flushMicrotasks()
const liveAfter = keyFieldOf(liveView.tree)
check(
  liveAfter.note !== undefined
  && textOf(liveAfter.note).includes('启动环境')
  && liveAfter.input?.props.disabled === true,
  'F7: 凭证事件把 unknown 变为只读已知后，视图补上解释并禁用输入框',
)

const readOnlyEnglish = await mountPage(createHarness({ locale: 'en', credential: { configured: true, writable: false, source: 'env' } }))
const readOnlyEnglishNote = keyFieldOf(readOnlyEnglish.tree).note
check(
  readOnlyEnglishNote !== undefined && textOf(readOnlyEnglishNote).includes('the launch environment'),
  'F7: en 语言下只读解释是英文（走 locale 而非硬编码）',
)

// 已知只读 → 重读失败：旧事实不再被当作事实，必须撤下解释、解除禁用。
const staleReadOnly = createHarness({ locale: 'zh', credential: { configured: true, writable: false, source: 'env' } })
const staleView = await mountPage(staleReadOnly)
staleReadOnly.state.credential = 'reject'
staleReadOnly.invalidate()
await flushMicrotasks()
const staleKey = keyFieldOf(staleView.tree)
check(
  staleKey.note === undefined
  && staleKey.input?.props?.disabled === false
  && staleView.text.includes('状态未知'),
  'F7: 已知只读后读取失败 → 回到"状态未知"、撤下只读解释并解除禁用（旧事实不再锁死界面）',
)

// ---- 14) T1：工具对话卡片（keyed tool.call.toolview） ----

/** 卡片的 wire 工具名（与注册 key 一一对应）。 */
const WIRE_NAMES = { extract: 'tavily_extract', map: 'tavily_map', crawl: 'tavily_crawl' }
/** 三个 kind 的卡片标题（zh）。 */
const TOOL_TITLES_ZH = { extract: 'Tavily 提取', map: 'Tavily 站点地图', crawl: 'Tavily 爬取' }
/** 三个 kind 的卡片标题（en）。 */
const TOOL_TITLES_EN = { extract: 'Tavily extract', map: 'Tavily site map', crawl: 'Tavily crawl' }

/**
 * 造一个 `ToolArgsLike` 替身：`text`/`value` 只回答声明过的键，其余 undefined，
 * `has` 与声明保持一致（宿主在参数流式到达时就是这个形状）。
 */
function toolArgs({ text = {}, value = {} } = {}) {
  return {
    text: key => (typeof text[key] === 'string' ? text[key] : undefined),
    value: key => (Object.hasOwn(value, key) ? value[key] : undefined),
    has: key => Object.hasOwn(text, key) || Object.hasOwn(value, key),
  }
}

/** 造一个工具调用 block（`ToolViewBlockLike`）。 */
function toolBlock(kind, overrides = {}) {
  return { name: WIRE_NAMES[kind], args: toolArgs(), ...overrides }
}

/** 一段工具结果内容（text blocks）。 */
const textContent = (...texts) => texts.map(text => ({ type: 'text', text }))

/** 按宿主合并顺序挂载一张工具卡；owner props 覆盖 inject face（owner 胜出）。 */
function mountToolCard(kind, ownerProps, onHarness = harness) {
  const registration = onHarness.registrations('tool.call.toolview').find(entry => entry.options.key === WIRE_NAMES[kind])
  return react.mount(registration.component, mergeProps(registration, {
    toolName: WIRE_NAMES[kind],
    callId: `call-${kind}`,
    ...ownerProps,
  }))
}

const toolHead = tree => byClass(tree, 'dstav-tool-head')[0]
const toolTitle = tree => {
  const node = byClass(tree, 'dstav-tool-title')[0]
  return node === undefined ? undefined : textOf(node)
}
const toolSummary = tree => {
  const node = byClass(tree, 'dstav-tool-summary')[0]
  return node === undefined ? undefined : textOf(node)
}
const toolBodyText = tree => {
  const node = byClass(tree, 'dstav-tool-body')[0]
  return node === undefined ? undefined : textOf(node)
}

/**
 * Chat 层 disclosure 的正常形状：用本测试的 React 替身实现 useState，点击 head
 * 即触发整树同步重渲染。
 */
function useLocalDisclosure() {
  const [expanded, setExpanded] = react.useState(false)
  return { expanded, setExpanded, toggle: () => setExpanded(current => !current) }
}

/**
 * owner 持有的 disclosure：状态在组件外，组件必须读它而不是自己的 state；
 * 展开后要 owner 重渲染（`mount.rerender()`）才反映到树上。
 */
function createOwnerDisclosure(initial = false) {
  const store = { expanded: initial }
  let calls = 0
  const hook = () => {
    calls++
    return {
      expanded: store.expanded,
      setExpanded(open) { store.expanded = open },
      toggle() { store.expanded = !store.expanded },
    }
  }
  return { store, hook, calls: () => calls }
}

/** 固定形态的 disclosure 替身：探针只需要"已收起 / 已展开"。 */
const closedDisclosure = () => ({ expanded: false, setExpanded() {}, toggle() {} })
const openDisclosure = () => ({ expanded: true, setExpanded() {}, toggle() {} })

/**
 * `summarize` 是 bundle 内部纯函数（模块只导出 `apply`/`inject`，无法直接
 * import）：用注册组件做探针，summary 节点的文本就是它的返回值；组件不渲染
 * summary 节点时等价于空串。
 */
function summarizeVia(kind, phase, block) {
  const view = mountToolCard(kind, { phase, block, useDisclosure: closedDisclosure })
  return toolSummary(view.tree) ?? ''
}

/**
 * `detailsText` 的探针：强制展开，`.dstav-tool-body` 的文本就是它的返回值；
 * 没有 body 节点即 `undefined`（此时 head 也会 disabled、不渲染 chevron）。
 */
function detailsVia(phase, block) {
  const view = mountToolCard('extract', { phase, block, useDisclosure: openDisclosure })
  return toolBodyText(view.tree)
}

// ---- 14a) preparing：三种 kind 的标题 / "准备中…" / 无展开体 ----

const preparingViews = {}
for (const kind of ['extract', 'map', 'crawl']) {
  const view = mountToolCard(kind, { phase: 'preparing', block: toolBlock(kind) })
  preparingViews[kind] = view
  check(
    view.tree[0]?.props?.className === 'dstav-tool' && view.tree[0]?.props?.['data-tool'] === WIRE_NAMES[kind],
    `T1 ${kind}: preparing 根节点是 .dstav-tool 且 data-tool=${WIRE_NAMES[kind]}`,
  )
  check(toolTitle(view.tree) === TOOL_TITLES_ZH[kind], `T1 ${kind}: preparing 标题是「${TOOL_TITLES_ZH[kind]}」`)
  check(toolSummary(view.tree) === '准备中…', `T1 ${kind}: preparing summary 是「准备中…」`)
  check(toolBodyText(view.tree) === undefined, `T1 ${kind}: preparing 没有展开体（body 不渲染）`)
  check(toolHead(view.tree)?.props?.['aria-expanded'] === false, `T1 ${kind}: preparing 的 head aria-expanded=false`)
}
check(
  ['extract', 'map', 'crawl'].every(kind => toolHead(preparingViews[kind].tree)?.props?.disabled === true),
  'T1: preparing 阶段没有可展开内容，head 全部禁用（图标/标题仍在）',
)
check(
  findAll(preparingViews.extract.tree, node => classList(node).some(name => name.startsWith('dstav-tool-chevron'))).length === 0,
  'T1: 没有可展开内容时不渲染 chevron',
)

// ---- 14b) start：summary 回显输入，默认收起 ----

const extractStart = mountToolCard('extract', {
  phase: 'start',
  block: toolBlock('extract', { args: toolArgs({ value: { urls: ['https://a.example', 'https://b.example'] } }) }),
})
check(toolSummary(extractStart.tree) === '执行中… · 2 URLs', `T1 extract: start summary 含 URL 数量（实际「${toolSummary(extractStart.tree)}」）`)
check(toolHead(extractStart.tree)?.props?.['aria-expanded'] === false, 'T1 extract: start 阶段默认不展开（aria-expanded=false）')

const mapStart = mountToolCard('map', {
  phase: 'start',
  block: toolBlock('map', { args: toolArgs({ text: { url: 'https://docs.example.com/guide' } }) }),
})
check(toolSummary(mapStart.tree) === '执行中… · https://docs.example.com/guide', 'T1 map: start summary 回显输入 URL')

const crawlStart = mountToolCard('crawl', {
  phase: 'start',
  block: toolBlock('crawl', { args: toolArgs({ text: { url: 'https://docs.example.com/' } }) }),
})
check(toolSummary(crawlStart.tree) === '执行中… · https://docs.example.com/', 'T1 crawl: start summary 回显输入 URL')

const singleUrlStart = mountToolCard('extract', {
  phase: 'start',
  block: toolBlock('extract', { args: toolArgs({ value: { urls: ['https://only.example'] } }) }),
})
check(toolSummary(singleUrlStart.tree) === '执行中… · 1 URL', 'T1 extract: start 单个 URL 用单数「1 URL」')

// start 阶段 argsRaw 已到达时可以先展开看参数。
const argsRawText = '{"url":"https://docs.example.com"}'
const rawStart = mountToolCard('map', {
  phase: 'start',
  block: toolBlock('map', { args: toolArgs({ text: { url: 'https://docs.example.com' } }), argsRaw: argsRawText }),
})
check(toolBodyText(rawStart.tree) === undefined, 'T1: start 阶段未展开时没有 body')
click(toolHead(rawStart.tree))
check(
  toolHead(rawStart.tree)?.props?.['aria-expanded'] === true && toolBodyText(rawStart.tree) === argsRawText,
  'T1: 点击 head 展开，body 取自 argsRaw（运行中可先看参数）',
)

// ---- 14c) result：meta 计数 / truncated / 展开体来自 content ----

const extractResult = mountToolCard('extract', {
  phase: 'result',
  block: toolBlock('extract', { meta: { succeeded: 2, failed: 1, truncated: false }, content: textContent('Extracted body') }),
})
check(toolSummary(extractResult.tree) === '2 成功 · 1 失败', `T1 extract: result summary 报成功/失败数（实际「${toolSummary(extractResult.tree)}」）`)
check(toolBodyText(extractResult.tree) === undefined, 'T1 extract: result 默认收起（没有 body）')
click(toolHead(extractResult.tree))
check(
  toolHead(extractResult.tree)?.props?.['aria-expanded'] === true && toolBodyText(extractResult.tree) === 'Extracted body',
  'T1 extract: 点击 head 展开，body 取自 block.content 的 text block',
)
check(
  classList(byClass(extractResult.tree, 'dstav-tool-chevron')[0] ?? { props: {} }).includes('dstav-tool-chevron-open'),
  'T1 extract: 展开后 chevron 进入 open 态',
)
click(toolHead(extractResult.tree))
check(
  toolHead(extractResult.tree)?.props?.['aria-expanded'] === false && toolBodyText(extractResult.tree) === undefined,
  'T1 extract: 再点一次收起（aria-expanded=false，body 移除）',
)

const mapResult = mountToolCard('map', {
  phase: 'result',
  block: toolBlock('map', { meta: { count: 12 }, content: textContent('Site map body') }),
})
check(toolSummary(mapResult.tree) === '12 个链接', `T1 map: result summary 是站点链接数（实际「${toolSummary(mapResult.tree)}」）`)
click(toolHead(mapResult.tree))
check(toolBodyText(mapResult.tree) === 'Site map body', 'T1 map: 展开后 body 是 map 结果文本')

const crawlResult = mountToolCard('crawl', {
  phase: 'result',
  block: toolBlock('crawl', { meta: { pages: 3, truncated: true }, content: textContent('Crawled page body') }),
})
check(toolSummary(crawlResult.tree) === '3 个页面 · 已截断', `T1 crawl: result summary 含页数与「已截断」（实际「${toolSummary(crawlResult.tree)}」）`)
check(toolSummary(crawlResult.tree)?.includes('已截断') === true, 'T1 crawl: truncated 出现在 summary 横线上（不是只藏在结果里）')

// ---- 14d) 失败：summary 带 code，警告徽标带「失败」 ----

const failedView = mountToolCard('extract', {
  phase: 'result',
  block: toolBlock('extract', { isError: true, error: { name: 'Timeout', code: 'TAVILY_TIMEOUT' } }),
})
check(toolSummary(failedView.tree) === '失败 · TAVILY_TIMEOUT', `T1: isError + error.code → summary 是「失败 · code」（实际「${toolSummary(failedView.tree)}」）`)
const warningBadge = byClass(failedView.tree, 'dstav-badge-warning')[0]
check(warningBadge !== undefined && textOf(warningBadge) === '失败', 'T1: 失败调用显示 warning 色调徽标「失败」')
check(byClass(failedView.tree, 'dstav-badge-warning').length === 1, 'T1: 失败徽标只渲染一个（不重复贴）')

const failedNoCode = mountToolCard('map', {
  phase: 'result',
  block: toolBlock('map', { isError: true }),
})
check(toolSummary(failedNoCode.tree) === '失败', `T1: isError 但没有 error.code → 只报「失败」（实际「${toolSummary(failedNoCode.tree)}」）`)

// ---- 14e) 展开体规则：非 text block 忽略 / result 不读 argsRaw / 6000 截断 ----

const mixedContent = mountToolCard('extract', {
  phase: 'result',
  block: toolBlock('extract', { content: [{ type: 'image', text: '忽略我' }, { type: 'text', text: '保留我' }] }),
})
click(toolHead(mixedContent.tree))
check(
  toolBodyText(mixedContent.tree) === '保留我' && toolBodyText(mixedContent.tree)?.includes('忽略我') === false,
  'T1: detailsText 只取 text block（非 text block 被忽略）',
)

const resultArgsOnly = mountToolCard('extract', {
  phase: 'result',
  block: toolBlock('extract', { argsRaw: '{"urls":["https://a"]}' }),
})
check(
  toolBodyText(resultArgsOnly.tree) === undefined && toolHead(resultArgsOnly.tree)?.props?.disabled === true,
  'T1: result 没有 text 内容时不出 body（argsRaw 不再当结果展示），head 禁用',
)

const longText = 'x'.repeat(6001)
const truncatedResult = mountToolCard('extract', {
  phase: 'result',
  block: toolBlock('extract', { content: textContent(longText) }),
})
click(toolHead(truncatedResult.tree))
const truncatedBody = toolBodyText(truncatedResult.tree)
check(
  truncatedBody?.length === 6001 && truncatedBody?.endsWith('…') === true,
  `T1: 超长结果截断到 6000 字符 + 省略号（实际 ${truncatedBody?.length} 字符）`,
)

const collapsedNoDetails = mountToolCard('map', {
  phase: 'result',
  block: toolBlock('map', { meta: { count: 1 } }),
  useDisclosure: openDisclosure,
})
check(
  toolBodyText(collapsedNoDetails.tree) === undefined
  && toolHead(collapsedNoDetails.tree)?.props?.disabled === true
  && byClass(collapsedNoDetails.tree, 'dstav-tool-chevron').length === 0,
  'T1: 没有可展开内容时即使 disclosure 展开也不渲染 body/chevron，head 禁用',
)

// ---- 14f) disclosure：宿主 hook 优先，缺失时回退本地 state ----

const fallbackView = mountToolCard('extract', {
  phase: 'result',
  block: toolBlock('extract', { content: textContent('Fallback body') }),
})
// 刻意不传 useDisclosure：组件内部有本地 state 兜底。
check(toolHead(fallbackView.tree)?.props?.['aria-expanded'] === false, 'T1: 未传 useDisclosure 时回退本地 state（初始收起）')
click(toolHead(fallbackView.tree))
check(
  toolHead(fallbackView.tree)?.props?.['aria-expanded'] === true && toolBodyText(fallbackView.tree) === 'Fallback body',
  'T1: 宿主没给 useDisclosure 时回退本地 state 也能展开',
)

const ownerDisclosure = createOwnerDisclosure(false)
const ownerView = mountToolCard('crawl', {
  phase: 'result',
  block: toolBlock('crawl', { meta: { pages: 1, truncated: false }, content: textContent('Owner body') }),
  useDisclosure: ownerDisclosure.hook,
})
check(ownerDisclosure.calls() > 0, 'T1: 组件调用宿主传入的 useDisclosure（不是只用自己的本地 state）')
click(toolHead(ownerView.tree))
check(ownerDisclosure.store.expanded === true, 'T1: 点击 head 走的是宿主 disclosure 的 toggle')
check(
  toolHead(ownerView.tree)?.props?.['aria-expanded'] === false,
  'T1: 展开状态以宿主 hook 为准（owner 未重渲染前树保持收起）',
)
ownerView.rerender()
check(
  toolHead(ownerView.tree)?.props?.['aria-expanded'] === true && toolBodyText(ownerView.tree) === 'Owner body',
  'T1: owner 重渲染后 aria-expanded 与 body 跟随宿主 disclosure',
)

// ---- 14g) en：标题 / summary 走 en 字典 ----

const enPreparing = mountToolCard('extract', { phase: 'preparing', block: toolBlock('extract') }, englishHarness)
check(
  toolTitle(enPreparing.tree) === TOOL_TITLES_EN.extract && toolSummary(enPreparing.tree) === 'Preparing…',
  `T1 en: preparing 的标题与 summary 是英文（实际「${toolTitle(enPreparing.tree)}」/「${toolSummary(enPreparing.tree)}」）`,
)
const enMapStart = mountToolCard('map', {
  phase: 'start',
  block: toolBlock('map', { args: toolArgs({ text: { url: 'https://en.example' } }) }),
}, englishHarness)
check(
  toolTitle(enMapStart.tree) === TOOL_TITLES_EN.map && toolSummary(enMapStart.tree) === 'Running… · https://en.example',
  `T1 en: map start 的标题与 summary 是英文（实际「${toolTitle(enMapStart.tree)}」/「${toolSummary(enMapStart.tree)}」）`,
)
const enExtractResult = mountToolCard('extract', {
  phase: 'result',
  block: toolBlock('extract', { meta: { succeeded: 2, failed: 1 } }),
}, englishHarness)
check(
  toolSummary(enExtractResult.tree) === '2 extracted · 1 failed',
  `T1 en: extract result summary 是英文（实际「${toolSummary(enExtractResult.tree)}」）`,
)
const enCrawlResult = mountToolCard('crawl', {
  phase: 'result',
  block: toolBlock('crawl', { meta: { pages: 3, truncated: true } }),
}, englishHarness)
check(
  toolTitle(enCrawlResult.tree) === TOOL_TITLES_EN.crawl && toolSummary(enCrawlResult.tree) === '3 pages · truncated',
  `T1 en: crawl result 是英文并带 truncated（实际「${toolTitle(enCrawlResult.tree)}」/「${toolSummary(enCrawlResult.tree)}」）`,
)
check(
  !/[\u4e00-\u9fff]/.test([
    toolTitle(enPreparing.tree), toolSummary(enPreparing.tree),
    toolTitle(enMapStart.tree), toolSummary(enMapStart.tree),
    toolTitle(enExtractResult.tree), toolSummary(enExtractResult.tree),
    toolTitle(enCrawlResult.tree), toolSummary(enCrawlResult.tree),
  ].join(' ')),
  'T1 en: 英文卡片里没有中文文案泄漏（t 走 en 字典）',
)

// ---- 14h) summarize / detailsText 分支（探针） ----
//
// `summarize`/`detailsText` 是 tool-views 导出的纯函数，但客户端 bundle 的入口
// 只导出 apply/inject（模块 keys = ['apply','inject']），Node 侧无法直接 import。
// 这里用同一份注册组件做探针：summary 节点文本 = summarize 的返回值，展开后的
// `.dstav-tool-text` = detailsText 的返回值。行为覆盖等价，失败信息仍指向具体分支。

// summarize：阶段
check(summarizeVia('map', 'preparing', toolBlock('map')) === '准备中…', 'P1 summarize: preparing → tool.preparing')
check(
  summarizeVia('extract', 'start', toolBlock('extract', { args: toolArgs({ value: { urls: ['a', 'b'] } }) })) === '执行中… · 2 URLs',
  'P2 summarize: start → 运行中文案 + 输入摘要（URL 数量）',
)
check(
  summarizeVia('extract', 'start', toolBlock('extract')) === '执行中…',
  'P3 summarize: start 没有输入摘要时只报运行中',
)

// summarize：meta 缺失 / 类型不对时的回退
check(
  summarizeVia('extract', 'result', toolBlock('extract', { args: toolArgs({ value: { urls: ['a', 'b'] } }) })) === '2 URLs',
  'P4 summarize: result 缺 meta → 回退到输入摘要',
)
check(
  summarizeVia('crawl', 'result', toolBlock('crawl')) === '',
  'P5 summarize: result 既无 meta 也无输入 → 空串（组件不渲染 summary 节点）',
)
check(
  summarizeVia('map', 'result', toolBlock('map', {
    meta: { count: '12' },
    args: toolArgs({ text: { url: 'https://fallback.example' } }),
  })) === 'https://fallback.example',
  'P6 summarize: meta 字段类型不对（count 是字符串）→ 当作缺失，回退输入摘要',
)

// summarize：计数与 truncated
check(
  summarizeVia('extract', 'result', toolBlock('extract', { meta: { succeeded: 2, failed: 1 } })) === '2 成功 · 1 失败',
  'P7 summarize: extract 报成功/失败数',
)
check(
  summarizeVia('extract', 'result', toolBlock('extract', { meta: { failed: 2 } })) === '0 成功 · 2 失败',
  'P8 summarize: 缺 succeeded 按 0 计（0 成功 · 2 失败）',
)
check(
  summarizeVia('map', 'result', toolBlock('map', { meta: { count: 12 } })) === '12 个链接',
  'P9 summarize: map 报链接数',
)
check(
  summarizeVia('map', 'result', toolBlock('map', { meta: { count: 12, truncated: true } })) === '12 个链接 · 已截断',
  'P10 summarize: truncated 追加在计数之后',
)
check(
  summarizeVia('map', 'result', toolBlock('map', { meta: { truncated: true } })) === '已截断',
  'P11 summarize: map 只有 truncated 时只报「已截断」',
)
check(
  summarizeVia('crawl', 'result', toolBlock('crawl', { meta: { pages: 3, truncated: true } })) === '3 个页面 · 已截断',
  'P12 summarize: crawl 报页数 + truncated',
)
check(
  summarizeVia('crawl', 'result', toolBlock('crawl', { meta: { pages: 0 } })) === '0 个页面',
  'P13 summarize: 0 是有效计数（不会被当成缺失）',
)

// summarize：失败优先于 meta
check(
  summarizeVia('extract', 'result', toolBlock('extract', {
    isError: true,
    error: { code: 'E_TIMEOUT' },
    meta: { succeeded: 1, failed: 0 },
  })) === '失败 · E_TIMEOUT',
  'P14 summarize: isError 优先于 meta，带稳定 code',
)
check(
  summarizeVia('extract', 'result', toolBlock('extract', { isError: true })) === '失败',
  'P15 summarize: isError 无 code 只报「失败」',
)

// detailsText：阶段
check(
  detailsVia('preparing', toolBlock('extract', { argsRaw: '{"url":"https://a"}' })) === '{"url":"https://a"}',
  'P16 detailsText: preparing 阶段展示 argsRaw',
)
check(detailsVia('preparing', toolBlock('extract')) === undefined, 'P17 detailsText: preparing 无 argsRaw → undefined')
check(
  detailsVia('start', toolBlock('extract', { argsRaw: '{"urls":[]}' })) === '{"urls":[]}',
  'P18 detailsText: start 阶段展示 argsRaw',
)

// detailsText：result 只读 content
check(
  detailsVia('result', toolBlock('extract', { content: textContent('A', 'B') })) === 'A\n\nB',
  'P19 detailsText: 多个 text block 用空行拼接',
)
check(
  detailsVia('result', toolBlock('extract', { content: [{ type: 'image', text: 'X' }] })) === undefined,
  'P20 detailsText: 非 text block 被忽略 → undefined',
)
check(
  detailsVia('result', toolBlock('extract', { content: textContent('   ') })) === undefined,
  'P21 detailsText: 只有空白的结果 trim 后为空 → undefined',
)
check(
  detailsVia('result', toolBlock('extract', { argsRaw: '{"a":1}' })) === undefined,
  'P22 detailsText: result 阶段不读 argsRaw',
)

// detailsText：6000 截断
const exact6000 = detailsVia('result', toolBlock('extract', { content: textContent('y'.repeat(6000)) }))
check(exact6000?.length === 6000 && exact6000.endsWith('y'), 'P23 detailsText: 恰好 6000 字符不截断')
const over6000 = detailsVia('result', toolBlock('extract', { content: textContent('z'.repeat(6500)) }))
check(
  over6000?.length === 6001 && over6000?.slice(0, 6000) === 'z'.repeat(6000) && over6000?.endsWith('…') === true,
  `P24 detailsText: 超过 6000 截断为 6000 + 省略号（实际 ${over6000?.length} 字符）`,
)
const rawOver6000 = detailsVia('start', toolBlock('extract', { argsRaw: 'r'.repeat(6500) }))
check(
  rawOver6000?.length === 6001 && rawOver6000?.endsWith('…') === true,
  `P25 detailsText: argsRaw 同样按 6000 截断（实际 ${rawOver6000?.length} 字符）`,
)

// ---- 15) 服务缺失：注册分支不抛错、工具卡不受影响 ----

const emptyHarness = createHarness({ services: false })
noThrow(() => clientModule.apply(emptyHarness.ctx), 'configForms/remote 缺失时 apply 不抛错')
check(emptyHarness.registration('plugins.item') === undefined, '服务缺失时不注册配置项（无法编辑的卡片不如一条诊断）')
check(
  emptyHarness.registrations('tool.call.toolview').length === 3,
  '服务缺失时三张工具卡仍注册（对话卡片不依赖设置面）',
)
check(emptyHarness.state.warnings.length === 1 && emptyHarness.state.warnings[0].includes('configForms'), '服务缺失时留下一条可诊断的 warn')

// ---- 结果 ----

if (failed > 0) {
  console.error(`\n${failed} 项检查未通过`)
  process.exit(1)
}
console.log('\n全部通过')
