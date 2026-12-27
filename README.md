<div align="center">

# dsh-tavily-search-plugin

**把 [Tavily](https://tavily.com) 接入 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的 `web_search` 工具 —— 开箱即用、双面架构、完全外部插件。**

Wires [Tavily](https://tavily.com) into DeepSeek Harness's `web_search` tool as a drop-in `searchProvider`. Out-of-tree, dual-face Cordis plugin with a settings card.

</div>

<div align="center">

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![DSH ≥ 0.4.0-rc.1](https://img.shields.io/badge/DSH-%E2%89%A5%200.4.0--rc.1-blueviolet)](https://github.com/deepseek-ai/deepseek-harness)
[![Node ≥ 24.22.3](https://img.shields.io/badge/Node-%E2%89%A5%2024.22.3-339933)](https://nodejs.org)
[![Tavily API](https://img.shields.io/badge/Tavily-API-FF6B35)](https://tavily.com)

</div>

---

## 这是什么 / What is this

DeepSeek Harness 自带的 `web_search` 工具默认走 DeepSeek 自己的搜索后端。**本插件把后端换成 [Tavily](https://tavily.com)** —— 一个给 AI agent 设计、支持 `include_answer` 自然语言总结、有免费额度、按搜索次数计费的搜索 API。

实现路径:写一个 Cordis 插件,向 `ctx.web.registerSearchProvider(...)` 注册 `TavilySearchProvider`,并通过 `ctx.tools` 声明 **三个原生工具**(`tavily_extract` / `tavily_map` / `tavily_crawl`)。**全程不修改 DeepSeek Harness 任何源码**。

> ### ⚠️ DSH 版本适配(当前目标 0.4.0-rc.1)
>
> **0.4.0 适配要点(本版新增):**
>
> - **关联服务键改用 `:`**:cordis 4.3 起 `inject`/`ctx.get` 里的关联子服务键是 `remote:credentials`(`.` 写法只靠临时兼容层静默转换,后续会移除)。本插件客户端 `inject` 已迁移;代码里的 `ctx.remote.credentials` 属性访问保持点号不变。0.3.x 因此不再在支持范围内。
> - **其余 API 面(0.4.0-rc.1 实测零漂移)**:`defineTool`/`projectToolSchema`、`WebSearchProvider`(含 `title`/`description`)、凭证 seam、`plugins.item` 与 `tool.call.toolview` 插槽、volatile 配置模型均未变。
>
> **0.3.0 适配要点:**
>
> - **`engines.dsh` 改为 `^0.3.0-rc.2`**:接受 `0.3.0-rc.2`、后续 `0.3.0-rc.x`、`0.3.0` 与 `0.3.x`;拒绝 `0.2.x` 与 `0.4.0`。官方 `dsh-version.md` 的口径是"以下界写运行版本、预发布后缀精确复制",声明了就单独生效(peer 范围被忽略)。
> - **搜索提供方现在会出现在设置的「网页搜索与获取」下拉里**:0.3.0 的 `dsh-client-ui-settings-web-search` 用 `remote.web.listProviders()` 构造菜单 —— 官方 id 优先,其余**所有已注册 provider** 排在后面。本插件因此给 provider 加了 `title`(`Tavily`)与多语言 `description`(en 必填、zh 提供),选中后宿主会提示"请在该插件自己的设置中配置",配置入口仍是 Plugin Manager 详情页。
> - **三个原生工具取代了 MCP 让位模式**:`useMcp` 配置与"MCP 引导面板"已删除;`tavily_extract` / `tavily_map` / `tavily_crawl` 由本插件直接调用 Tavily REST,不需要 `@deepseek-ai/dsh-mcp-client`。每个工具都带自己的对话卡片(见 [§ 三个原生工具](#三个原生工具--native-tools))。
> - **Node 要求随 DSH 提升**:0.3.0 的 `engines.node` 是 `^24.22.3 || >=26.13.1`。
>
> **0.2.x 适配要点(历史,仍然有效):**
>
> DSH 0.2.0 重做了设置模型,本插件随之调整:
>
> - **配置表单不再由插件安装**。`SettingsForms` 从每个 profile 条目自己的 `Config` schema **自动派生**表单,key 就是**条目 id**(本插件是 `web-search-tavily`)——插件不再调用 `installSection`,也没有 `setSource`/`validate` 钩子。
> - **`~/.dsh/settings.yaml` 已不存在**:DSH 启动时把它的节迁移进 profile patch 文档(`~/.dsh/profiles/web/cordis.patch.yml`)。配置改动写回该文档后,DSH 重放配置(`app-boot/config-reload`)并重新激活对应条目,所以改配置**不需要重启进程**,但 `apply` 会以新配置再跑一次。
> - **浏览器端已移植到新插槽**:0.2.0 删掉了 `ctx.settingsScope` 与 `settings.plugin.item`,取而代之的是 **`ctx.configForms`**(按 profile 条目 id 取到的配置表单,`getSnapshot/subscribe/set/unset` 与旧 scope 同形)。0.2.0 ~ 0.2.1 时代本插件曾按官方 `dsh-client-ui-settings-web-search` 页面同款模式把卡片同时注册进 `settings.plugins.tab`(「设置 → 内置插件」页)与 `plugins.item`(Plugin Manager);**0.2.2 起只注册 `plugins.item`** —— Plugin Manager(标准模式可用)接管插件配置,内置 web-search 同伴包已被删除,旧设置区由只读 inventory 接管,第三方配置页按规范只属于 manager。注册仍只在宿主服务该条目时成立(`configForms.whileServed`);文案走 `ctx.locale` 的 en/zh 字典。
> - **配置字段必须是 `.volatile()`**（官方 cookbook "live configuration forms"）：0.2.0 只把 **volatile** 字段投影成插件配置表单，普通字段被排除。本插件 `Config` 每个字段都写成 `z…default(x).volatile()` / `z.string().volatile()`，`apply` 里用 `readConfig(config)` 逐字段 `.get()` 读取 —— 表单提交后 loader 只**原地更新这些引用**并发 `loader/volatile-update`，**不会重跑 `apply`**。漏掉 `.volatile()` 的后果：该条目在设置里**没有表单** → `configForms.whileServed` 不成立 → 配置页标签根本不会注册（本插件踩过这个坑）。
> - **配置页入口**：0.2.2 起配置页**只在 Plugin Manager** —— 「设置 → 插件」面板 → Tavily → 详情页**直接就是表单体**（无折叠头；标题/描述/summary 行由 manager 详情页与卡片自己的 summary 视图负责）。旧设置区（`settings.plugins.tab`）按规范不再由第三方注册，0.2.2 的该区由只读 inventory 接管 —— 0.2.0 ~ 0.2.1 时代它的入口曾是「设置 → 内置插件」。
> - **兼容性由 `engines.dsh` 声明**(0.2.1-alpha.3 起它优先于 DSH peer 范围,单独决定装不装得上):0.2 时代曾声明 `">=0.2.0-rc.2 <0.3.0-0"`;当前版本已改为 `^0.3.0-rc.2`(见上)。
> - **插件市场 detail 页**(0.2.2 新标准):`locale/*.json` 的 `meta.detail` 指向 `docs/DETAIL.md`(英)/`docs/DETAIL.zh.md`(中),各含恰好一行图引用共享的 `docs/preview.svg`(640×300、无文字、浅深主题可读);`files` 已含 `docs`。功能与用法仍在 `meta.description`,不重复进详情文档。
> - **0.1.5 ~ 0.1.x 的旧模型**(`installSection` + `settingsScope` 卡片 + `settings.yaml`)在下面标注「历史」的章节里仍保留说明,便于对照。

---

| 对比项 | 内置 DeepSeek 搜索 | 本插件 (Tavily) |
|--------|-------------------|-----------------|
| 计费 | DeepSeek 自己的搜索 API,具体计费策略按 DSH 文档 | 免费额度 1000 次/月;超出 $0.008/次 |
| `content` 总结 | 无(只返回链接) | ✓ `include_answer` 直接给模型一段自然语言段落 |
| 时间过滤 | 无 | ✓ `timeRange` / `startDate` / `endDate` 可按需限定时间窗(默认不限) |
| 离线/自托管 | 不支持 | ✓ 改 `baseURL` 即可指向自有 Tavily 兼容服务 |
| 配置入口 | DSH 内置 YAML | DSH 内置 YAML **或** UI 卡片 |

---

## 特性 / Features

- ✅ **完全外部插件**:`dsh.bundle.patch` 字段让 DSH 的 loader 识别本包,无需把插件塞进 DSH 单仓,也无需 PR。
- ✅ **双面架构 (dual-face)**:`host` 半(`src/index.ts`)注册搜索 provider + 安装 settings 命名空间;`client` 半(`src/client/`)在浏览器加载后注入配置卡片。
- ✅ **自带配置卡片**:配置页在 Plugin Manager(「设置 → 插件」→ Tavily → 详情页),0.2.2 起无折叠头、直接渲染表单体;保存后即时生效,无需重启。
- ✅ **三个原生工具**:`tavily_extract`(批量提取 URL 正文)、`tavily_map`(站点 URL 清单)、`tavily_crawl`(从根 URL 爬取并提取),各自带专属对话卡片;不需要 MCP 服务器。
- ✅ **多 API key 轮询**:配置 `apiKeyEnvs` 后可挂多把 Tavily key,搜索与三个工具共用同一个轮询池(每次调用换下一把,遇 401/429/432/433 自动换 key 重试);卡片里可按行增删 key,值仍存在凭证存储、不落配置文件。
- ✅ **多种 API Key 来源**(按解析/使用顺序,不是互斥优先级):
  1. `cordis.patch.yml` 字面量
  2. 启动环境变量 `TAVILY_API_KEY`
  3. UI 卡片运行时写入
- ✅ **默认通用搜索**:`topic: 'general'` + `searchDepth: 'advanced'` 让技术/长尾查询返回高相关 snippet;要实时新闻就在卡片里把主题切成 `news` 并设时间范围。
- ✅ **默认 7 条结果**,UI 可覆盖;插件层做 `Math.min(requested, maxResults)` 硬封顶,防 Tavily 配额被滥用。
- ✅ **完整错误映射**:HTTP 错误 → `WEB_PROVIDER_ERROR`、abort → `WEB_ABORTED`、未配置 → `WEB_PROVIDER_CONFIGURED_MISSING` / `_UNAVAILABLE`,沿用 DSH 的 `WebError` 类型。
- ✅ **可逆**:卸载后 DSH 完全恢复(详见 §卸载)。

---

## 演示 / Demo

发到 DSH 聊天界面里的 prompt:

> 搜索 `DeepSeek Harness 的 web_search 怎么接 Tavily`(通用技术查询,默认配置)

实际打到 Tavily 的请求:

```http
POST https://api.tavily.com/search
Authorization: Bearer tvly-XXXXXXXXXXXX
Content-Type: application/json

{
  "query": "DeepSeek Harness 的 web_search 怎么接 Tavily",
  "topic": "general",
  "search_depth": "advanced",
  "max_results": 7,
  "chunks_per_source": 1,
  "include_answer": false,
  "include_raw_content": false,
  "include_images": false
}
```

返回(节选):

```jsonc
{
  "results": [
    { "url": "https://deepseek-harness.github.io/...", "title": "web seam reference",      "content": "…" },
    { "url": "https://github.com/.../dsh-web-search-*", "title": "official provider example", "content": "…" },
    { "url": "https://docs.tavily.com/...",              "title": "Tavily Search API",       "content": "…" }
  ]
}
```

结果高度相关、无新闻混入,且**不含 `answer` 段落**(默认 `include_answer: false`),输出就是干净的 7 条来源。要搜**实时新闻**时,在卡片里把「主题类别」切成 `news`、设置「时间范围」,`topic`/`timeRange` 会据此在请求体里带上 `topic: "news"` 和 `time_range`。

---

## 目录 / Table of Contents

- [快速开始 / Quick Start](#快速开始--quick-start)
- [官方推荐安装 / Official install (DSH ≥ 0.1.1)](#官方推荐安装--official-install-dsh--0111)
- [安装流程 / Installation](#安装流程--installation)
  - [0. 前置条件](#0-前置条件--prerequisites)
  - [1. 安装插件](#1-安装插件--install-the-plugin)
  - [2. 提供 Tavily API Key](#2-提供-tavily-api-key--supply-the-tavily-api-key)
  - [3. 重启 Harness](#3-重启-harness--restart-the-harness)
- [验证安装](#验证安装--verify-the-install)
- [配置项](#配置项--configuration)
- [进阶用法](#进阶用法--advanced-usage)
- [工作原理](#工作原理--how-it-works)
- [常见问题 FAQ](#常见问题--faq)
- [故障排查](#故障排查--troubleshooting)
- [卸载](#卸载--uninstall)
- [开发与本地构建](#开发与本地构建--development)
  - [构建注意事项 / Build caveats](#构建注意事项--build-caveats)
- [兼容性矩阵](#兼容性矩阵--compatibility)
- [已知限制](#已知限制--known-limitations)
- [License](#license)

---

## 官方推荐安装 / Official install (DSH ≥ 0.1.1)

> **DSH 0.1.1+ 的现代 loader 会自动把 bundle 自带的 `cordis.patch.yml` 合入 profile** —— 不需要手动编辑 `~/.dsh/profiles/web/cordis.patch.yml`。这是当前推荐路径,与 [develop/basic](https://deepseek-harness.github.io/deepseek-harness/develop/basic/) 文档一致。DSH < 0.1.1 没有 `dsh.profile.bundles` 入口,回到 [§ 安装流程 / Installation](#安装流程--installation) 的手动 patch 合并方式。

两步:把插件装进 profile + 在 profile 的 `package.json` 里把它登记成 bundle。

### A. 安装到 profile

```bash
cd ~/.dsh/profiles/web

# 方式 1 — 从 GitHub(发布后)
pnpm add --save github:<your-org>/dsh-tavily-search-plugin

# 方式 2 — 本地开发,link: 软链(改源码即时生效,只需重启 DSH)
pnpm add --save "link:/absolute/path/to/dsh-tavily-search-plugin"

# 方式 3 — 本地开发,file: 复制(不推荐;见故障排查)
pnpm add --save "file:/absolute/path/to/dsh-tavily-search-plugin"
```

### B. 登记成 bundle

打开 `~/.dsh/profiles/web/package.json`,在 `dsh.profile.bundles` 数组末尾追加插件名:

```jsonc
{
  "dsh": {
    "profile": {
      "bundles": [
        "@deepseek-ai/dsh-base",
        "@deepseek-ai/dsh-web-app",
        "dsh-tavily-search-plugin"   // ← 追加这一行
      ]
    }
  },
  "dependencies": {
    "dsh-tavily-search-plugin": "link:/absolute/path/to/dsh-tavily-search-plugin"
  }
}
```

> **为什么 `pnpm add` 之后还要登记?** loader 只扫描 `dsh.profile.bundles` 里列出的包 —— 仅靠 `dependencies` 字段不会触发加载,因为 node-half 的 `require.resolve('${name}/package.json')` 找不到 `dsh.bundle.patch`。这是单仓内 bundle 之外的「外部插件」必须走的一步,详见 [FAQ § `dsh.bundle.patch` 字段](#qdshbundlepatch-字段不是会让-cordispatchyml-自动合入吗) 与 [故障排查 § 搜索走了 DeepSeek 而不是 Tavily](#搜索走了-deepseek-而不是-tavily)。

### C. 验证 loader 已注册

DSH 启动时 `prepareProfile(...)` 会按顺序合入 `bundles` 数组里每个包的 `cordis.patch.yml`。三种方法(任选其一即可确认接通):

1. **看 `__DSH_BOOT__` 全局变量** —— 浏览器打开 DSH web,DevTools Console:
   ```js
   __DSH_BOOT__
   // entries[] 里应当出现:
   // { id: "dsh-tavily-search-plugin",
   //   url: "/plugins/dsh-tavily-search-plugin/client.js?rev=<hash>",
   //   rev: "<hash>", inject: ["slots"] }
   ```

2. **直接 GET client bundle**(HTTP 状态码即可):
   ```bash
   curl -fsS -o /dev/null -w "%{http_code}\n" \
     'http://127.0.0.1:3080/plugins/dsh-tavily-search-plugin/client.js'
   # 期望: 200
   ```

3. **CLI 导出合并后的 cordis 配置**:
   ```bash
   node apps/cli/lib/bin.js --profile web --dump-default-config
   ```
   输出里应看到 `# == dsh-tavily-search-plugin` 注释段,以及 `- id: web-search-tavily / name: dsh-tavily-search-plugin` 与 `- id: web config:`(`searchProvider: tavily` + 重述的 `fetchProvider: http`)两段 patch 已合入。

### D. 配置 API Key + 重启

参见 [快速开始 §2 / §3](#快速开始--quick-start) 的环境变量 / UI 卡片 / 重启步骤。

---

## 快速开始 / Quick Start

> 假设你已经装好 DeepSeek Harness 并能 `pnpm dsh web` 起来。只需要 3 步:

```bash
# 1) 安装插件(从 GitHub 仓库)
cd ~/.dsh/profiles/web
pnpm add --save github:<your-org>/dsh-tavily-search-plugin
```

```bash
# 2) 把 cordis.patch.yml 内容合入 profile
#    编辑 ~/.dsh/profiles/web/cordis.patch.yml,追加:
cat >> ~/.dsh/profiles/web/cordis.patch.yml <<'YAML'
- insert:
    - id: web-search-tavily
      name: dsh-tavily-search-plugin
- id: web
  config:
    searchProvider: tavily
    fetchProvider: http
YAML
```

```bash
# 3) 配置 API Key(任选一种)
export TAVILY_API_KEY=tvly-XXXXXXXXXXXXXXXXXXXXXX   # 环境变量(推荐)
# 或在 DSH UI「设置 → 插件」→ Tavily → 详情页表单里直接输入并保存

# 4) 重启 DSH
pnpm dsh web
```

打开 DSH 聊天界面发:`今天的国际新闻有哪些?` —— 如果 Tavily 后台消耗 +1,就是装好了。

**没装好?** 跳到 [故障排查](#故障排查--troubleshooting)。

---

## 安装流程 / Installation

### 0. 前置条件 / Prerequisites

| 项目 | 要求 |
|------|------|
| DeepSeek Harness | ≥ 0.4.0-rc.1(由 `engines.dsh: "^0.4.0-rc.1"` 声明并校验;0.4.0-rc.1 实测) |
| Node.js | ≥ 24.22.3 |
| pnpm | ≥ 9 |
| Tavily 账号 + API Key | 注册 [tavily.com](https://tavily.com/),免费层 1000 次/月,控制台拿 `tvly-...` 形式的 key |

### 1. 安装插件 / Install the plugin

三种方式任选:

#### 方式 A — 从 GitHub 安装(推荐 / Recommended)

发布到 GitHub 后:

```bash
cd ~/.dsh/profiles/web
pnpm add --save github:<your-org>/dsh-tavily-search-plugin
```

`pnpm add` 会把插件解压到 `~/.dsh/profiles/web/node_modules/dsh-tavily-search-plugin/`。

#### 方式 B — 从本地目录安装(开发 / Dev install)

```bash
cd ~/.dsh/profiles/web
pnpm add --save "file:/absolute/path/to/dsh-tavily-search-plugin"
# 或 pnpm add --save "link:/absolute/path/to/dsh-tavily-search-plugin"  # 软链,改源码即生效
```

> ⚠️ **`file:` 会复制,`link:` 是软链。** 开发期间务必用 `link:`,否则你改了源码 + rebuild,但 `~/.dsh/profiles/web/node_modules/...` 还是旧版本。详见 [故障排查](#node-模块解析陷阱file-复制-vs-link-软链)。

#### 方式 C — 手动放入 node_modules(无网络环境)

```bash
git clone https://github.com/<your-org>/dsh-tavily-search-plugin
cd dsh-tavily-search-plugin
pnpm install
pnpm build
mkdir -p ~/.dsh/profiles/web/node_modules/dsh-tavily-search-plugin
cp -r lib cordis.patch.yml package.json \
      ~/.dsh/profiles/web/node_modules/dsh-tavily-search-plugin/
```

#### 合并 cordis.patch.yml(仅 DSH < 0.1.1 需要)

DSH ≥ 0.1.1 的现代 loader 会自动把 `cordis.patch.yml` 合入 profile,见 [§ 官方推荐安装](#官方推荐安装--official-install-dsh--0111);**这段手动合并步骤只在 DSH < 0.1.1 适用**。

`dsh.bundle.patch` 字段仅在 `dsh.profile.bundles` 没列出来时不被 loader 读取。对于 DSH < 0.1.1(无 `dsh.profile.bundles`),需要手动把本插件的 patch 内容追加到:

```
~/.dsh/profiles/web/cordis.patch.yml
```

追加内容:

```yaml
- insert:
    - id: web-search-tavily
      name: dsh-tavily-search-plugin
- id: web
  config:
    searchProvider: tavily
    fetchProvider: http
```

**这两条必须都有**:
- `- insert:` 把插件挂上 cordis loader(没有这一条,host 半根本不会执行)。
- `- id: web config.searchProvider: tavily` 把 web seam 切到本 provider(没有这一条,DSH 会抛 `WEB_PROVIDER_AMBIGUOUS`,因为它不做静默回退)。
- `fetchProvider: http` **必须原样重述**:patch 层替换目标行的**整个** `config`,不做按键深合并。`@deepseek-ai/dsh-base` 里这一行是 `searchProvider: deepseek-official` + `fetchProvider: http`,只写 `searchProvider` 会把 `fetchProvider` 抹掉,`web_fetch` 就变成"未配置 provider"状态(靠"恰好只有一个可用 fetch 后端"的兜底规则侥幸工作,一旦出现第二个后端就抛 `WEB_PROVIDER_AMBIGUOUS`)。

### 2. 提供 Tavily API Key / Supply the Tavily API Key

三种方式任选,优先级递减:

#### A. 启动环境变量(推荐)

```bash
export TAVILY_API_KEY=tvly-XXXXXXXXXXXXXXXXXXXXXX
pnpm dsh web
```

DSH 启动时把这个变量注入 launch environment,插件通过 `launchEnvironmentOf(ctx).get('TAVILY_API_KEY')` 读取。

#### B. `cordis.patch.yml` 字面量

```yaml
- id: web-search-tavily
  config:
    apiKey: tvly-XXXXXXXXXXXXXXXXXXXXXX
```

`apiKey` 字段标了 `.role('secret')`,DSH 设置服务不会把它回传到前端响应里。**但会落到 git 历史**,生产环境慎用。

#### C. UI 卡片运行时写入

启动后,打开「设置 → 插件」→ Tavily,详情页直接就是表单体(无折叠头,无需展开),在 `API key` 那一栏输入新值并保存 —— 立即对下一次搜索生效,无需重启。

### 3. 重启 Harness / Restart the Harness

```bash
# 杀掉旧的 dsh web 进程,然后:
pnpm dsh web
```

> **关于 HMR**:`cordis.yml` / `package.json` 的修改不会通过 Vite HMR 自动应用 —— loader 是冷启动逻辑,必须重启。
>
> **而** UI 上编辑 `maxResults` / `baseURL` 等运行时配置,会在下一次 `web_search` 调用时立刻生效 —— provider 内部用 thunk 每次重新解析当前 section。

---

## 验证安装 / Verify the install

### 三条铁证(任一即说明接通了)

| # | 检查 | 怎么确认 |
|---|------|----------|
| 1 | **Tavily 后台消耗 +1** | 打开 [Tavily Dashboard](https://app.tavily.com/) → Usage,跑一次搜索后看计数 |
| 2 | **DevTools Network** | 看到 `POST https://api.tavily.com/search`,Authorization 是 `Bearer tvly-...` |
| 3 | **返回条数 = maxResults** | 默认 `include_answer: false`,输出就是 `Sources:` 列表,条数严格等于配置的 `maxResults` |

### 数量上限

返回结果数 ≤ `maxResults`(默认 7)。把卡片里改到 10,下一次搜索就拿 10 条以内。

### 时间新鲜度

默认**不限时间窗**(`topic: 'general'` + `days: 0`),任意时间的页面都会进。要限定时效,在卡片里设置「时间范围」或「回溯天数」。

### UI 卡片验证

打开「设置 → 插件」,应当看到一张新的 **Tavily** 行。进入它的详情页后**没有折叠头** —— 表单体直接铺开(标题/描述由 manager 详情页自己提供,列表行里另有 summary):

```
┌─ Tavily(Plugin Manager 详情页) ─────────────────┐
│ [API key      ]  ●●●●●●●●●●       [已配置]       │
│ 写入后仅存于 DSH 凭证域,不会随 settings 文档回传。 │
│                                                 │
│ [接口地址                                      ] │
│ [ https://api.tavily.com                       ] │
│ 默认 https://api.tavily.com,/search 由插件自动追加。│
│                                                 │
│ [每次搜索最多结果数                            ] │
│ [ 7                                            ] │
│ Tavily 每次搜索返回的结果数上限,默认 7。          │
│                                                 │
│                       [放弃]  [保存]              │
└─────────────────────────────────────────────────┘
```

API key 那一行的徽标是**三态**的,不是"配了/没配"两态:

- **已配置 / 未配置** —— 凭证域明确回答过才有这两种说法;
- **状态未知** —— 宿主还没回答、或这次读取失败(`ok: false` / 传输错误)时的说法。卡片不会把"没问到"讲成"未配置"(那会让你以为自己的 key 丢了);此时输入框仍可用,因为一次读不到并不能排除那次写入能成功。

凭证引用被别的层遮蔽时(`writable: false`,例如值来自启动环境 `env`、凭证文件 `file`),输入框会禁用,并在下面写明是**哪一层**在供值(`source` 层 id:启动环境 / 项目环境 / 用户环境 / 凭证文件,未知 id 原样列出)。要改这个 key 就去那一层改——凭证域会拒绝从这里写入,因为那样的写入会"表面成功"而解析仍返回遮蔽层的值。

---

## 配置项 / Configuration

### 完整字段表

| 字段 / Field | 类型 / Type | 默认 / Default | 说明 / Notes |
|--------------|-------------|----------------|--------------|
| `apiKey` | string | _(空)_ | 直接字面量,标 `.role('secret')`。**不要**写进 git。仅 YAML/环境配置可用(卡片不再编辑字面量);它作为轮询池的第一把,不是永久覆盖。 |
| `apiKeyEnv` | string | `TAVILY_API_KEY` | 单 key 时代的凭证引用名;`apiKeyEnvs` 为空时生效。卡片多 key 面板会把它作为首行展示。 |
| `apiKeyEnvs` | string[] | `[]` | **多 key 轮询列表**(引用名,非机密值)。非空时优先于 `apiKeyEnv`;每个名字必须是 POSIX 标识符且不重复。卡片可按行增删/改名;值通过凭证存储写入。 |
| `baseURL` | string | `https://api.tavily.com` | 端点。末尾的 `/search` 由插件自动追加,**不要带尾斜杠**。卡片可写。 |
| `maxResults` | number | `7` | 单次最多返回的搜索结果数(1–20,上限为 Tavily API 硬限制)。插件层硬封顶。卡片可写。 |
| `searchDepth` | `'basic'`\|`'advanced'`\|`'fast'`\|`'ultra-fast'` | `'advanced'` | Tavily 搜索深度。`advanced` 计 2 credit,其余计 1 credit。卡片可写(下拉)。 |
| `topic` | `'general'`\|`'news'`\|`'finance'` | `'general'` | Tavily 主题类别。`'general'` 通用/技术查询,`'news'` 实时新闻,`'finance'` 财经数据。卡片可写(下拉)。 |
| `days` | number | `0` | 仅返回最近 N 天的结果(`0` = 不限,默认)。仅 `topic: 'news'` 生效;**兼容旧配置的字段,`timeRange` 设置后优先**。卡片可写。 |
| `timeRange` | `'day'`\|`'week'`\|`'month'`\|`'year'`\|`'d'`\|`'w'`\|`'m'`\|`'y'` | _(空)_ | Tavily 现行时间窗形式。设置后优先于 `days`。卡片可写(下拉)。 |
| `startDate` | string | _(空)_ | 仅返回该日期(`YYYY-MM-DD`)之后发布/更新的结果。卡片可写。 |
| `endDate` | string | _(空)_ | 仅返回该日期(`YYYY-MM-DD`)之前发布/更新的结果。卡片可写。 |
| `includeDomains` | string[] | `[]` | 结果限定在这些域名(最多 300)。卡片可写(逗号分隔)。 |
| `excludeDomains` | string[] | `[]` | 从结果排除这些域名(最多 150)。卡片可写(逗号分隔)。 |
| `chunksPerSource` | number | `1` | 每个来源返回的内容块数(1–3,每块 ≤500 字符)。默认 `1` 让 snippet 更短更聚焦。卡片可写。 |
| `snippetMaxChars` | number | `600` | 单个来源 snippet 的字符上限(含末尾省略号,最小 16)。这是唯一防止整页摘录污染模型上下文的闸门,上下文预算不同就调它。卡片可写。 |
| `includeAnswer` | boolean | `false` | 让 Tavily 顺便返回一段自然语言 `answer`。**默认关**:那段 LLM 总结读起来像额外一条结果,易造成"8 条 vs 7 条"的混淆。要开启就在 `cordis.patch.yml` 写 `includeAnswer: true`。卡片未暴露。 |
| `toolsEnabled` | boolean | `true` | 三个原生工具的总开关。关闭后模型看不到 `tavily_*` 工具,`web_search` 不受影响。卡片可写(开关)。 |
| `extractDepth` | `'basic'`\|`'advanced'` | `'basic'` | `tavily_extract` 与 `tavily_crawl` 的提取深度。`advanced` 额外读取表格/嵌入内容,计双倍 credits。卡片可写(下拉)。 |
| `extractFormat` | `'markdown'`\|`'text'` | `'markdown'` | 提取内容的格式。卡片可写(下拉)。 |
| `timeoutSeconds` | number | `120` | 单次工具调用的本地墙钟预算(5–300 秒)。超时抛 `TAVILY_TIMEOUT`。卡片可写。 |
| `contentMaxChars` | number | `20000` | extract / crawl 单页内容上限(≥1000 字符,含省略号);超出在结果里标 `truncated`。卡片可写。 |
| `crawlLimit` | number | `20` | 单次 `tavily_crawl` 最多处理的页面数(1–100)。credits 按页消耗。卡片可写。 |
| `crawlMaxDepth` | number | `2` | crawl / map 从种子 URL 向外跟随的层数(1–5)。卡片可写。 |
| `crawlMaxBreadth` | number | `20` | crawl / map 每层最多跟随的链接数(1–500)。卡片可写。 |
| `mapLimit` | number | `50` | 单次 `tavily_map` 最多处理的 URL 数(1–500)。卡片可写。 |

### 三种注入方式(从高到低优先级)

1. **`cordis.patch.yml` / `cordis.yml` 的 `- id: web-search-tavily config:` 块** —— 冷启动生效
2. **启动环境变量 `TAVILY_API_KEY`** —— 冷启动生效,只覆盖 `apiKeyEnv`
3. **UI 卡片编辑** —— 运行时即时生效,无需重启

多 key 时,`apiKeyEnvs` 里的每个引用都按上述顺序解析(凭证存储优先,其次启动环境);卡片写入的是凭证存储,配置里只出现引用名。

### 进阶示例:在 `cordis.patch.yml` 里覆盖所有字段

```yaml
- id: web-search-tavily
  config:
    apiKey: tvly-XXXXXXXXXXXXXXXXXXXXXX        # 仅限受控环境
    apiKeyEnv: MY_TAVILY_KEY                    # 用其他环境变量名
    baseURL: https://tavily-proxy.internal      # 自托管代理
    maxResults: 10
    searchDepth: advanced                       # basic|advanced|fast|ultra-fast
    topic: finance                              # general|news|finance
    timeRange: week                             # day|week|month|year;优先于 days
    # days: 0                                   # 旧版时间窗字段,timeRange 设置后忽略
    startDate: '2026-01-01'                     # 仅返回该日期之后
    endDate: '2026-12-31'                       # 仅返回该日期之前
    includeDomains: [news.site.org, example.com]
    excludeDomains: [spam.example]
    chunksPerSource: 2                          # 1–3
    includeAnswer: false                         # 默认关;要自然语言总结改 true
```

---

## 三个原生工具 / Native tools

除搜索 provider 之外,本插件通过 `ctx.tools` 注册三个工具(`defineTool`),模型可直接调用。每个工具都带一张对话卡片(标题、摘要、可展开的输出),卡片在 `tool.call.toolview` 插槽里按 wire 名注册。

| 工具 | 作用 | 关键参数 | 计费 |
|------|------|----------|------|
| `tavily_extract` | 批量提取指定 URL 的正文(JS 重页面友好),逐条报告失败 | `urls`(1–20,必填)、`query`(相关片段重排)、`depth`、`format` | 每 5 个 URL 约 1 credit;`advanced` 加倍 |
| `tavily_map` | 列出站点暴露的 URL(不取正文) | `url`(必填)、`instructions`、`maxDepth`、`limit` | 每 10 页约 1 credit;带 `instructions` 加倍 |
| `tavily_crawl` | 从根 URL 爬取并提取页面 | `url`(必填)、`instructions`、`maxDepth`、`limit` | 每页计费,**默认页数预算 20**,建议先 `map` |

**验证**:在 WebUI 里让模型执行例如"用 tavily_extract 提取 https://example.com 的正文",会话中应出现对应卡片;或直接看宿主日志与 `tool/call` 事件。三个工具都遵守 `exec.signal`(取消即中止)、只在本地校验参数,失败以带 `TAVILY_*` 稳定 code 的 `HarnessError` 返回。

**配置项**:`toolsEnabled`(总开关)、`extractDepth`、`extractFormat`、`timeoutSeconds`、`contentMaxChars`、`crawlLimit`、`crawlMaxDepth`、`crawlMaxBreadth`、`mapLimit` —— 全部是 volatile 字段,卡片里改完对**下一次调用**生效,无需重启。

---

## 进阶用法 / Advanced Usage

### 多 API key 轮询 / Multiple keys

Tavily 的免费额度按 key 计算,所以把多把 key 配进来可以叠加额度。插件用一个进程内的轮询池调度,搜索与三个原生工具共用:

```yaml
- id: web-search-tavily
  config:
    apiKeyEnvs:
      - TAVILY_API_KEY
      - TAVILY_API_KEY_2
```

值仍然只存在凭证存储或启动环境里(推荐在卡片里按行填写,或写进 `~/.dsh/.credentials.yaml` 的 `refs:`)。调度规则:

- **每次调用换下一把**(round-robin),让多把 key 的消耗大致均匀;
- 某把 key 返回 **401 / 429 / 432 / 433** 时,同一次调用内自动换下一把重试(401 key 无效、429 限流、432 Plan/Key 额度用尽、433 PayGo 额度用尽;被拒绝的请求不消耗额度);**403 不换**——Tavily 的 403 表示 URL 不受支持,是请求本身的问题,换哪把 key 都一样;400 与 5xx 同理;
- 全部 key 都失败时,错误信息会说明尝试了几把以及最后一条上游消息;
- 轮询游标只在进程内,重启从第一把开始;凭证值每次调用重新解析,所以外部轮换 key 无需重启;
- 卡片里**删除一行**只是把该引用从列表移除,不会删除凭证存储里的值(避免误删);要彻底清除请在凭证文件里删除对应条目。



### 自托管 Tavily 兼容代理

Tavily API 兼容 OpenAI function calling 风格,一些开源项目(比如 [tavily-mock](https://github.com))实现了兼容端点。把它指向你的代理:

```yaml
- id: web-search-tavily
  config:
    baseURL: http://localhost:8787
```

注意:插件硬编码了 `/search` 路径和 `Authorization: Bearer` 头,所以代理必须遵循 Tavily 的 `/search` endpoint 契约。

### 调试:看 Tavily 实际收到的请求

```bash
# 1. 启动 DSH(默认日志输出)
pnpm dsh web

# 2. 浏览器打开 DSH,DevTools → Network,过滤器打 "tavily"

# 3. 触发一次搜索,点开请求看:
#    Payload:
#    {
#      "query": "...",
#      "topic": "general",
#      "search_depth": "advanced",
#      "max_results": 7,
#      "chunks_per_source": 1,
#      "include_answer": false,
#      "include_raw_content": false,
#      "include_images": false
#    }
```

### 切换回 DeepSeek 自带搜索

把 `cordis.patch.yml` 里 `- id: web config.searchProvider: tavily` 改成 `searchProvider: deepseek`(或 DSH 默认的 id),然后重启。**插件本身不需要卸**,它会继续注册但不被选中。

完全卸载见 [卸载](#卸载--uninstall)。

---

## 工作原理 / How it works

### 整体架构

```
                    ┌─────────────────────────────────────────┐
                    │          DeepSeek Harness               │
                    │                                         │
   DSH chat  ─────► │   web_search tool                       │
                    │      └─► ctx.web.search()               │
                    │             └─► resolveProvider()       │
                    │                    ├─ DeepSeek (内置)     │
   install  ──────► │                    └─ Tavily ◄──────────┼──── ┌──────────────────┐
                    │                         (本插件)         │     │ dsh-tavily-      │
                    │                              │           │     │  search-plugin   │
                    │                              ▼           │     │                  │
                    │                     TavilySearchProvider │     │  src/index.ts    │
                    │                         .search()        │     │   │              │
                    │                              │           │     │   ├─ register   │
                    │                              ▼           │     │   │  provider   │
                    │                     POST api.tavily.com  │     │   │              │
                    │                              │           │     │   └─ install   │
                    │                              │           │     │      settings   │
                    │                              ▼           │     │      section    │
                    │                     { results, answer } │     │                  │
                    │                              │           │     │  src/client/    │
                    │                              ▼           │     │   │              │
                    │              ┌─────────────┴────────┐    │     │   └─ inject    │
                    │              │                      │    │     │      settings   │
                    │              ▼                      ▼    │     │      card       │
                    │       模型引用 answer        模型选 links │     └──────────────────┘
                    └─────────────────────────────────────────┘
```

### 双面插件机制

DSH 的插件系统允许一个 npm 包同时承担 Host 与 Client 两种角色。**0.2.0 起本插件只交付 Host 半**:

| 角色 | 入口 | 加载时机 | 作用 | 本仓库状态 |
|------|------|----------|------|-----------|
| **Host 半** | `lib/index.js` 导出 `apply(ctx, config)` | DSH 启动时由 `cordis loader` 加载 | 注册 provider;每次搜索读 volatile 引用 | ✅ 使用中 |
| **Client 半** | `lib/client.js`(`window.__ModuleLoader__.load`) | 浏览器加载客户端模块时 | 向 `plugins.item`(Plugin Manager)注册配置页 —— 0.2.2 起唯一入口,旧设置区 `settings.plugins.tab` 不再注册 | ✅ 使用中 |

配置的读写由 DSH 自己完成:0.2.0 的 `SettingsForms` 从本插件的 `Config` schema 生成本条目的表单(只有 `.volatile()` 字段进入表单),提交后 loader 原地更新 volatile 引用并发 `loader/volatile-update` —— **不重挂插件**,host 半每次搜索直接读这些引用。

### Host 半(`src/index.ts`)

```ts
// 默认值写在 schema 里(官方约定):表单、用户层与请求体都从同一份
// schema 解析结果取值,不存在第二份默认值。
export const Config: z<Config> = z.object({
  maxResults: z.number().step(1).min(1).max(20).default(TAVILY_DEFAULT_MAX_RESULTS),
  // …其余字段同理
})

export function apply(ctx: Context, config: Config): void {
  // 0.2.0:表单由 DSH 从上面的 schema 自动派生,插件不再安装 settings 节,
  // 也没有 setSource/validate 钩子。配置改动 → profile patch 文档 →
  // DSH 重放配置 → 本函数以新 config 再跑一次,所以这里直接用激活时的
  // config 即可,不需要每次搜索去读某个"节"。
  // schema 表达不了的约束改为在激活时拒绝(fail loudly),而不是留到搜索时才炸。
  validateSection(config)

  // 注册 provider 到 web seam
  ctx.web.registerSearchProvider(
    new TavilySearchProvider(() => resolveOptions(ctx, config))
  )
}
```

每次 `web_search` 调用时:

1. **`Math.min(requested, options.maxResults)`** 做硬封顶 —— 工具层可以要求少,但不能超过配置上限。
2. **解析 API Key**(优先级:literal → credentials.resolve(env) → 环境变量)。
3. **POST 到 Tavily**:
   ```http
   POST {baseURL}/search
   Authorization: Bearer <key>
   {
     "query": request.query,
     "topic": options.topic,             // 'general'
     "search_depth": options.searchDepth, // 'advanced'
     "max_results": maxResults,          // 7
     "chunks_per_source": options.chunksPerSource, // 1
     "include_answer": options.includeAnswer, // false
     ...
   }
   ```
4. **解析响应**:`payload.answer` → `content`(模型引用的自然语言总结),`payload.results[]` → 标准化为 `{url, title, snippet}`;无 URL 的结果直接丢弃(seam 契约要求 source 必有 URL),`snippet` 按 `snippetMaxChars`(默认 600 字)截断防污染上下文。
5. **错误映射**:HTTP 非 2xx → `WEB_PROVIDER_ERROR`,abort → `WEB_ABORTED`,未配 key → `WEB_PROVIDER_ERROR` with detail。

### Client 半(`src/client/`) —— ✅ 已按 0.2.2 单槽适配

> 下面这段代码已从 0.1.x 的 `settingsScope` + `settings.plugin.item` 移植到 0.2.0 的 `ctx.configForms`,并在 0.2.2 收敛为**单槽注册**:模型在 `card-model.ts`,`configForms.get(条目id)` 提供 `getSnapshot/subscribe/set/unset`(与旧 scope 同形),文案在 `locales.ts`(经 `ctx.locale` 取词)。

```ts
// src/client/index.ts
export const inject = ['slots', 'locale', 'configForms', 'remote', 'remote:credentials'] // DSH 0.4.0: associated key 用 `:`

export function apply(ctx: ClientContext): void {
  injectStyles()                            // 注入主题化的 .dstav-* CSS
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'tavily: dictionaries')
  registerConfigCard(ctx)                   // 注册配置页(仅 Plugin Manager 的 plugins.item)
}

// src/client/config-card.ts —— 同一个组件渲染 summary 行与完整面板,表单按 profile 条目 id 取:
const form = new CardForm(ctx.configForms.get(ENTRY_ID), ctx.get('remote'))
ctx.effect(() => ctx.configForms.whileServed([ENTRY_ID], () => {
  // 0.2.2 起只注册 Plugin Manager 的 plugins.item:manager 详情页自己提供标题/描述,
  // `view` 由宿主传(列表行 'summary'、详情页 'page'),inject face 不声明它。
  // 旧设置区 settings.plugins.tab 不再注册 —— 那里由 0.2.2 的只读 inventory 接管。
  ctx.slots.inject('plugins.item', () => ctx.slots.register(
    { name: 'plugins.item', id: ENTRY_ID, order: 40, label: () => t('title'),
      locale: NS, inject: () => ({ card: form, t }) },
    ConfigCard,
  ))
}), 'tavily: config page')
```

`view: 'page'` 的面板**直接渲染表单体**(只读说明、KeyField、全部 FieldRow、footer),没有折叠头/展开步骤 —— 0.2.0 时代那个带 chevron 与"未保存"徽标的可折叠头部已随双槽入口一起删除。

`client.js` bundle 的构建特殊性:

- **externals 只有 `react`** —— 浏览器只需要 React 本身,其他都内联。
- **所有 `@deepseek-ai/*` 类型声明、React 组件依赖** 通过 `noExternal` 内联到 bundle。
- **CJS 输出 + `__ModuleLoader__.load` 握手协议** —— 顶层 banner 注入 `window.__ModuleLoader__.load({id, factory: (require) => {...}})`,factory 内调 `apply(ctx)`。
- **典型大小**:63.4 KB(gzip 20.2 KB;含 en/zh 双语文案表)。

### 不修改 DSH 的关键

| 风险点 | 怎么避开的 |
|--------|-----------|
| `ui-settings-plugins` 内部组件变了 → 卡片崩 | 卡片 UI 是手写的最小复刻,**不 import** `@deepseek-ai/dsh-client-ui-settings-plugins` 任何模块 |
| 客户端 host API 变了 | 卡片只用 DSH 公共包暴露的服务(`ctx.slots` / `ctx.locale` / `ctx.configForms` / `ctx.remote`),并统一经自建最小接口面 `src/client/types.ts` 引用;不 import 任何 `@deepseek-ai/dsh-client-*` 包 |
| Vite manifest hash 变了 | client bundle 是独立 CJS,不走 Vite 解析 |
| DSH 重命名 / 移除 namespace | settings namespace 用插件名 + 命名空间前缀(`web-search-tavily`),DSH 0.1.0-rc.8+ 开放所有 namespace 到 UI |
| monorepo purity gate | client bundle 的所有 DSH 内部依赖全部 `noExternal` 内联,独立构建通过 |

---

## 常见问题 / FAQ

### Q:为什么不用内置的 DeepSeek 搜索?
A:Tavily 有三件事是 DeepSeek 自带搜索做不到的:
1. **`include_answer`** —— Tavily 直接给模型一段自然语言总结,不用模型自己再读 7 个网页拼接。
2. **时间过滤** —— `timeRange` / `startDate` / `endDate` 可按需限定时间窗;默认不限,搜技术资料不会被"最近 7 天"误过滤。
3. **成本可控** —— 免费层 1000 次/月,适合日常开发;超出按 $0.008/次,可预测。

### Q:能用其他搜索服务(Exa / SerpAPI / Brave)吗?
A:可以,照着 `src/index.ts` 写一个新的 `XxxSearchProvider` 注册到 `ctx.web.registerSearchProvider(...)` 即可。`id` 不要和 `tavily` 撞就行。本仓库专注于 Tavily,不做多后端。

### Q:卡片和 DSH 内置的 WebSearchCard 长一样吗?
A:基本字段(API key + endpoint + 结果上限)与内置卡片一致;在此之上新增了下拉/输入项覆盖 Tavily 的完整可调面:`searchDepth` / `topic` / `timeRange` / `days` / `startDate` / `endDate` / `chunksPerSource` / `includeDomains` / `excludeDomains`。唯一未暴露的是 `includeAnswer`(保持 YAML-only),要开启自然语言总结就在 `cordis.patch.yml` 写 `includeAnswer: true`。

### Q:DSH 升级后卡片会不会消失?
A:不会。本插件的所有 UI 代码都自己带,不依赖 DSH `ui-settings-plugins` 包内部的组件。DSH 升级只要不破坏 `@deepseek-ai/cordis` 的 `ctx.slots` 接口,卡片就还在。

### Q:`dsh.bundle.patch` 字段不是会让 cordis.patch.yml 自动合入吗?
A:**DSH ≥ 0.1.1 会**,只要插件名出现在 `~/.dsh/profiles/web/package.json` 的 `dsh.profile.bundles` 数组里 —— `prepareProfile(...)` 会按顺序读取每个 bundle 的 `cordis.patch.yml` 并合入 profile 的 `cordis.yml`。所以官方推荐路径是 [§ 官方推荐安装](#官方推荐安装--official-install-dsh--0111),不需要手动 patch 合并。

**DSH < 0.1.1 不会自动合入** —— 那时还没有 `dsh.profile.bundles`,外部插件通过 `pnpm add` 装进 profile 后,DSH 不会读插件自带的 `cordis.patch.yml`,必须手动把 patch 内容追加到 `~/.dsh/profiles/web/cordis.patch.yml`。这是已知 footgun,见 [§ 安装流程 / Installation](#安装流程--installation) 与 [故障排查](#搜索走了-deepseek-而不是-tavily)。

### Q:可以用本插件的 host 半但用自己写的 UI 卡片吗?
A:可以,host 半 (`src/index.ts` → `lib/index.js`) 完全独立。0.2.0 的配置读取走 `ctx.configForms.get(条目id)`(`web-search-tavily` 就是条目 id),`getSnapshot/subscribe/set/unset` 与旧 scope 同形,所以任何 client 半插件都能拿同一份表单读写它;条目 id 必须与 profile 里那一行的 id 一致。

### Q:`maxResults` 卡片写 10,Tavily 会扣几次配额?
A:**一次**。`max_results` 是单次请求里的结果数,Tavily 按 **search 调用次数**计费,不是按返回的结果数。所以 `maxResults: 20` 和 `maxResults: 3` 在配额消耗上没区别。

---

## 故障排查 / Troubleshooting

### 卡片没有出现在「插件」页

按顺序检查:

1. **包是否真的装上了**?
   ```bash
   cat ~/.dsh/profiles/web/package.json | grep dsh-tavily-search-plugin
   # 应该看到 "dsh-tavily-search-plugin": "..." 或 "link:..."
   ```

2. **`lib/` 构建产物是否存在**?
   ```bash
   ls ~/.dsh/profiles/web/node_modules/dsh-tavily-search-plugin/lib/
   # 应该看到 index.js + client.js + index.d.ts
   # 如果只有 src/ 没有 lib/,说明安装时没跑 prepare 钩子
   ```
   修法:
   ```bash
   cd dsh-tavily-search-plugin && pnpm build
   cp -r lib/ ~/.dsh/profiles/web/node_modules/dsh-tavily-search-plugin/
   ```

3. **Node 模块解析陷阱:`file:` 复制 vs `link:` 软链**
   - **症状**: `pnpm dsh web` 启动不报错,Tavily 后台有消耗,但「设置 → 插件」里没有 Tavily 卡片。
   - **原因**: `pnpm add file:/path` 把包**复制**到 `web/node_modules/...`;你后续修改源码 + rebuild,副本不会同步 —— 包括 `package.json` 的 `dsh.client` 字段(老副本没有这个字段,导致 client 半被跳过)。
   - **修法 1(开发期推荐)**:用 `link:` 创建软链:
     ```bash
     dsh plugin --profile web remove dsh-tavily-search-plugin
     cd ~/.dsh/profiles/web
     pnpm add --save "link:/absolute/path/to/dsh-tavily-search-plugin"
     ```
   - **修法 2(临时绕过)**:删掉 web/node_modules 副本,让 Node 走 fallback symlink:
     ```bash
     rm -rf ~/.dsh/profiles/web/node_modules/dsh-tavily-search-plugin
     ```
     (每次 `pnpm install` 都会复发。)

4. **`dsh.client` 字段**:插件的 `package.json` 必须有:
   ```json
   "dsh": {
     "client": { "platform": "web", "inject": ["slots"] }
   }
   ```
   老版本(0.1.x)的副本没有这个字段,会跳过 client 加载。

### 启动时报 `WEB_SETTINGS_NAMESPACES not found` / namespace 被隐藏

- **DSH ≥ 0.1.0-rc.8** 已经开放所有 settings namespace 到 UI,**不需要**任何 host 端修改。
- **DSH 0.1.0-rc.5 ~ 0.1.0-rc.7** 仍然有 `WEB_SETTINGS_NAMESPACES` 白名单。你需要在 DSH 仓库的 `packages/host/apiproxy/src/api-proxy.ts` 里:
  ```ts
  const WEB_SETTINGS_NAMESPACES = [
    'agent-loop', 'shell', 'locale', 'permission', 'ui-conversation', 'ui-theme', 'web-search-deepseek',
    'web-search-tavily',  // ← 加上这一行
  ] as const
  ```
  改完后重建 host 包并重启 DSH:
  ```bash
  pnpm --filter @deepseek-ai/dsh-host-apiproxy build
  pnpm dsh web
  ```

### 设置里看不到 Tavily 的配置页

按顺序检查(0.2.2 下最常见的四个成因):

1. **`Config` 字段有没有 `.volatile()`?** DSH 只把 volatile 字段投影成表单;一个都没有 → 该条目**没有表单** → 命名空间不进入浏览器的共享镜像 → `configForms.whileServed(...)` 永不成立 → 标签根本不会注册。本插件 16 个字段全是 `.volatile()`(见 `src/index.ts`)。
2. **条目被服务了吗?** 插件必须出现在 profile 的 `dsh.profile.bundles` 里;客户端半还要求 `package.json` 声明 `dsh.client`。
   ```bash
   grep -A6 '"bundles"' ~/.dsh/profiles/web/package.json
   ```
3. **找对地方了吗?** 0.2.2 起配置页**只在 Plugin Manager**(「设置 → 插件」→ Tavily → 详情页,直接就是表单体)。旧设置区(「设置 → 内置插件」,`settings.plugins.tab`)由只读 inventory 接管,本插件按规范**不再向它注册** —— 那里看不到 Tavily 配置页是**预期行为**,不是故障;0.2.0 ~ 0.2.1 时代该区曾是入口。
4. **客户端服务齐了吗?** 客户端半的 `inject` 必须包含 `slots`/`locale`/`configForms`/`remote`/`remote.credentials`;缺任何一个(例如 profile 没挂设置界面)会让整个客户端 fiber 静默 PENDING,页面上什么都不显示。

### 配置页能打开,但改了不生效

1. **是 `.get()` 现读,还是激活时快照?** volatile 引用由 loader **原地更新**,`apply` **不会**重跑 —— 每次操作都要 `readConfig(config)` 重新 `.get()`,缓存住的值永远是旧的。
2. **保存报错了吗?** 写入是 revision fenced 的:并发改动会让本次保存被拒(卡片会显示"保存未全部生效"并保留草稿),重新保存即可。
3. **是不是只改了 YAML?** 手改 `cordis.patch.yml` 需要重启进程;界面里保存才是即时的。

### 搜索走了 DeepSeek 而不是 Tavily

按顺序检查:

1. **`searchProvider` 真的设上了吗?**
   ```bash
   grep -A2 "id: web$" ~/.dsh/profiles/web/cordis.yml
   # 应该看到 searchProvider: tavily,且 fetchProvider: http 仍在
   ```
   如果是通过 `dsh plugin add` 或 `pnpm add` 装的外部插件,需要**手动**把本插件 `cordis.patch.yml` 的内容合入 —— 参见 §安装 / 合并 cordis.patch.yml。

2. **DevTools Network 看实际 URL**
   - 看到 `POST https://api.tavily.com/search` → 没问题
   - 看到 `https://api.deepseek.com/...` → 没切到 Tavily,回到第 1 步

3. **cordis patch 的 `config` 字段是整体替换**
   ```yaml
   - id: web
     config:                    # ← 整体替换,不要在已有的 web 节点下追加
       searchProvider: tavily
       fetchProvider: http      # ← base 层原有的键必须一起写回来,否则被清掉
   ```
   `@deepseek-ai/dsh-base` 的 `web` 行带 `searchProvider` + `fetchProvider`;只写 `searchProvider` 会把 `fetchProvider` 一并清掉,`web_fetch` 随即失去配置的 provider。任何一个要保留的键,值都必须在同一块里重述。

### 报错 `WEB_PROVIDER_CONFIGURED_MISSING`

插件没成功注册。检查:

```bash
pnpm ls --filter web dsh-tavily-search-plugin
# 应该能解析到一个版本号 + 路径

ls ~/.dsh/profiles/web/node_modules/dsh-tavily-search-plugin/lib/index.js
# 文件应当存在
```

如果是 symlink,把 symlink 替换成真实路径再确认。

### 报错 `WEB_PROVIDER_CONFIGURED_UNAVAILABLE`

插件注册了,但 `available()` 返回 false。最常见原因:

- **API Key 没配**(检查 env / UI / patch)。
- **`baseURL` 不是合法 URL** —— 比如写成了 `https://api.tavily.com/` 带尾斜杠,`/search` 会被拼成 `//search` 触发 Tavily 404。

### 报错 `Tavily API error (HTTP 401)`

API Key 不正确或已过期。在 [Tavily Dashboard](https://app.tavily.com/) 重新生成。

### 报错 `Tavily API error (HTTP 432)` / 其他 4xx

`HTTP 432` 是 Tavily 的「超出配额」信号。免费层 1000 次/月到顶了,在 Dashboard 升级或等下个月。

### 改完 `cordis.yml` 后没生效

DSH 的 loader 只在启动时跑,必须**重启 harness**。`package.json` 改动也要 `pnpm install` 再重启。

### 改完 `lib/client.js` 后浏览器没更新

客户端 bundle 有 content-hash 缓存,需要硬刷新:

- macOS: `⌘ + Shift + R`
- Windows / Linux: `Ctrl + Shift + R`

开发期可以在 `~/.dsh/profiles/web/cordis.yml` 里把缓存关掉(DSH 的 `web.cache` 字段),或者改完直接 `rm -rf ~/.dsh/profiles/web/.cache`。

---

## 卸载 / Uninstall

```bash
# 1. 移除插件
dsh plugin --profile web remove dsh-tavily-search-plugin
# 或: pnpm remove --filter web dsh-tavily-search-plugin

# 2. 从 ~/.dsh/profiles/web/cordis.patch.yml 删掉手动合入的两段:
#    - insert:
#        - id: web-search-tavily
#          name: dsh-tavily-search-plugin
#    - id: web
#      config:
#        searchProvider: tavily
#        fetchProvider: http

# 3. 重启 DSH
pnpm dsh web
```

DSH 会回到使用内置 DeepSeek 搜索的状态。**不会**留下任何残留。

---

## 开发与本地构建 / Development

### 仓库结构

```
dsh-tavily-search-plugin/
├── package.json             # 双面声明:exports["./client"], dsh.client, peer deps
├── cordis.patch.yml         # 用户 profile 需要手动合入的 patch
├── tsdown.config.ts         # 双构建:lib (ESM Node) + client (CJS 浏览器)
├── tsconfig.json            # 严格类型检查
├── src/
│   ├── shared.ts            # ── 双半共享 ──
│   │                         #   词汇表、工具 wire 名、上限与默认值(纯数据,双端打包)
│   ├── tavily-client.ts      # 工具侧 HTTP 传输:带凭证解析、本地超时、重定向拒绝与 TAVILY_* 错误码
│   ├── tools/
│   │   ├── extract.ts        #   tavily_extract:body 构造 / 响应映射 / render / 卡片元数据
│   │   ├── map.ts            #   tavily_map:同上
│   │   └── crawl.ts          #   tavily_crawl:同上
│   ├── index.ts             # ── HOST 半 ──
│   │                         #   apply(ctx, config) → ctx.web.registerSearchProvider(...)
│   │                         #              + validateSection(config) + registerSearchProvider(...)
│   └── client/              # ── CLIENT 半 ──
│       ├── index.ts         #   apply(ctx) → 注册 en/zh 字典 + 注入样式 + 注册卡片(inject 五个服务)
│       ├── config-card.ts   #   视图:渲染卡片、转发事件(不含模型逻辑;文案一律 t(key) 取词)
│       ├── card-model.ts    #   模型:字段表(只存文案 key)、草稿规则、staged 写入器(无 React,可被测试驱动)
│       ├── locales.ts       #   字典:en/zh 扁平 key → 文案,经 ctx.locale 注册
│       ├── tool-views.ts    #   三个工具的对话卡片(tool.call.toolview 按 wire 名注册)
│       ├── translate.ts     #   ctx.locale 绑定 + {name} 插值兜底(配置页与工具卡共用)
│       ├── types.ts         #   ctx.slots / ctx.configForms / ctx.locale / ctx.remote 最小类型面
│       └── styles.ts        #   一次性 CSS 注入(按模块 id 认领标签 + DOM 守卫)
├── scripts/
│   ├── smoke-test.mjs       # 无宿主冒烟测试(`pnpm test`;`--live` 加打一次真实请求)
│   └── client-render-test.mjs # 视图层渲染回归(stub React + stub cordis,渲染 lib/client.js)
└── lib/                     # 构建产物 (gitignored)
    ├── index.js             #   Cordis 加载器 import 的 host 半
    ├── index.d.ts           #   host 半的类型导出
    ├── card-model.js        #   卡片模型的 ESM 产物(供 smoke test 在 Node 里驱动)
    └── client.js            #   __ModuleLoader__.load 加载的 browser bundle
```

### 本地构建

```bash
# 1. 安装依赖
cd dsh-tavily-search-plugin
pnpm install

# 2. 类型检查 + 构建
pnpm typecheck
pnpm build       # 等价于 tsdown,产出 lib/index.js + lib/client.js

# 3. 装到 DSH profile(link: 软链,改源码即时生效,只需重启 DSH)
cd ~/.dsh/profiles/web
pnpm add --save "link:/absolute/path/to/dsh-tavily-search-plugin"

# 4. 合并 cordis.patch.yml(见 §安装 / 合并 cordis.patch.yml)

# 5. 重启 DSH
pnpm dsh web     # 在 DSH 仓库根目录
```

### 修改后的迭代流程

```bash
# 改 src/
vim src/index.ts        # 或 src/client/config-card.ts
pnpm build              # 重新构建

# 如果是 host 半改动 → 重启 DSH
# 如果只是 client 半改动 → 浏览器硬刷新就够了

# 排查:插件加载失败会直接在 dsh 的 stdout 报出来(配置非法、模块解析失败都会)
#   failed to apply loader entry web-search-tavily (dsh-tavily-search-plugin): invalid config: ...
dsh --profile web --dump-config | grep -A3 'id: web-search-tavily'
```

### 测试

```bash
pnpm test          # 构建 + 无宿主冒烟测试 + 视图层渲染回归(纯逻辑,不联网)
TAVILY_API_KEY=tvly-... node scripts/smoke-test.mjs --live   # 额外打一次真实请求(消耗 1 credit)
```

冒烟测试直接 import 构建产物(`lib/index.js` + `lib/card-model.js`),钉住这些不变式(共 **536 条断言**,`--live` 时为 543 条):

- **宿主半**:schema 默认值与约束、section→provider 投影、请求体规则(结果数封顶 / `timeRange`
  优先于 `days` / 空域名列表不发)、响应归一化(无 URL 的结果丢弃 / snippet 按 `snippetMaxChars`
  截断 / `answer` 加标签)、`validateSection` 的写入期拒绝;以及三个原生工具的 body 构造、响应
  映射与截断、参数校验(`ToolArgsError`)、`render` 只产出一个 text block、`presentationMeta`
  可 JSON 序列化、schema 经 `projectToolSchema` 的模型可见投影;以及多 key:配置校验、轮询顺序/去重、
  `withKeyRotation` 的四类分支、provider 在 401/403/429 时换 key、全失败错误文案、搜索与工具共享轮询池。
- **卡片模型**:字段表与宿主 schema/词汇表一致、草稿校验与强转、以及用 stub 服务驱动的写入器 ——
  含「凭证域必须用位置参数调用 `remote.credentials`」「非法草稿整批拒绝(设置与凭证都不写)」
  「宿主接受但未落盘要判失败」「保存期间的新编辑不被吞掉」「并发保存只跑一次」「dispose 释放
  scope 与 remote 订阅」这些回归用例,以及凭证三态 —— 「未应答/问不到 → `unknown`,不冒充
  '未配置'」「reject 与 `ok: false` 都保留上次已知值」「应答省略 `source` 要清掉旧层」
  「同值应答不重复 publish」「写入被拒不改动读取状态」。
- **卡片视图**（`scripts/client-render-test.mjs`,**253 条断言**）:用 stub React + stub cordis 服务在 Node 里渲染
  `lib/client.js` —— 配置面含「单槽注册:只注册 `plugins.item`,`settings.plugins.tab` 零注册」
  「label thunk 经 locale 解析」「owner 的 `form` prop 不能顶掉注入的控制器(`card`)」「`view: 'page'`
  直接渲染表单体(无 `.dstav-header`/`aria-expanded`/chevron)」「21 个字段的 label↔控件配对」
  「新工具字段的下拉选项/上下限与宿主 schema 一致」「未应答时徽标/summary 说'状态未知'而非'未配置'」
  「只读解释写明来源层并接进 `aria-describedby`(en/zh 都走 locale)」;**工具卡**含「三份 keyed
  注册的 key 就是三个 wire 名」「preparing / start / result 三阶段文案与 `aria-expanded`」「点击展开
  渲染 `.dstav-tool-body`」「`meta` 计数(extract 成功/失败、map 链接数、crawl 页数+truncated)」
  「`isError` + code → 失败徽标」「无 `useDisclosure` 时回退本地 state」「en 无中文泄漏」,
  以及 `summarize`/`detailsText` 的阶段回退、meta 缺失/错类型、6000 字符截断等纯函数探针;
  **多 key 面板**含「老配置渲染为 1 行」「`apiKeyEnvs` 顺序 → 行顺序」「Add 自动命名 `_2`/`_3`」
  「改名保值、删除不删凭证」「非法/重复引用名整批拒绝」「保存先写 `apiKeyEnvs` 再逐行写凭证」
  「删空走 `unset` 并回退单行」「130 行按 64/64/2 批读」「多行只读只遮蔽对应行」等回归。

纯逻辑都以具名导出留出了边界:加断言既不需要起 DSH,也不需要浏览器;视图层断言只需要构建产物。

### 构建注意事项 / Build caveats

踩过两次坑,记录下来省新人再走一遍:

- **`pnpm prepare` 会自动跑 `tsdown`** —— `package.json` 里 `"prepare": "tsdown"` 触发时机是 `pnpm install` / `pnpm add` 之后。所以从 GitHub 安装(方式 1)不需要手动 `pnpm build`,装完 `lib/` 就已经在包里了。本地开发时改完 `src/` 还是要手动 `pnpm build`。

- **TypeScript 5.4 不识别 `target: ES2024` / `lib: ['ES2024']`** —— `peerDependencies` 锁的是 `^5.4.0`,该版本只到 `ES2023` / `ESNext`。如果 `tsconfig.json` 写了 `ES2024`,TS 会**静默丢弃** lib 选项,导致 `tsdown` 的 dts 插件报:
  ```
  error TS4033: Property 'resolveApiKey' of exported interface has or is using
                private name 'Promise'.
  error TS4055: ...
  ```
  解决方式:**根 `tsconfig.json` 维持 `ES2024`/`DOM`(给 IDE 用),另起一个 `tsconfig.dts.json`** 只用于 dts emit:
  ```jsonc
  // tsconfig.dts.json
  {
    "extends": "./tsconfig.json",
    "compilerOptions": {
      "target": "ESNext",
      "module": "ESNext",
      "lib": ["ES2023", "DOM", "DOM.Iterable"],
      "noEmit": false
    }
  }
  ```
  然后在 `tsdown.config.ts` 里把 host 配置改成:
  ```ts
  dts: { tsconfig: './tsconfig.dts.json',
         compilerOptions: { target: 'ESNext',
                            lib: ['ES2023', 'DOM', 'DOM.Iterable'],
                            noEmit: false } }
  ```
  客户端 bundle 不走 dts emit(`dts: false`),不受这个坑影响。

- **典型产物大小**:host `lib/index.js` 21.0 KB(gzip 7.6 KB)+ `lib/index.d.ts` 18.3 KB,client `lib/client.js` 63.4 KB(gzip 20.2 KB),全在 DSH `<plugins>` 静态服务允许范围内。

- **`@deepseek-ai/dsh-*` peer deps 标 `*`** —— 这意味着不锁版本,跟当前 DSH 一起发版就行。如果改用新 DSH 后 host 类型报错,先 `pnpm install` 让 pnpm 拉取 workspace 中最新的 DSH 包,再 `pnpm build`。

- **client bundle 的 external 只有 `react`** —— `noExternal` 把所有 `@deepseek-ai/*` 内联进 bundle,这是官方 `dsh-plugin-template` 的同款做法;浏览器模块表已经暴露 `react` + 4 个平台模块(`@deepseek-ai/cordis` 等),剩下的 inline 才能被独立构建而不走 Vite 解析。

### 发布到 GitHub

```bash
# 1. 在 GitHub 上创建空仓库(不要初始化 README)
#    https://github.com/new

# 2. 推上去
git init
git add .
git commit -m "feat: initial dual-face Tavily search plugin"
git branch -M main
git remote add origin git@github.com:<your-org>/dsh-tavily-search-plugin.git
git push -u origin main

# 3. 打 tag(可选)
git tag v0.2.0
git push --tags

# 4. 用户安装
pnpm add --save github:<your-org>/dsh-tavily-search-plugin
```

---

## 兼容性矩阵 / Compatibility

| DSH 版本 | 是否支持 | 备注 |
|----------|----------|------|
| 0.1.0-rc.5 ~ 0.1.0-rc.7 | ⚠️ 需要手动加 settings 白名单 | 见 [故障排查](#启动时报-web_settings_namespaces-not-found) |
| 0.1.0-rc.8 ~ rc.9 | ✅ 直接装 | 但需要显式设 `searchProvider: tavily` |
| ≥ 0.1.0-rc.10 | ✅ 直接装 | 本插件开箱即用 |
| ≥ 0.1.1 | ✅ 直接装 | `dsh.profile.bundles` 路径生效,`cordis.patch.yml` 由 loader 自动合入 —— 走 [§ 官方推荐安装](#官方推荐安装--official-install-dsh--0111) |
| 0.1.x(至 0.1.5-rc.2) | ✅ | 设置走 `installSection` + `settingsScope` 卡片,`~/.dsh/settings.yaml` 承载用户层 |
| **≥ 0.2.0-rc.2** | ✅ host + client | 设置模型重做:表单由 DSH 从 `Config` schema 自动派生(不再有 `installSection`),用户层迁到 profile patch 文档;卡片已移植到 `ctx.configForms` + Plugin Manager 的 `plugins.item` 插槽 |
| 0.2.1 ~ 0.2.2 | ✅ | 兼容性改读 `engines.dsh`(本插件已声明 `>=0.2.0-rc.2 <0.3.0-0`);**0.2.2 起只注册 `plugins.item`**(Plugin Manager 接管插件配置,旧设置区 `settings.plugins.tab` 由只读 inventory 接管、不再由第三方注册,内置 web-search 同伴包已删除);`configForms`、`plugins.item` 与凭证域接口在 0.2.2-rc.5 下逐一核对无漂移,启动零告警 |
| **0.3.0-rc.2** | ✅ host + client | `engines.dsh` 改为 `^0.3.0-rc.2`;provider 增加 `title`/`description` 以进入「网页搜索与获取」下拉;新增三个原生工具与对话卡片,删除 MCP 让位模式 |
| **0.4.0-rc.1** | ✅ host + client | `engines.dsh` 改为 `^0.4.0-rc.1`(0.3.x 不再支持);客户端 `inject` 的关联服务键迁到 `remote:credentials`(cordis 4.3);其余 API 面实测零漂移,启动零告警 |
| Node ≥ 24.22.3 | ✅ | DSH 0.3.0 的 `engines.node` 为 `^24.22.3 \|\| >=26.13.1` |
| Node 18 | ❌ | DSH 已不支持 |
| Tavily API v1 | ✅ | 本插件用 `/search` endpoint,标准 v1 协议 |
| 自托管 Tavily 兼容服务 | ✅ | 改 `baseURL` 即可 |

### 已测试平台

| OS | Node | pnpm | DSH |
|----|------|------|-----|
| macOS 14 | 20.x | 9.x | 0.1.0-rc.10 |
| Ubuntu 22.04 | 20.x | 9.x | 0.1.0-rc.10 |
| Windows 11 | 20.x | 9.x | 0.1.0-rc.10 |
| Ubuntu 24.04 | 24.x | 11.x | **0.1.1-rc.2**(本次安装实测) |
| Ubuntu 24.04 | 24.x | 11.x | **0.2.0-rc.2**(host 半适配实测:与其他插件一起零告警激活) |
| Ubuntu 24.04 | 24.x | 11.x | **0.2.2-rc.5**(0.2.2 适配时实测:零告警,类型检查对 0.2.2 API 面零错误) |
| Ubuntu 24.04 | 24.x | 11.x | **0.3.0-rc.2**(本轮实测:零告警、类型零错误、三个工具注册成功) |

---

## 已知限制 / Known limitations

- **`maxResults` 是插件层硬封顶**:即便 `web_search` 工具本身请求了更多结果,Tavily 也不会收到超过 `options.maxResults` 的 `max_results`。这是为了让免费额度可控;如果你想突破这个上限,直接修改 `src/index.ts` 的 `Math.min(...)` 行。
- **`includeAnswer` 不通过 UI 卡片暴露**:它仍是 host 半的合法 schema 字段(写进请求体的 `include_answer`),只是 UI 不渲染。要开启自然语言总结,在 `cordis.patch.yml` 里写 `includeAnswer: true`。
- **`include_images` / `include_raw_content` 写死 `false`**:如需图片或原始 HTML,自行放开 `search()` 里的对应字段(同时考虑上下文窗口)。
- **没有按 key 的健康记忆**:401/429/432/433 只触发本次调用内的换 key,不会给坏 key 打冷却标记;一次调用里每把 key 最多尝试一次。
- **没有重试逻辑(网络/5xx)**:HTTP 5xx 直接抛 `WEB_PROVIDER_ERROR`。DSH 上层会决定是否重试;不会用另一把 key 掩盖服务端故障。
- **`cordis.yml` 是冷启动配置** —— HMR 不适用,改完必须重启。
- **`cordis.patch.yml` 字段是整体替换**,不要尝试在已有 `web:` 节点下追加。

---

## Roadmap / 路线图

- [ ] 多 provider 支持(允许用户同时启用 Tavily + Exa,按 query routing)
- [ ] 流式 answer(目前是单段返回)
- [ ] Per-query cost estimate(读 Tavily Dashboard 的配额 API)

---

## 致谢 / Credits

- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) —— `ctx.web` seam 设计
- [kun2-5code/dsh-plugin-template](https://github.com/kun2-5code/dsh-plugin-template) —— out-of-tree 插件架构范式
- [Tavily](https://tavily.com/) —— 搜索 API

---

## License

MIT — 同 DeepSeek Harness 主仓库。
