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
 *   K1–K6 多 key 行列表（key-ui）：老配置 1 行（`apiKeyEnv` 兜底）；`apiKeyEnvs`
 *      多行的顺序与逐行独立徽标；Add → TAVILY_API_KEY_2/_3、改名后 data-ref 跟随
 *      且值保留、删除只改列表不动凭证；非法/重复引用名的 aria-invalid 与 Save
 *      禁用；保存先写列表再逐行写值、删空走 `unset('apiKeyEnvs')` 并回退单引用
 *      行；每行两个 label / 唯一 describedby / 删除按钮 aria-label
 *   T1 工具对话卡片：preparing / start / result 三阶段、meta 计数、truncated、
 *      失败 code、`content`/`argsRaw` 的展开体、宿主 disclosure 与本地回退、
 *      en 语言，以及 `summarize` / `detailsText` 的分支（bundle 只导出
 *      `apply`/`inject`，用注册组件做探针，见 §14h）
 *   F1 prop 撞名（owner 的 `form` 顶掉控制器 → 崩溃 + entry 被除名）
 *   F2 日期草稿必须在视图里可见地标红
 *   F3 凭证三态逐行：一行"没问到"不冒充"未配置"，多行时 unknown 优先于部分计数
 *   F7 只读引用按行解释来源层；多行时只影响被遮蔽的那一行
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
  // Host schema default: an empty list means "fall back to the legacy single
  // reference", which is why an old entry opens as exactly one key row.
  apiKeyEnvs: [],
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
 * @param credentials 按引用名覆盖上述剧本（多 key 卡片逐行不同状态）；未列出的
 *   引用回落 `credential`。`describe` 一次可带多个引用，必须逐个应答。
 */
function createHarness({
  locale = 'zh',
  snapshot: snapshotOverrides = {},
  services = true,
  credential = { configured: true, writable: true },
  credentials = {},
} = {}) {
  const state = {
    registrations: [],
    warnings: [],
    dictionaries: new Map(),
    listeners: new Set(),
    setCalls: [],
    /** 写入的**时间顺序**（settings 与 credential 混在一个列表里，用于断言"列表先落、值后落"）。 */
    ops: [],
    locale,
    credentialWrites: [],
    credential,
    credentials: { ...credentials },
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
      state.ops.push({ kind: 'settings', op: 'set', field, value })
      snapshot.user = { ...snapshot.user, [field]: value }
      snapshot.value = { ...snapshot.value, [field]: value }
      publish()
    },
    async unset(field) {
      state.setCalls.push([field, undefined])
      state.ops.push({ kind: 'settings', op: 'unset', field })
      const nextUser = { ...snapshot.user }
      delete nextUser[field]
      snapshot.user = nextUser
      // The host re-resolves the effective value after an override is cleared:
      // `apiKeyEnvs` falls back to the schema default `[]`, which the model reads
      // as "one row for the legacy apiKeyEnv". Keeping the old value would pin
      // the cleared list on screen forever.
      const nextValue = { ...snapshot.value }
      if (Object.hasOwn(DEFAULTS, field)) nextValue[field] = DEFAULTS[field]
      else delete nextValue[field]
      snapshot.value = nextValue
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
        // One answer per requested reference: the card batches every row it does
        // not know yet into a single read.
        const specs = refs.map(ref => state.credentials[ref] ?? state.credential)
        if (specs.some(spec => spec === 'pending')) return new Promise(() => {})
        if (specs.some(spec => spec === 'reject')) throw new Error('credentials unavailable')
        if (specs.some(spec => spec === 'ok-false')) return { ok: false, value: {} }
        return {
          ok: true,
          value: Object.fromEntries(refs.map((ref, index) => {
            const spec = specs[index]
            return [ref, {
              configured: spec.configured,
              writable: spec.writable,
              // 省掉 source 才是"应答里没有这个字段"，传 undefined 也一样。
              ...spec.source === undefined ? {} : { source: spec.source },
            }]
          })),
        }
      },
      async set(ref, value) {
        state.credentialWrites.push([ref, value])
        state.ops.push({ kind: 'credential', ref, value })
        // The domain now resolves this reference to a value: the confirmation
        // `describe` that follows the write must see "configured", exactly like
        // the real credentials service.
        if (value.length > 0) state.credentials[ref] = { configured: true, writable: true }
      },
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

/**
 * 注册并挂一张卡片（宿主 ConfigFormLike 的最小替身已经就位）。
 * @param harness - 假 cordis 上下文。
 * @param view - `'page'`（表单体）或 `'summary'`（列表行）。
 * @param settle - 为 true 时先等首次凭证读取落地，徽标才是最终状态。
 * @returns 可重渲染的挂载句柄。
 */
async function mountCard(harness, view = 'page', { settle = true } = {}) {
  clientModule.apply(harness.ctx)
  if (settle) await flushMicrotasks()
  const registration = harness.registration('plugins.item')
  return react.mount(registration.component, mergeProps(registration, { view }))
}

/** 在**已经 apply 过**的 harness 上再挂一个视图（不再重复注册，共享同一个控制器）。 */
function mountViewAgain(harness, view) {
  const registration = harness.registration('plugins.item')
  return react.mount(registration.component, mergeProps(registration, { view }))
}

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

/** `aria-describedby` 指向的节点本身（顺序同 id 列表）。 */
const describedNodes = (tree, control) => describedByIds(tree, control).map(entry => entry.nodes[0])

// ---- key 列表（key-ui）的 DOM 探针 ----

/** 卡片里的 API-key 行（`.dstav-keyrow`），按渲染顺序。 */
const keyRowNodes = tree => byClass(tree, 'dstav-keyrow')

/** 按 `data-ref` 找一行（重命名后 data-ref 跟随草稿名）。 */
const keyRowByRef = (tree, ref) => keyRowNodes(tree).find(row => row.props?.['data-ref'] === ref)

/** 一行里按 class 找 input。 */
const keyRowInput = (row, cls) => findAll(row, node => node.type === 'input' && classList(node).includes(cls))[0]

/**
 * 拆出一行 key 的可断言部件。所有检索都在这一行内，多行同卡片时互不干扰；
 * 描述节点按 `aria-describedby` 解析，因此"提示 / 非法 / 只读解释"换了 class
 * 也照样定位（非法态下引用名提示由 `p.dstav-invalid` 承担）。
 * @param row - `.dstav-keyrow` 宿主节点（缺失时返回全 undefined）。
 */
function keyRowParts(row) {
  const refInput = keyRowInput(row, 'dstav-keyrow-ref')
  const valueInput = keyRowInput(row, 'dstav-keyrow-value')
  const valueDescribed = describedNodes(row, valueInput)
  return {
    row,
    ref: row?.props?.['data-ref'],
    labels: findAll(row, node => node.type === 'label'),
    refInput,
    valueInput,
    badge: findAll(row, node => classList(node).includes('dstav-badge'))[0],
    removeButton: findAll(row, node => node.type === 'button' && classList(node).includes('dstav-keyrow-remove'))[0],
    refMessage: describedNodes(row, refInput)[0],
    valueHint: valueDescribed[0],
    note: valueDescribed[1],
    invalid: byClass(row, 'dstav-invalid')[0],
  }
}

/** 按 `data-ref` 取一行部件。 */
const keyPartsOf = (tree, ref) => keyRowParts(keyRowByRef(tree, ref))

/** key 面板（`.dstav-keys`）里的控件。 */
const keysAddButtonOf = tree => byClass(tree, 'dstav-keys-add')[0]
const keysTitleOf = tree => byClass(tree, 'dstav-keys-title')[0]

/** footer 的保存按钮。 */
const saveButtonOf = tree => byClass(tree, 'dstav-save')[0]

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

// 多 key 文案：面板 / 引用名校验 / 部分已配置的 summary，共 12 个 key 双语齐备。
const KEY_COPY_KEYS = [
  'summary.secretPartial',
  'keys.title', 'keys.add', 'keys.hint', 'keys.empty', 'keys.removeHint',
  'keys.remove', 'keys.remove.aria', 'keys.ref.label', 'keys.ref.hint',
  'keys.ref.invalid', 'keys.ref.duplicate',
]
check(
  KEY_COPY_KEYS.every(key => typeof dictionaries?.zh?.[key] === 'string' && typeof dictionaries?.en?.[key] === 'string'),
  `多 key ${KEY_COPY_KEYS.length} 个文案 key 在 zh/en 字典里都齐备`,
)
check(
  dictionaries?.zh?.['summary.secretPartial'] === '{configured}/{total} 个密钥已配置'
  && dictionaries?.en?.['summary.secretPartial'] === '{configured}/{total} keys configured',
  '多 key summary 模板保留 {configured}/{total} 占位符（插值由 bindTranslate 负责）',
)
check(
  !('badge.unsaved' in (dictionaries?.zh ?? {})) && !('badge.unsaved' in (dictionaries?.en ?? {})),
  '已删除的 badge.unsaved 文案不再注册（旧单 key 头部的未保存徽标）',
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
// key 行现在是"每行两个 label"的本地列表（引用名 + 值），不再是一个 .dstav-field。
const defaultKeyRows = keyRowNodes(fieldsView?.tree ?? [])
check(defaultKeyRows.length === 1, `R3: 默认（老单 key 配置）只渲染 1 行 key（实际 ${defaultKeyRows.length}）`)
check(
  renderedLabels.length === FIELDS.length + 2 * defaultKeyRows.length,
  `R3: 卡片渲染 ${renderedLabels.length} 个 label = 21 个字段 + 2 × ${defaultKeyRows.length} 行 key`,
)
check(
  byClass(fieldsView?.tree ?? [], 'dstav-field').length === FIELDS.length,
  `R3: 卡片渲染 ${byClass(fieldsView?.tree ?? [], 'dstav-field').length} 个 .dstav-field = 21 个普通字段（key 行用 .dstav-keyrow 计数）`,
)
check(
  keysTitleOf(fieldsView?.tree ?? []) !== undefined
  && textOf(keysTitleOf(fieldsView?.tree ?? [])) === 'API 密钥',
  'R3: 卡片顶部渲染 key 面板标题「API 密钥」',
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

// ---- 7b) K1：老单 key 配置 → 1 行，面板结构与行内 a11y ----

const keyHarness = createHarness({ locale: 'zh' })
const keyView = await mountCard(keyHarness)
check(keysTitleOf(keyView.tree) !== undefined, 'K1: 卡片渲染 .dstav-keys 面板')
check(textOf(keysTitleOf(keyView.tree)) === 'API 密钥', 'K1: 面板标题是「API 密钥」')
const addKeyButton = keysAddButtonOf(keyView.tree)
check(
  addKeyButton !== undefined && textOf(addKeyButton) === '添加密钥' && addKeyButton.props?.disabled === false,
  'K1: 渲染可点的「添加密钥」按钮',
)
const defaultKeyRow = keyRowNodes(keyView.tree)
check(
  defaultKeyRow.length === 1 && defaultKeyRow[0].props?.['data-ref'] === 'TAVILY_API_KEY',
  `K1: 老配置只渲染 1 行、data-ref=TAVILY_API_KEY（实际 ${defaultKeyRow.map(row => row.props?.['data-ref']).join(', ') || '无'}）`,
)
const rowK1 = keyRowParts(defaultKeyRow[0])
check(
  rowK1.refInput?.props?.value === 'TAVILY_API_KEY' && rowK1.refInput?.props?.type === 'text',
  'K1: 引用名输入框显示 TAVILY_API_KEY',
)
check(
  rowK1.valueInput?.props?.type === 'password'
  && rowK1.valueInput?.props?.value === ''
  && rowK1.valueInput?.props?.disabled === false,
  'K1: 值输入框是 password、空值且可编辑',
)
check(
  textOf(rowK1.badge) === '已配置' && classList(rowK1.badge).includes('dstav-badge-success'),
  'K1: 行徽标报「已配置」并走 success 色调',
)
check(
  rowK1.removeButton?.props?.['aria-label'] === '删除密钥行 TAVILY_API_KEY',
  'K1: 删除按钮的 aria-label 指出是哪个引用',
)
check(
  keyView.text.includes('这些引用之间轮询使用') && keyView.text.includes('删除行只会停止使用该引用'),
  'K1: 面板给出轮询语义与「删除行不删凭证」的说明',
)
const legacyRefHarness = createHarness({ locale: 'zh', snapshot: { value: { ...DEFAULTS, apiKeyEnv: 'LEGACY_KEY' } } })
const legacyRefView = await mountCard(legacyRefHarness)
check(
  keyRowNodes(legacyRefView.tree).length === 1
  && keyRowNodes(legacyRefView.tree)[0].props?.['data-ref'] === 'LEGACY_KEY',
  'K1: 老配置自定义 apiKeyEnv 也开成一行（引用名跟随）',
)

// ---- 7c) K2：apiKeyEnvs 多行 —— 顺序、逐行独立徽标、部分已配置的 summary ----

const MULTI_REFS = ['K1', 'K2']
/** 两行配置的公共快照：`apiKeyEnvs` 非空时优先于单引用字段。 */
const multiSnapshot = () => ({ value: { ...DEFAULTS, apiKeyEnvs: [...MULTI_REFS] } })
/** K1 已配置、K2 未配置（逐行独立徽标 + 部分已配置的 summary）。 */
const MultiCredentials = () => ({
  K1: { configured: true, writable: true },
  K2: { configured: false, writable: true },
})

const multiHarness = createHarness({ locale: 'zh', snapshot: multiSnapshot(), credentials: MultiCredentials() })
const multiView = await mountCard(multiHarness)
const multiRows = keyRowNodes(multiView.tree)
check(
  JSON.stringify(multiRows.map(row => row.props?.['data-ref'])) === JSON.stringify(MULTI_REFS),
  `K2: 两行按 apiKeyEnvs 顺序渲染（实际 ${multiRows.map(row => row.props?.['data-ref']).join(', ') || '无'}）`,
)
const multiK1 = keyRowParts(multiRows[0])
const multiK2 = keyRowParts(multiRows[1])
check(
  textOf(multiK1.badge) === '已配置' && classList(multiK1.badge).includes('dstav-badge-success')
  && textOf(multiK2.badge) === '未配置' && classList(multiK2.badge).includes('dstav-badge-outline'),
  'K2: 每行徽标取自己引用的凭证状态（K1 已配置 / K2 未配置）',
)
const multiSummaryRow = mountViewAgain(multiHarness, 'summary')
check(
  multiSummaryRow.text.includes('1/2 个密钥已配置'),
  `K2: 多行混合 → summary 报「1/2 个密钥已配置」（实际「${multiSummaryRow.text}」）`,
)
const multiEnglishHarness = createHarness({ locale: 'en', snapshot: multiSnapshot(), credentials: MultiCredentials() })
await mountCard(multiEnglishHarness)
const multiEnglishSummaryRow = mountViewAgain(multiEnglishHarness, 'summary')
check(
  multiEnglishSummaryRow.text.includes('1/2 keys configured'),
  'K2 en: 多行混合 summary 是英文（1/2 keys configured）',
)
const priorityHarness = createHarness({
  locale: 'zh',
  snapshot: { value: { ...DEFAULTS, apiKeyEnv: 'LEGACY_KEY', apiKeyEnvs: ['K1'] } },
})
const priorityView = await mountCard(priorityHarness)
check(
  JSON.stringify(keyRowNodes(priorityView.tree).map(row => row.props?.['data-ref'])) === JSON.stringify(['K1']),
  'K2: 非空 apiKeyEnvs 优先于 apiKeyEnv（只渲染列表里的行）',
)

// ---- 7d) K3：Add / 改名 / 删除 —— 行身份与暂存值 ----

const editHarness = createHarness({ locale: 'zh' })
const editView = await mountCard(editHarness)
const addKeyRow = () => click(keysAddButtonOf(editView.tree))
addKeyRow()
check(
  JSON.stringify(keyRowNodes(editView.tree).map(row => row.props?.['data-ref']))
    === JSON.stringify(['TAVILY_API_KEY', 'TAVILY_API_KEY_2']),
  `K3: Add 追加 TAVILY_API_KEY_2（实际 ${keyRowNodes(editView.tree).map(row => row.props?.['data-ref']).join(', ')}）`,
)
check(saveButtonOf(editView.tree)?.props?.disabled === false, 'K3: 新增行让草稿变脏 → Save 可点')
addKeyRow()
check(
  JSON.stringify(keyRowNodes(editView.tree).map(row => row.props?.['data-ref']))
    === JSON.stringify(['TAVILY_API_KEY', 'TAVILY_API_KEY_2', 'TAVILY_API_KEY_3']),
  'K3: 再次 Add 追加 TAVILY_API_KEY_3',
)
changeText(keyRowParts(keyRowNodes(editView.tree)[1]).valueInput, 'tvly-staged')
check(
  textOf(keyRowParts(keyRowNodes(editView.tree)[1]).badge) === '未保存',
  'K3: 暂存值后该行徽标转「未保存」（dirty 优先于已配置）',
)
changeText(keyRowParts(keyRowNodes(editView.tree)[1]).refInput, 'CUSTOM_REF')
const renamedRow = keyPartsOf(editView.tree, 'CUSTOM_REF')
check(
  renamedRow.row !== undefined && renamedRow.valueInput?.props?.value === 'tvly-staged',
  'K3: 改名后 data-ref 跟随新引用名，已输入的值保留',
)
click(renamedRow.removeButton)
check(
  keyRowNodes(editView.tree).length === 2 && keyPartsOf(editView.tree, 'CUSTOM_REF').row === undefined,
  'K3: 删除行后该行消失',
)
check(editHarness.state.credentialWrites.length === 0, 'K3: 删除行不写也不删凭证（credentialWrites 保持为空）')
while (keyRowNodes(editView.tree).length > 1) {
  const remaining = keyRowNodes(editView.tree)
  click(keyRowParts(remaining[remaining.length - 1]).removeButton)
}
check(
  keyRowNodes(editView.tree).length === 1 && keyRowNodes(editView.tree)[0].props?.['data-ref'] === 'TAVILY_API_KEY',
  'K3: 删回原状后行列表与文档一致',
)
check(saveButtonOf(editView.tree)?.props?.disabled === true, 'K3: 删回原状后草稿结算 → Save 重新禁用')

// ---- 7e) K4：删空 —— keys.empty，保存走 unset(apiKeyEnvs) 并回退单引用行 ----

const emptyKeysHarness = createHarness({
  locale: 'zh',
  snapshot: multiSnapshot(),
  credential: { configured: false, writable: true },
})
const emptyKeysView = await mountCard(emptyKeysHarness)
while (keyRowNodes(emptyKeysView.tree).length > 0) {
  click(keyRowParts(keyRowNodes(emptyKeysView.tree)[0]).removeButton)
}
check(keyRowNodes(emptyKeysView.tree).length === 0, 'K4: 删除全部行后不再渲染 key 行')
check(emptyKeysView.text.includes('列表为空') === true, 'K4: 0 行时显示 keys.empty（保存会回退到单引用）')
check(saveButtonOf(emptyKeysView.tree)?.props?.disabled === false, 'K4: 空列表是脏草稿 → Save 可点')
click(saveButtonOf(emptyKeysView.tree))
await flushMicrotasks()
check(
  emptyKeysHarness.state.setCalls.some(([field, value]) => field === 'apiKeyEnvs' && value === undefined),
  `K4: 删空后保存 = unset('apiKeyEnvs')（实际 ${JSON.stringify(emptyKeysHarness.state.setCalls)}）`,
)
check(
  emptyKeysHarness.state.ops.length === 1
  && emptyKeysHarness.state.ops[0].kind === 'settings'
  && emptyKeysHarness.state.ops[0].op === 'unset'
  && emptyKeysHarness.state.ops[0].field === 'apiKeyEnvs',
  `K4: 清空只产生一个 settings.unset 写入，不碰凭证域（实际 ${JSON.stringify(emptyKeysHarness.state.ops)}）`,
)
check(
  keyRowNodes(emptyKeysView.tree).length === 1
  && keyRowNodes(emptyKeysView.tree)[0].props?.['data-ref'] === 'TAVILY_API_KEY',
  'K4: 清空成功后视图回退到单引用行（老配置兜底），不显示空列表',
)
check(
  emptyKeysView.text.includes('列表为空') === false && saveButtonOf(emptyKeysView.tree)?.props?.disabled === true,
  'K4: 回退行不是脏草稿 → keys.empty 撤下、Save 禁用',
)

// ---- 7f) K5：引用名校验 —— 非法 / 重复 / 空名 ----

const invalidRefHarness = createHarness({ locale: 'zh' })
const invalidRefView = await mountCard(invalidRefHarness)
const firstKeyRowParts = () => keyRowParts(keyRowNodes(invalidRefView.tree)[0])
changeText(firstKeyRowParts().refInput, '9-bad ref!')
check(
  firstKeyRowParts().refInput?.props?.['aria-invalid'] === true
  && textOf(firstKeyRowParts().refMessage) === '只能使用字母、数字与下划线,且以字母或下划线开头',
  'K5: 非法引用名 → 引用名输入框 aria-invalid + keys.ref.invalid 文案',
)
check(saveButtonOf(invalidRefView.tree)?.props?.disabled === true, 'K5: 非法引用名禁用整次 Save（不会只写合法的一半）')
changeText(firstKeyRowParts().refInput, 'TAVILY_API_KEY')
check(
  firstKeyRowParts().refInput?.props?.['aria-invalid'] === undefined
  && textOf(firstKeyRowParts().refMessage) === 'POSIX 标识符;凭证以该名称存储。',
  'K5: 恢复合法引用名后撤下 aria-invalid 与错误文案（回到 keys.ref.hint）',
)
changeText(firstKeyRowParts().refInput, '')
check(
  firstKeyRowParts().refInput?.props?.['aria-invalid'] === true
  && firstKeyRowParts().removeButton?.props?.['aria-label'] === '删除密钥行 1',
  `K5: 空引用名算非法；删除按钮 aria-label 回落到行号（实际「${firstKeyRowParts().removeButton?.props?.['aria-label']}」）`,
)

const duplicateHarness = createHarness({ locale: 'zh', snapshot: multiSnapshot() })
const duplicateView = await mountCard(duplicateHarness)
changeText(keyPartsOf(duplicateView.tree, 'K2').refInput, 'K1')
const duplicateRows = keyRowNodes(duplicateView.tree).map(keyRowParts)
check(
  duplicateRows.length === 2 && duplicateRows.every(parts => parts.refInput?.props?.['aria-invalid'] === true),
  'K5: 重复引用名让两行都标 aria-invalid',
)
check(
  duplicateRows.every(parts => textOf(parts.refMessage) === '该引用已被另一行使用'),
  'K5: 两行都显示 keys.ref.duplicate 文案',
)
check(saveButtonOf(duplicateView.tree)?.props?.disabled === true, 'K5: 重复引用名同样禁用 Save')
changeText(keyRowParts(keyRowNodes(duplicateView.tree)[1]).refInput, 'K2')
check(
  keyRowNodes(duplicateView.tree).map(keyRowParts).every(parts => parts.refInput?.props?.['aria-invalid'] === undefined),
  'K5: 改回唯一引用名后两行都撤下 aria-invalid',
)
check(saveButtonOf(duplicateView.tree)?.props?.disabled === true, 'K5: 草稿回到文档状态后 Save 禁用')

// ---- 7g) K6：保存 —— 先写列表、再逐行写值，落盘后清空 ----

const saveHarness = createHarness({ locale: 'zh', credential: { configured: false, writable: true } })
const saveView = await mountCard(saveHarness)
changeText(keyRowParts(keyRowNodes(saveView.tree)[0]).valueInput, 'tvly-one')
check(
  saveButtonOf(saveView.tree)?.props?.disabled === false,
  'K6: 只暂存值也让 Save 可点（key 平面算脏草稿）',
)
click(keysAddButtonOf(saveView.tree))
changeText(keyRowParts(keyRowNodes(saveView.tree)[1]).valueInput, 'tvly-two')
click(saveButtonOf(saveView.tree))
await flushMicrotasks()
const listWrites = saveHarness.state.setCalls.filter(([field]) => field === 'apiKeyEnvs')
check(
  listWrites.length === 1 && JSON.stringify(listWrites[0][1]) === JSON.stringify(['TAVILY_API_KEY', 'TAVILY_API_KEY_2']),
  `K6: 先写列表 apiKeyEnvs（实际 ${JSON.stringify(listWrites)}）`,
)
check(
  JSON.stringify(saveHarness.state.credentialWrites)
    === JSON.stringify([['TAVILY_API_KEY', 'tvly-one'], ['TAVILY_API_KEY_2', 'tvly-two']]),
  `K6: 再按行写凭证值（实际 ${JSON.stringify(saveHarness.state.credentialWrites)}）`,
)
const saveListIndex = saveHarness.state.ops.findIndex(op => op.kind === 'settings' && op.field === 'apiKeyEnvs')
const saveFirstCredentialIndex = saveHarness.state.ops.findIndex(op => op.kind === 'credential')
check(
  saveListIndex >= 0 && saveFirstCredentialIndex > saveListIndex,
  `K6: 写入顺序是「列表 → 逐行凭证值」（实际 ${JSON.stringify(saveHarness.state.ops)}）`,
)
const savedKeyRows = keyRowNodes(saveView.tree)
check(
  JSON.stringify(savedKeyRows.map(row => row.props?.['data-ref']))
    === JSON.stringify(['TAVILY_API_KEY', 'TAVILY_API_KEY_2'])
  && savedKeyRows.every(row => keyRowParts(row).valueInput?.props?.value === ''),
  'K6: 保存后行来自文档、所有值输入框已清空',
)
check(
  saveButtonOf(saveView.tree)?.props?.disabled === true && saveView.text.includes('保存未全部生效') === false,
  'K6: 全部落地 → Save 禁用且不出现 footer.failed',
)

// 列表没变时只写值：不重复写 apiKeyEnvs。
const valueOnlyHarness = createHarness({ locale: 'zh', credential: { configured: false, writable: true } })
const valueOnlyView = await mountCard(valueOnlyHarness)
changeText(keyRowParts(keyRowNodes(valueOnlyView.tree)[0]).valueInput, 'tvly-only')
click(saveButtonOf(valueOnlyView.tree))
await flushMicrotasks()
check(
  valueOnlyHarness.state.setCalls.length === 0,
  `K6: 列表没变时不写 apiKeyEnvs（实际 ${JSON.stringify(valueOnlyHarness.state.setCalls)}）`,
)
check(
  JSON.stringify(valueOnlyHarness.state.credentialWrites) === JSON.stringify([['TAVILY_API_KEY', 'tvly-only']]),
  'K6: 只写暂存了值的那一行',
)
check(
  keyPartsOf(valueOnlyView.tree, 'TAVILY_API_KEY').valueInput?.props?.value === '',
  'K6: 值写完后输入框清空',
)

// 只改列表、没有暂存值时只写 apiKeyEnvs，不碰凭证域。
const listOnlyHarness = createHarness({ locale: 'zh' })
const listOnlyView = await mountCard(listOnlyHarness)
click(keysAddButtonOf(listOnlyView.tree))
click(saveButtonOf(listOnlyView.tree))
await flushMicrotasks()
check(
  JSON.stringify(listOnlyHarness.state.setCalls) === JSON.stringify([['apiKeyEnvs', ['TAVILY_API_KEY', 'TAVILY_API_KEY_2']]])
  && listOnlyHarness.state.credentialWrites.length === 0,
  `K6: 只改列表时只写 apiKeyEnvs、不写凭证（实际 ${JSON.stringify(listOnlyHarness.state.setCalls)} / ${JSON.stringify(listOnlyHarness.state.credentialWrites)}）`,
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

// key 行：每行两个 label、两个输入各有一个描述节点、删除按钮可区分。
const a11yKeyRow = keyRowParts(keyRowNodes(ariaTree)[0])
check(
  a11yKeyRow.labels.length === 2
  && a11yKeyRow.labels.some(label => label.props.htmlFor === a11yKeyRow.refInput?.props?.id)
  && a11yKeyRow.labels.some(label => label.props.htmlFor === a11yKeyRow.valueInput?.props?.id),
  'F8: key 行两个 label 各自 htmlFor 指向本行的引用名输入与值输入',
)
const a11yRefDescribed = describedByIds(ariaTree, a11yKeyRow.refInput)
const a11yValueDescribed = describedByIds(ariaTree, a11yKeyRow.valueInput)
check(
  a11yRefDescribed.length === 1 && a11yRefDescribed[0].nodes.length === 1
  && a11yValueDescribed.length === 1 && a11yValueDescribed[0].nodes.length === 1,
  'F8: key 行两个输入各自 aria-describedby 指向唯一的提示节点',
)
check(
  typeof a11yKeyRow.removeButton?.props?.['aria-label'] === 'string'
  && a11yKeyRow.removeButton.props['aria-label'].includes('TAVILY_API_KEY'),
  'F8: 删除按钮的 aria-label 指出被删除的引用（多行时可区分）',
)
const multiKeyIds = findAll(multiView.tree, node => typeof node.props?.id === 'string').map(node => node.props.id)
check(
  multiKeyIds.length > 0 && new Set(multiKeyIds).size === multiKeyIds.length,
  `F8: 两行 key 同卡片时 id 仍唯一（${multiKeyIds.length} 个）`,
)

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
const mountPage = (harness, options) => mountCard(harness, 'page', options)

/** 注册并挂一行 summary（凭证读取先落地）。 */
const mountSummary = harness => mountCard(harness, 'summary')

// 宿主一直没有回答（describe 永不 settle）：unknown，而不是"未配置"。
const pendingHarness = createHarness({ locale: 'zh', credential: 'pending' })
const pendingView = await mountPage(pendingHarness)
const pendingRow = keyRowParts(keyRowNodes(pendingView.tree)[0])
check(
  pendingView.text.includes('状态未知') && pendingView.text.includes('未配置') === false,
  'F3: 未应答时该行徽标显示"状态未知"，不出现"未配置"',
)
check(pendingRow.valueInput?.props?.disabled === false, 'F3: 状态未知时该行值输入框仍可用（不阻断一次无法排除的尝试）')
// 色调取自宿主 Tag 原语：unknown 是 warning（琥珀），不是灰底 neutral。
check(
  classList(pendingRow.badge).includes('dstav-badge-warning')
  && byClass(pendingView.tree, 'dstav-badge-success').length === 0,
  'F3: 未应答徽标走宿主 Tag 的 warning 色调（不再是灰底 neutral）',
)
const knownSetPage = await mountPage(createHarness({ locale: 'zh', credential: { configured: true, writable: true } }))
const knownSetRow = keyRowParts(keyRowNodes(knownSetPage.tree)[0])
check(
  classList(knownSetRow.badge).includes('dstav-badge-success')
  && byClass(knownSetPage.tree, 'dstav-badge-warning').length === 0,
  'F3: 已配置徽标走 success 色调',
)
const knownUnsetPage = await mountPage(createHarness({ locale: 'zh', credential: { configured: false, writable: true } }))
const knownUnsetRow = keyRowParts(keyRowNodes(knownUnsetPage.tree)[0])
check(
  classList(knownUnsetRow.badge).includes('dstav-badge-outline'),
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
const pendingEnglishRow = keyRowParts(keyRowNodes(pendingEnglishPage.tree)[0])
check(
  textOf(pendingEnglishRow.badge) === 'state unknown'
  && pendingEnglishPage.text.includes('not configured') === false,
  'F3: en 语言下未应答的徽标是英文（state unknown）',
)

// 多行时只要有一行"没问到"，summary 就走 unknown，而不是误报部分计数。
const mixedUnknownHarness = createHarness({
  locale: 'zh',
  snapshot: multiSnapshot(),
  credentials: {
    K1: { configured: true, writable: true },
    K2: { configured: true, writable: true },
  },
})
const mixedUnknownView = await mountPage(mixedUnknownHarness)
mixedUnknownHarness.state.credentials['K1'] = 'reject'
mixedUnknownHarness.invalidate('K1')
await flushMicrotasks()
const mixedUnknownSummary = mountViewAgain(mixedUnknownHarness, 'summary')
check(
  mixedUnknownSummary.text.includes('密钥状态未知')
  && mixedUnknownSummary.text.includes('个密钥已配置') === false,
  'F3: 多行里有一行未应答 → summary 报"密钥状态未知"，不误报部分配置',
)
const mixedUnknownRows = keyRowNodes(mixedUnknownView.tree).map(keyRowParts)
check(
  textOf(mixedUnknownRows[0].badge) === '状态未知' && textOf(mixedUnknownRows[1].badge) === '已配置',
  'F3: 只有被重读失败的那一行转"状态未知"，另一行保持"已配置"',
)

// ---- 13) F7：只读引用按行说出是哪一层在遮蔽 ----

/** 一行 key 的值输入框（只读解释挂在这一行上）。 */
const keyRowOfView = view => keyRowParts(keyRowNodes(view.tree)[0])

const readOnlyHarness = createHarness({ locale: 'zh', credential: { configured: true, writable: false, source: 'env' } })
const readOnlyView = await mountPage(readOnlyHarness)
const readOnlyRow = keyRowOfView(readOnlyView)
check(readOnlyRow.valueInput?.props?.disabled === true, 'F7: 只读引用（env）禁用该行的值输入框')
check(readOnlyRow.refInput?.props?.disabled === false, 'F7: 设置文档仍可写 → 引用名输入框保持可编辑（只有值被遮蔽）')
check(
  readOnlyRow.note !== undefined && textOf(readOnlyRow.note).includes('启动环境'),
  'F7: 只读时在该行渲染出来源层解释（env → 启动环境）',
)
const readOnlyDescribed = describedByIds(readOnlyView.tree, readOnlyRow.valueInput)
check(
  readOnlyDescribed.length === 2
  && readOnlyDescribed.every(entry => entry.nodes.length === 1)
  && readOnlyDescribed.some(entry => entry.id === readOnlyRow.valueHint?.props.id)
  && readOnlyDescribed.some(entry => entry.id === readOnlyRow.note?.props.id),
  'F7: 只读解释的 id 与 hint id 同时出现在该行值输入框的 aria-describedby 里',
)

const weirdSource = await mountPage(createHarness({ locale: 'zh', credential: { configured: true, writable: false, source: 'weird-layer' } }))
const weirdNote = keyRowOfView(weirdSource).note
check(
  weirdNote !== undefined && textOf(weirdNote).includes('外层来源(weird-layer)'),
  'F7: 未知 source → 按 id 回落到"外层来源(weird-layer)"',
)

const noSource = await mountPage(createHarness({ locale: 'zh', credential: { configured: true, writable: false } }))
const noSourceNote = keyRowOfView(noSource).note
check(
  noSourceNote !== undefined
  && textOf(noSourceNote).includes('另一层')
  && textOf(noSourceNote).includes('{source}') === false,
  'F7: source 缺失但只读 → 用"另一层"兜底（不出现未替换的 {source}）',
)

const writableWithSource = await mountPage(createHarness({ locale: 'zh', credential: { configured: true, writable: true, source: 'env' } }))
const writableRow = keyRowOfView(writableWithSource)
const writableDescribed = describedByIds(writableWithSource.tree, writableRow.valueInput)
check(
  writableRow.note === undefined
  && writableDescribed.length === 1
  && writableDescribed[0].id === writableRow.valueHint?.props.id,
  'F7: 可写且带 source → 不渲染只读解释，aria-describedby 只有 hint 一个 id',
)

// 宿主事件把状态从"问不到"变成"已知只读"时，视图要跟着补上解释并禁用输入框。
const liveHarness = createHarness({ locale: 'zh', credential: 'reject' })
const liveView = await mountPage(liveHarness)
const liveBefore = keyRowOfView(liveView)
check(
  liveBefore.note === undefined && liveBefore.valueInput?.props?.disabled === false,
  'F7: 读取失败（unknown）时不渲染只读解释，值输入框仍可用',
)
liveHarness.state.credential = { configured: true, writable: false, source: 'env' }
liveHarness.invalidate()
await flushMicrotasks()
const liveAfter = keyRowOfView(liveView)
check(
  liveAfter.note !== undefined
  && textOf(liveAfter.note).includes('启动环境')
  && liveAfter.valueInput?.props?.disabled === true,
  'F7: 凭证事件把 unknown 变为只读已知后，该行补上解释并禁用值输入框',
)

const readOnlyEnglish = await mountPage(createHarness({ locale: 'en', credential: { configured: true, writable: false, source: 'env' } }))
const readOnlyEnglishNote = keyRowOfView(readOnlyEnglish).note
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
const staleRow = keyRowOfView(staleView)
check(
  staleRow.note === undefined
  && staleRow.valueInput?.props?.disabled === false
  && staleView.text.includes('状态未知'),
  'F7: 已知只读后读取失败 → 回到"状态未知"、撤下只读解释并解除禁用（旧事实不再锁死界面）',
)

// 多行时只读只作用于被遮蔽的那一行。
const perRowReadOnlyHarness = createHarness({
  locale: 'zh',
  snapshot: multiSnapshot(),
  credentials: {
    K1: { configured: true, writable: false, source: 'env' },
    K2: { configured: true, writable: true },
  },
})
const perRowReadOnlyView = await mountPage(perRowReadOnlyHarness)
const perRowReadOnlyK1 = keyPartsOf(perRowReadOnlyView.tree, 'K1')
const perRowReadOnlyK2 = keyPartsOf(perRowReadOnlyView.tree, 'K2')
check(
  perRowReadOnlyK1.valueInput?.props?.disabled === true && perRowReadOnlyK1.note !== undefined
  && perRowReadOnlyK2.valueInput?.props?.disabled === false && perRowReadOnlyK2.note === undefined,
  'F7: 多行时只读只作用于被遮蔽的行（K1 禁用+解释，K2 可编辑且无解释）',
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
