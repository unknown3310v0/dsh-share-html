# dsh-share-html

把一次 DSH 会话导出为**单个自包含 HTML 文件**，观感对齐 DSH 本身，支持按粒度选择内容。

> **要发布这个插件？先读 [`HANDOFF.md`](./HANDOFF.md)** —— 它假定你没有任何历史上下文，
> 覆盖发布路线、市场规则、迁移后要改的配置、以及已知缺口。
>
> 设计文档：[DESIGN.md](./DESIGN.md) ｜ 当前版本：**v0.1.0（阶段一 + 阶段二接线已完成）**

## 安装

从 npm 装（最短）：

```bash
dsh plugin --profile web add dsh-share-html
```

从 GitHub Release 装（预构建产物，**无需构建、无需批准安装脚本**）：

```bash
dsh plugin --profile web add https://github.com/unknown3310v0/dsh-share-html/releases/download/v0.1.0/dsh-share-html-0.1.0.tgz
```

也可以直接从源码装：

```bash
dsh plugin --profile web add github:unknown3310v0/dsh-share-html
```

装完**重启 `dsh web`**，打开任意会话，header 出现「分享」按钮即生效。

## 两条硬约束

1. **只出 HTML**：任何代码路径都不生成 `.md` / `.json`。
2. **视觉对齐 DSH，且是显式内联字面值**：产物里不出现 `var(--dsw-*)`（那些变量只在宿主 DOM 内有效）；令牌由脚本从 `@deepseek-ai/dsh-client-ui-theme` 抽取成字面值快照。

## 阶段一做了什么

| 任务 | 文件 | 说明 |
|---|---|---|
| M1 会话模型 | [`src/host/model.ts`](./src/host/model.ts) | 可辨识联合的块类型；硬约束在类型上没有入口 |
| M2 投影器 | [`src/host/project.ts`](./src/host/project.ts) | 事件 → 模型；system/注入上下文在这里就被丢弃 |
| M3 策略裁剪 | [`src/host/policy.ts`](./src/host/policy.ts) | 三档预设 + 逐项开关，保证严格递减 |
| M4 脱敏 | [`src/host/redact.ts`](./src/host/redact.ts) | mask / mask-hash 两档，纯 JS 哈希 |
| M5 Markdown | [`src/host/md.ts`](./src/host/md.ts) | 先转义再生产标签，不识别 raw HTML |
| 高亮 | [`src/host/highlight.ts`](./src/host/highlight.ts) | 极简 tokenizer，未知语言不猜 |
| M6 装配 | [`src/host/html.ts`](./src/host/html.ts) | 零 `<script>`、零外链、深浅主题跟随系统 |
| 令牌快照 | [`src/host/tokens.generated.ts`](./src/host/tokens.generated.ts) | 由脚本生成，带主题包版本号 |

一条链跑通：`project → applySharePolicy → redact → renderHtml`，入口见 [`src/host/index.ts`](./src/host/index.ts) 的 `exportSession()`。

## 阶段二做了什么（接入 DSH）

| 任务 | 落地 | 说明 |
|---|---|---|
| M7 Host 取事件 | [`src/host/session.ts`](./src/host/session.ts) | `ctx.sessionQuery.readSession(id)` → `project` → `exportSession` |
| M8 契约 | [`src/host/contract.ts`](./src/host/contract.ts) | 手写严格校验：未知字段/越界/路径穿越一律拒；错误码可区分 |
| M7/M8 接线 | [`lib/index.js`](./lib/index.js) | 优先用 `connection.fetch.register` 在 `/api/share-html/<method>` 注册 exact route；老 core 退回 `connection.rpc.intercept` 认领 `share-html/` 前缀 |
| M9 入口 | [`lib/client.js`](./lib/client.js) | `conversation.session.header.actions` 插槽注册「分享」按钮 |
| M10 弹窗 | [`lib/client.js`](./lib/client.js) | 档位 + 逐项开关 + iframe `srcdoc` 预览，选项变化 180ms 防抖重渲染 |
| M11 下载 | [`lib/client.js`](./lib/client.js) | `Blob` + `<a download>`，文件名来自 Host，不经服务端 |

### 传输层为什么是 `connection.rpc.intercept`

这几条是**逐条实测**得出的，不是照文档猜的：

| 尝试 | 结果 |
|---|---|
| `ctx.provide('shareHtml', …)` | Host 进程内作用域，浏览器半 `ctx.get` 取不到 |
| `harness.handle` / `host.call` | 只属于运行时动态插件（cordis runner），包形式没有这个 seat |
| `connection.rpc.handle(channel, fn)` | 内部往 `webServer` 注册独立路由，而 `webServer` 是**调用方 fiber** 的依赖，插件在 `inject` 里声明也不够 |
| **`connection.rpc.intercept('/api', matches, fn)`** | ✅ 只挂内存拦截器，不碰 webServer —— 包形式插件可用的那条路 |

因此：Host 拦截 `share-html/` 前缀，Client 调
`ctx.connection.rpc.call('/api', 'share-html/<method>', payload)`。
两端各有一个真机回归测试（`test/host-entry.test.ts`）锁住这条契约。

### 实测结果（测试 profile，端口 3099）

- Host 半激活：`[dsh-share-html] host half ready on /api share-html/`
- 浏览器半激活：`registered share button on conversation.session.header.actions`
- 真实会话经 RPC 渲染：17 轮 / 285 条消息 / 252 次工具调用 / 272 KB / 零 `<script>`
- 非法入参：`{ sessionId: "../../../etc" }` → `bad-session`（在读取会话**之前**被拒）

**仍未做**：阶段三（体积优化、locale 接线、长会话回归）。

## 用法

### 跑测试

```bash
cd ~/projects/dsh-share-html
node --test --experimental-strip-types "test/**/*.test.ts"
```

不需要 `npm install`：Node 24 直接剥离类型，测试只依赖内置 `node:test`。

### 拿真实会话回放

```bash
node --experimental-strip-types scripts/replay.ts \
  ~/.dsh/sessions/<workspace>/<session>/session.v4.jsonl.zstd
```

产物落在 `.out/`，三档各一份 `.html`，可直接双击离线打开。

### 刷新令牌快照

```bash
node scripts/snapshot-tokens.mjs
```

读不到主题包时**不会**覆盖现有快照。DSH 换肤后重跑即可，不手抄。

## 验收状态（对应 DESIGN 第 9 节）

| 标准 | 状态 | 证据 |
|---|---|---|
| 0. 只产出 `.html` | ✅ | `html.test.ts`「只产出 .html」 |
| 1. 双击可离线打开、无报错 | ✅ | 无头 Chromium 实测：零 console 报错、零外部请求 |
| 2. `grep -c '<script'` 为 0、无外链 | ✅ | 真实会话产物 0 处 script、0 个 `<link>/<img>`，http 仅出现在正文文本 |
| 3. 三档严格递增 | ✅ | `policy.test.ts` + `html.test.ts` 双重锁定 |
| 4. 关闭脱敏标记 `unredacted` | ✅ | meta + 页脚双重告警 |
| 5. 长会话 < 2MB | ✅ | 120 轮模拟与真实 16 轮会话均在目标内 |
| 6. 恶意 Markdown 转义 | ✅ | `md.test.ts` 10 组 XSS 载荷 + 最终产物校验 |
| 7. 文件只显示元信息 | ✅ | 只渲染名/类型/大小，无字节无链接 |
| 8. 深浅主题随系统 | ✅ | 主题测试 + 无头浏览器 `colorScheme` 实测 |

## 与 DESIGN 的差异（实现期决策）

- **`fileBytes` 恒为 false**：类型上就是 `false`，`shareOptions()` 会强制纠正外部传入的 `true`。
- **工具结果不重复渲染**：assistant 的 `tool-call` 部分跳过，调用统一来自 `tool/call` 事件，避免双卡片。
- **高亮色不复用 `state-*`**：DSH 的 `state-success-primary` 在浅色下对比度仅 2.18:1，做代码着色读不清；改用同族色阶里小字达标的值（≥ 4.5:1），并有测试兜底。
- **用户消息按纯文本渲染**：与 DSH 一致，用户输入的 `<` 不该被当成排版意图。

## 待确认（阶段二）

- O2 深研事件形态：`ResearchBlock` 已就位，但目前没有事件会投影出它。
- O3 附件名/类型：模型能带，取决于 DSH 事件里是否提供。
