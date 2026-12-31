# dsh-share-html — 设计文档

> 目标：把一次 DSH 会话导出为**单个自包含 HTML 文件**，视觉与交互对齐原会话，支持按粒度选择导出内容。
> 包名：`dsh-share-html` ｜ 状态：设计定稿，待独立开发（创造模式）。

**范围收敛**：v1 只做 HTML 导出。不产出 Markdown、不产出 JSON、不做 PNG/ZIP。多格式是后续版本的事，先把单一路径做透。

---

## 1. 问题与边界

### 1.1 要解决什么

现有社区插件 `dsh-local-share` 能导出 HTML，但它刻意做成了"干净文档"：无气泡、无头像、无工具卡片、附件一律丢弃。用户想保留的是**原会话的观感与信息量**——工具调用细节、文件引用、深度研究过程，同时不把敏感内容带出去。

### 1.2 明确的边界（产品决策）

| 决策 | 结论 | 理由 |
|---|---|---|
| 产物形态 | **A：纯离线单文件 HTML** | 可邮件发送、可离线打开、不依赖后端在线 |
| 文件预览 | **降级为元信息**，不内嵌字节 | 内嵌 base64 使产物体积膨胀数倍；且鉴权链接脱离系统即失效 |
| 服务端依赖 | **零** | 导出后无任何请求 |
| 脱敏 | 默认开启，可显式关闭并二次确认 | 沿用业界安全默认 |
| 分享粒度 | **档位式三档** + 逐项开关 | 档位覆盖 90% 场景，开关兜底 |

### 1.3 非目标

- **不做 Markdown / JSON / PNG / ZIP 导出**（v1 只出 HTML）
- 不做在线可续聊的分享链接（那是另一套系统）
- 不做 PDF 打印优化（浏览器自带打印即可）
- 不做子会话递归导出（v1 仅导出当前会话）

---

## 2. 关键约束（已核实）

### 2.1 DSH 客户端插件技术栈

DSH 的 Web 客户端插件**不是 Vue**，而是：

- 手写 **lazy-CJS factory** 格式，挂在 `window.__ModuleLoader__.load({ id, factory })`
- factory 内 `require("react")`，用 `React.createElement`
- 半部（Host / Client）分离：`dsh.bundle.patch` 挂 Host 行，`dsh.client.platform: "web"` 挂浏览器半

项目内现成范例：`dsh-plugins/packages/markdown-fence/lib/client.js`。

**含义**：NebulaAgent 的 `ShareSession.vue` / `AIMessage/index.vue` 是 Vue SFC，**不能直接复用**。要"和原会话一样"，只能：

- **方案 R1（推荐）**：在插件内用 React 重写一套消息渲染器，样式用 CSS 变量对齐 NebulaAgent 的视觉规范
- 方案 R2：导出时把 Vue 组件 SSR 成静态 HTML 片段 —— 需要引入 `@vue/server-renderer` 与完整组件依赖树，且组件含大量浏览器态逻辑，不现实

### 2.2 数据获取面

宿主已有 `sessionQuery` 服务（`dsh-session-query-sqlite` 已装载），可直接读取已提交的会话日志事件。参考 `dsh-session-export` 的做法：**读日志本身，不依赖 recorder**，因此插件安装前的历史会话同样可导出。

### 2.3 渲染依赖

DSH 客户端可 `require` 的内置能力有限。Markdown 渲染与代码高亮需：

- 自带头（体积大但可控），或
- 复用宿主已注入的渲染器（需在实现期确认 `@deepseek-ai/dsh-client-ui-renderer` 的公开面）

**决策**：v1 自带一个精简 Markdown 渲染器（marked 级），代码高亮用 CSS 类名 + 极简 tokenizer，不支持全语言。理由：单文件 HTML 的可移植性优先于渲染完备性。

---

## 3. 架构

```
dsh-share-html/
├── package.json          # dsh.bundle.patch + dsh.client(platform: web)
├── cordis.patch.yml      # insert Host 行
├── locale/{en,zh}.json
├── lib/
│   ├── index.js          # Host 半：typert 注册 render 调用
│   └── client.js         # Web 半：Session Header 入口 + 弹窗 + 预览
└── src/                  # 源码（构建产物进 lib）
    ├── host/
    │   ├── query.ts      # 通过 sessionQuery 拉取事件流
    │   ├── project.ts    # 事件 → 结构化会话模型
    │   ├── redact.ts     # 脱敏
    │   └── render/
    │       ├── html.ts   # 模型 → 单文件 HTML
    │       ├── md.ts     # 消息内 Markdown → HTML 片段（非文件导出）
    │       └── theme.ts  # CSS 变量与内联样式表
    └── client/
        ├── entry.ts      # Session Header 按钮
        ├── dialog.ts     # 粒度选择 + 预览
        └── download.ts   # Blob 下载（仅 .html）
```

### 3.1 数据流

```
[Session Header: Share]
      │  用户选择档位/开关
      ▼
client → typert 调用 dsh-share-html/render
      ▼
Host: sessionQuery.read(sessionId) → events[]
      ▼
project(events) → SessionModel        # 纯函数，可单测
      ▼
applySharePolicy(model, options)      # 按档位裁剪
      ▼
redact(model)                         # 脱敏
      ▼
renderHtml(model, theme)              # 产出 { filename, html, stats, warnings }
      ▼
client: 预览（iframe srcdoc）→ 下载 Blob
```

**关键设计**：`project` / `applySharePolicy` / `redact` / `renderHtml` 全部是**纯函数**，不碰 IO。Host 只负责取事件。这样 95% 的逻辑可脱离 DSH 单测。

---

## 4. 分享粒度设计

### 4.1 三档预设

| 档位 | 含内容 | 适用 |
|---|---|---|
| **对话**（默认） | 用户提问 + 模型最终回复 | 发给同事看结论 |
| **过程** | + 思考、检索、工具调用（名称/参数/结果摘要）、深度研究过程 | 复盘、review |
| **完整** | + 工具结果全文、文件列表与元信息、模型标识与时间 | 存档、问题排查 |

### 4.2 逐项开关（档位之上可覆盖）

```ts
interface ShareOptions {
  preset: 'conversation' | 'process' | 'full'
  turns: number[] | null        // null = 全部轮次
  include: {
    reasoning: boolean          // 思考过程
    retrieval: boolean          // 检索结果
    toolCalls: boolean          // 工具调用名称/参数
    toolResults: boolean        // 工具结果正文
    toolArgumentChars: number   // 参数截断长度
    files: boolean              // 文件列表与元信息
    fileBytes: false            // 恒为 false（v1 不内嵌文件字节；图片缩略图另算，见 images）
    deepResearch: boolean       // 深研/超智能体过程
    modelMeta: boolean          // 模型名与耗时（耗时 = modelDuration，派生自它）
    modelDuration: boolean      // 派生值：恒等于 modelMeta，别单独拨
    images: boolean             // 派生值：恒等于 files（图片是附件的一种）
    finalAnswerOnly: boolean    // 对话档的档位语义，解不开
    foldProcess: boolean        // 完整档的折叠头，与 modelMeta 正交
  }
  redact: boolean               // 默认 true
}
```

**派生与语义规则（`policy.normalizeInclude()` 强制，不靠界面自觉）：**

| 规则 | 原因 |
|---|---|
| `images === files` | 图片是附件的一种；否则「附件不含内容」这句承诺会落空 |
| `modelDuration === modelMeta` | 耗时属于模型信息；曾出现开关只管模型名、耗时永远可见的错位 |
| `presetInclude('conversation').finalAnswerOnly` 恒为 true | 档位语义，覆盖不掉 |
| `toolCalls === false` ⇒ 工具结果整块不进模型 | 结果没有卡片可挂，留着就是一段没有出处的正文 |
| `toolResults === false` ⇒ 结果换成 `summarize()` 的一行摘要 | 不是截断的半截正文，也不打「已截断」标记 |

### 4.3 恒不可导出（硬约束）

- `system` / `developer` 消息
- 注入的用户角色上下文（source kind ≠ `user`）
- 附件字节与带鉴权的下载链接
- 内部运行时记录、请求头

这些是安全边界，不提供开关。

---

## 5. HTML 产物设计

### 5.1 结构

```html
<!DOCTYPE html>
<html lang="zh-CN" data-theme="light">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="generator" content="dsh-share-html 0.1.0">
  <meta name="dsh-share-warnings" content="redaction-best-effort">
  <title>{session.title}</title>
  <style>/* 内联设计令牌 + 组件样式 */</style>
</head>
<body>
  <header class="doc-header">标题 / 导出时间 / 统计</header>
  <main>
    <article class="msg" data-role="user">…</article>
    <article class="msg" data-role="assistant">
      <details class="tool-call">…</details>
      <div class="md">…</div>
    </article>
  </main>
  <footer>导出说明 / 警告</footer>
</body>
</html>
```

### 5.2 视觉对齐策略 —— 对齐 DSH，不是对齐 NebulaAgent

**对齐目标是 DSH 宿主本身。** 用户说"和原会话一样"，指的是他正在看的 DSH Web 界面；导出物长得像 DSH 会话，才会被认作"我刚才那个会话"。若对齐 NebulaAgent 的 Vue/Vuetify 主题，结果既不像那个前端（无法复刻其组件细节）又不像 DSH，观感夹生。

DSH 的设计令牌来自 `@deepseek-ai/dsh-client-ui-theme`，是三层体系：

```
dsw-static-*     原子色阶（neutral-bluish / blue / deepseek / amber …）
      ↓
dsw-alias-*      语义别名（bg-base / bg-layer-N / border-lN / label-* / brand-*）
      ↓
组件样式
```

**关键限定：对齐的是值，不是变量引用。** 这些 token 只在宿主 DOM 内生效，导出为独立 HTML 后 `var(--dsw-…)` 全部落空。因此构建期要把 token 的**字面值**内联进产物。

#### 5.2.1 必须内联的令牌快照

来源 `dsh-client-ui-theme/lib/*.js`，以下为已核实的真实取值。

**中性色阶**（背景 / 描边 / 文字）

| token | 浅色 | 深色 |
|---|---|---|
| `neutral-bluish-00` | `#fff` | — |
| `neutral-bluish-50` | `#f9fafb` | — |
| `neutral-bluish-100` | `#ebeef2` | — |
| `neutral-bluish-150` | `#e9ecf2` | — |
| `neutral-bluish-400` | `#adb2b8` | — |
| `neutral-bluish-700` | `#61666b` | — |
| `neutral-bluish-800` | — | `#353638` |
| `neutral-bluish-850` | — | `#2c2c2e` |
| `neutral-bluish-875` | — | `#232324` |
| `neutral-bluish-950` | — | `#151517` |
| `neutral-bluish-1000` | — | `#0f1115` |

**语义别名**（浅 / 深两组取值）

| 语义 | 浅色 | 深色 |
|---|---|---|
| `bg-base` | `neutral-bluish-00` | `neutral-bluish-950` |
| `bg-layer-1` | `neutral-bluish-00` | `neutral-bluish-875` |
| `bg-layer-2` | `neutral-bluish-00` | `neutral-bluish-850` |
| `bg-layer-3` | `neutral-bluish-00` | `neutral-bluish-800` |
| `bg-overlay` | `neutral-bluish-150` | `neutral-bluish-700` |
| `border-l1` | `#0000000a` | `#ffffff0f` |
| `border-l2` | `#0000001a` | `#ffffff1f` |
| `border-l3` | `#0000001f` | `#ffffff29` |
| `border-l4` | `#00000029` | `#fff3` |
| `label-primary` | `neutral-bluish-1000` | `neutral-bluish-50` |
| `brand-text` | `neutral-bluish-1000` | `neutral-bluish-50` |

**圆角 / 字体 / 动效**

```css
--dsw-radius-xs: 4px;  --dsw-radius-sm: 8px;  --dsw-radius-md: 12px;
--dsw-radius-lg: 16px; --dsw-radius-xl: 20px; --dsw-radius-panel: 28px;

--dsh-font-family-text-default: -apple-system, BlinkMacSystemFont, "Segoe UI", …;
--dsh-font-family-code-default: "SF Mono", "JetBrains Mono", "Fira Code", …;

--ds-ease-in-out: cubic-bezier(.4, 0, .2, 1);
--ds-transition-duration: .2s;
--ds-transition-duration-fast: .1s;
--ds-transition-duration-slow: .3s;
```

#### 5.2.2 内联方式

产物写**两层**：先声明字面值变量，再在组件样式里引用。既保证独立可用，又保留语义可读性。

```css
:root {
  --dsh-bg-base: #fff;
  --dsh-label-primary: #0f1115;
  --dsh-border-l2: #0000001a;
  /* … 完整快照 */
}
@media (prefers-color-scheme: dark) {
  :root {
    --dsh-bg-base: #151517;
    --dsh-label-primary: #f9fafb;
    --dsh-border-l2: #ffffff1f;
    /* … 深色快照 */
  }
}
article.msg {
  background: var(--dsh-bg-layer-1);
  border-radius: var(--dsw-radius-md);
}
```

**单一事实源**：令牌快照由构建脚本从 `dsh-client-ui-theme` 抽取，生成 `src/render/tokens.generated.ts`，并在文件头记录来源版本号。DSH 换肤时重跑脚本，不手抄。若无构建步骤，则提交带版本标注的快照文件。

#### 5.2.3 对齐的三样东西

1. **设计令牌**：如上，取自 DSH 主题包
2. **信息层级**：用户消息右对齐浅底、助手内容左对齐无气泡 —— 与 DSH 会话一致
3. **可展开结构**：思考、检索、工具调用一律 `<details>` 默认折叠，"过程收在结果上方" —— 与 DSH 一致

**不追求像素级复刻**：DSH 组件是 React + 运行时样式，导出物是静态 HTML，逐像素对齐既不现实也无必要。目标是**一眼认出是同一个产品的会话**。

### 5.3 硬性技术要求

- **零脚本**：`<script>` 一个都不要。交互全靠 `<details>`。理由：可邮件发送、无 XSS 面、无 CSP 冲突
- **零外链**：不引 CDN、不引字体、不引图片。全部内联
- **深浅主题**：跟随系统（`prefers-color-scheme`），无需脚本。两套令牌快照各自展开，见 5.2.2
- **体积目标**：普通会话 < 300KB，长会话 < 2MB；含数学公式的导出会按需内联约 360KB 的 KaTeX CSS 与 woff2 字体，不计入普通会话目标

### 5.4 Markdown 渲染

- 支持：标题、列表、表格、引用、围栏代码、行内代码、链接、粗斜体、数学公式
- 数学公式：导出时用 KaTeX 预渲染成静态 HTML（不引入客户端脚本），支持 `$…$`、`$$…$$`、`\(…\)`、`\[…\]` 与 ` ```math ` 围栏；解析失败回退成源文本；只有真的渲染出公式时才内联 KaTeX CSS 和 woff2 字体（约 360KB）
- 代码高亮：内置极简 tokenizer，覆盖 js/ts/python/json/bash/html/css 关键字与字符串
- 链接：`rel="noopener noreferrer"`，外链加视觉标记
- **HTML 转义优先**：所有模型输出先转义再按 Markdown 规则生成标签，绝不用 `innerHTML` 直通

---

## 6. 脱敏

默认开启，best-effort，覆盖：

- API Key 形态（`sk-`、`ghp_`、`AKIA`、长 hex）
- Bearer token / `Authorization:` 头
- 私钥块（`BEGIN PRIVATE KEY`）
- 邮箱地址
- 带凭证的数据库 URL
- 内网 IP（可开关，因为复盘时可能正好需要）

两个档位：

- `mask`：替换为 `[REDACTED]`
- `mask-hash`：替换为 `#a1b2c3d4`（同值同标记，保留相等性语义）

关闭脱敏时，UI 必须二次确认，且产物 `<meta name="dsh-share-warnings">` 写入 `unredacted`。

---

## 7. 安全

| 风险 | 处置 |
|---|---|
| XSS（模型输出含 HTML/JS） | 全量转义，渲染器不产生行内事件属性 |
| 产物被当作可执行文件 | 零 `<script>`，可选 CSP meta 收紧 |
| 敏感信息外泄 | 默认脱敏 + 硬约束清单 + 关闭时二次确认 |
| 路径/主机信息泄漏 | 默认不写绝对路径；如需请显式开启 |
| 超大产物拖垮浏览器 | Host 侧限制 `maxEvents` / `maxOutputChars`，超限截断并写 warning |

---

## 8. 实现计划

### 阶段一：纯函数内核（可脱离 DSH 开发）

| 任务 | 产出 | 验收 |
|---|---|---|
| M1 会话模型定义 | `SessionModel` 类型 | 给定事件样例能投影出模型 |
| M2 投影器 | `project(events)` | 单测覆盖 user/assistant/tool/reasoning/附件 |
| M3 策略裁剪 | `applySharePolicy` | 三档产出内容严格递减 |
| M4 脱敏 | `redact` | 各类密钥样例全部命中 |
| M5 消息内 Markdown | `md.ts` 渲染器 | 常见语法正确，恶意 HTML 被转义 |
| M6 HTML 装配 | `renderHtml` | 产出零 script、零外链、双击可离线打开 |

**注意 M5 与 M6 的分工**：M5 只负责把**消息正文里的 Markdown**转成 HTML 片段；M6 负责把整段会话装配成完整的单文件文档。二者都不产出 `.md` 文件。

**这一阶段完全不依赖 DSH，可在任何环境跑单测。**

### 阶段二：接入 DSH

| 任务 | 产出 | 验收 |
|---|---|---|
| M7 Host 半 | 通过 `sessionQuery` 取事件 | 能取到真实会话 |
| M8 typert 契约 | `render` 调用 | 严格 schema，非法入参被拒 |
| M9 Web 入口 | Session Header 的 Share 按钮 | 出现在正确位置 |
| M10 弹窗 | 档位 + 开关 + 预览 iframe | 改开关预览实时更新 |
| M11 下载 | Blob 下载 `.html` | 文件名规范，能落盘 |

### 阶段三：打磨

- 体积与性能优化
- 深浅主题校对
- 中英 locale
- 真实会话回归（长会话、含附件、含深研、含失败工具调用）

---

## 9. 验收标准（Definition of Done）

0. 命令/入口产出的**只有** `.html`，任何路径下都不生成 `.md`/`.json` 文件
1. 导出的 HTML 双击可离线打开，样式完整，无控制台报错
2. 产物内 `grep -c '<script'` 为 0，无 `http` 外链（`xmlns` 除外）
3. 三个档位产出的信息量严格递增，且低档位不含高档位内容
4. 关闭脱敏需二次确认，产物 meta 中标记 `unredacted`
5. 含 100+ 轮的会话导出后文件 < 2MB，Chrome 打开不卡顿
6. 恶意 Markdown（`<img onerror>`、`<script>`）被完全转义
7. 会话含文件时，显示文件名与类型，不显示内容，无失效链接
8. 深浅主题在系统切换下正确响应

---

## 10. 与既有方案的关系

| | dsh-local-share | dsh-session-export | **dsh-share-html** |
|---|---|---|---|
| 视觉 | Apple 极简文档 | 证据报告（KPI 卡） | **对齐原会话** |
| 入口 | Header 按钮 | `/transcript` 命令 | Header 按钮 |
| 粒度 | 轮次选择 | flag 组合 | **档位 + 逐项开关** |
| 工具细节 | 可选但简化 | 完整 | **完整且可展开** |
| 主题 | 亮/暗 | 亮/暗 | **内联 DSH 令牌（跟随系统）** |
| 产物格式 | MD / HTML / PNG | MD / HTML / JSON / ZIP | **仅 HTML** |

**不重复造轮子**：`project` 之后的 `render` 与 `redact` 可以借鉴 `dsh-session-export` 的实现思路，但因其产出定位不同，代码层面各自独立。

---

## 11. 待实现期确认的开放问题

| 编号 | 问题 | 影响 | 建议 |
|---|---|---|---|
| ~~O1~~ | ~~是否暴露可复用的 Markdown 渲染~~ | — | **已核实（否定）**：DSH 主包与 `dsh-client-ui-chat` 均不附带任何 Markdown 渲染依赖，无 `marked`/`markdown-it`/`shiki`。**结论：必须自带精简渲染器**，代码高亮自行实现 |
| O2 | 深研过程 `deepResearchMessages` 的事件形态 | 决定深研卡片的还原度 | 先按"折叠列表 + 文本"降级实现 |
| O3 | 附件元信息能否拿到文件名/类型（不含字节） | 决定文件区呈现 | 拿不到就整体省略该区 |
| O4 | 轮次切分规则（user → 下一 user） | 与 `--last-turns` 语义对齐 | 沿用该定义 |

---

## 12. 命名

- 包名：`dsh-share-html`
- 位置：`~/projects/dsh-share-html/`（v1 开发期曾位于 `dsh-plugins/packages/share-html/`）
- 插件 id：`dsh-share-html`
- 文件名：`share-{标题slug}-{id8}-{yyyymmdd-HHmm}.html`
