# 发布交接说明（给新工作区 / 新会话）

> **读者**：一个没有历史上下文的新会话。读完这份文件就能独立完成发布。
>
> **插件根目录**：`~/projects/dsh-share-html`（已从原 NebulaAgent 工作区迁出，
> 原 `dsh-plugins/packages/share-html` 已删除）。
> DSH 的 profile 已指向新路径，宿主可直接加载。

---

## 0. 你手上是什么

一个 DeepSeek Harness（dsh）插件：**把 DSH 会话导出成单个离线自包含 HTML 文件**，
观感对齐原会话。设计文档见 [`DESIGN.md`](./DESIGN.md)。

- 包名：`dsh-share-html`（npm 上未被占用，已核实）
- 版本：`0.1.0`
- 状态：**代码完成，待发布**。197 条测试全绿。

### 已完成能力

| 阶段 | 内容 | 状态 |
|---|---|---|
| 一（M1–M6） | 纯函数内核：会话模型、投影、策略裁剪、脱敏、Markdown、HTML 装配 | ✅ |
| 二（M7–M11） | 接入 DSH：sessionQuery 取事件、RPC 契约、Header 按钮、弹窗预览、下载 | ✅ |
| 三 | 体积优化、locale 接线、长会话回归 | ❌ 未做（见 §6） |

### 两条硬约束（别破坏）

1. **只产出 HTML**——任何路径都不生成 `.md` / `.json` 文件。
2. **视觉对齐 DSH 令牌，且显式内联字面值**——导出产物里不能出现 `var(--dsw-*)`，
   那些变量只在宿主 DOM 内有效。令牌由 [`scripts/snapshot-tokens.mjs`](./scripts/snapshot-tokens.mjs)
   从主题包抽取成字面值快照。

---

## 1. 发布前的必做检查

### 1.1 先装依赖（**迁移后第一次必做**）

插件从原工作区迁出后**没有 `node_modules`**。实测：

- `npm test` 需要先装依赖（Markdown 渲染依赖 `katex`）
- `npm run build` **会失败** —— `scripts/build.mjs` 需要 `esbuild` 与 `katex`

原工作区的 esbuild 是借用外层 `frontend/node_modules` 的，搬走后解析不到：

```bash
npm install       # 装 devDependencies：esbuild、katex
```

### 1.2 再跑检查

```bash
cd <插件根目录>
npm run build && npm test
```

必须 197 条全绿。其中 [`test/publish.test.ts`](./test/publish.test.ts) 专门锁住
「产物能在**无类型剥离**的普通 Node 下加载」——这条底线曾出过问题：

> `lib/index.js` 早期直接 `import '../src/host/*.ts'`，在 Node 24 上能跑（默认剥离），
> Node 20/22 或关掉实验特性就报 `Unknown file extension ".ts"`。
> 现在内核由 esbuild 打成 `lib/kernel.js`，**不要改回直连 .ts**。

---

## 2. 发布三条路线

### 路线 A：GitHub Release（推荐，当前最现实）

**为什么不是 npm**：这台机器的 npm 未登录（`ENEEDAUTH`），registry 指向公司内网
`artxa.zte.com.cn`。发公共 npm 需要另行登录 `registry.npmjs.org`。

```bash
npm run build
npm pack                     # 产出 dsh-share-html-0.1.0.tgz
# 到 GitHub 建 Release，把 tgz 作为资产上传
```

用户安装：

```bash
dsh plugin --profile web add https://github.com/<you>/<repo>/releases/download/v0.1.0/dsh-share-html-0.1.0.tgz
```

⚠️ 若用 `latest/download/`，**资产名不要带版本号**，否则下次发版 404。

### 路线 B：npm 公共 registry

```bash
npm login --registry https://registry.npmjs.org   # 首次
npm run build && npm test
npm publish --registry https://registry.npmjs.org
```

发布后**别看命令输出，看 registry**（新手包有静默延迟）：

```bash
curl -s https://registry.npmjs.org/dsh-share-html | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);console.log("latest:",j["dist-tags"].latest)})'
```

`dist-tags.latest` 等于你的版本 **且** tarball 可下载，才算成功。

### 路线 C：GitHub 源码安装

用户执行 `dsh plugin --profile web add github:<you>/<repo>`，会触发 pnpm 的
`allowBuilds` 构建授权询问。因本包发布内容全是预构建 JS，没有编译步骤。

---

## 3. 上插件市场

**不存在「提交到市场」这一步。** 整个生态只有一个注册表，提一个 YAML 文件，三处同时收录：

- 注册表：<https://github.com/awesome-dsh-plugin/awesome-dsh-plugin>
- DSH 内置 Discover 页（索引源 `https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json`）
- 第三方市场 dsh-market（在 dsh 里是「插件 → 插件市场」页签）

### 3.1 PR 内容

只加**一个文件** `data/plugins/<owner>__<repo>.yml`：

```yaml
url: https://github.com/<you>/<repo>
name: <you>/<repo>
category: session
description:
  en: Export a DSH session as one self-contained offline HTML file that looks like the original conversation.
  zh: 把 DSH 会话导出为单个离线自包含 HTML 文件，观感与原会话一致。
```

- **分类选 `session`**（Sessions & Messages）。不要选 `docs`——这里导出的是会话记录，
  不是文档渲染。
- `description.en` 是唯一必填项，**不能有营销词**，维护者会对着代码核对。
- 描述含 `: `（冒号+空格）必须加引号，否则 YAML 解析失败。
- 一个 PR 最多 3 条；本插件提交 1 条即可。

### 3.2 会被自动检查拦下的条件（逐条已核实本包状态）

| 检查 | 本包状态 |
|---|---|
| `package.json` 声明 `dsh.bundle` | ✅ 有 `bundle.patch` |
| 只声明 `dsh.client`（**最常见拒稿原因**） | ✅ 不是这个问题 |
| 仓库创建满 1 天 | ⚠️ 取决于仓库创建时间 |
| `url` 是 `https://github.com/owner/repo` | ⚠️ 需填真实地址 |
| `category` 合法 | ✅ `session` 在列表内 |
| 文件名与 url 推出的 slug 一致 | 按 `<owner>__<repo>.yml` 命名即可 |

### 3.3 可选但推荐

| 项 | 现状 |
|---|---|
| `icon`（GitHub 托管的 png/webp，非 SVG） | ❌ 未提供，市场会回退到作者头像 |
| `screenshots.json` | ✅ 已声明，但指向的图**还不存在**（见 §4） |
| npm 包 | ❌ 未发布，市场无下载量数据 |

---

## 4. 截图（待办）

[`screenshots.json`](./screenshots.json) 声称有这两张图，**实际不存在**：

```
assets/screenshot-dialog.png    # 弹窗：档位 + 开关 + 预览
assets/screenshot-export.png    # 导出的 HTML 在浏览器里打开的样子
```

做法：起一个测试 profile 的 dsh 实例（别动用户正在用的 3080），用本机
Chromium（`~/.cache/ms-playwright/chromium-1228/`）截图。
若暂时不做截图，**先把 `screenshots.json` 删掉或注释**，避免市场读到失效路径。

---

## 5. 已知缺口

### 5.1 UI 端到端最后一步未验证 ⚠️

已验证：按钮注册（`registered share button on conversation.session.header.actions`）、
弹窗打开、RPC 渲染、真实会话导出（17 轮 / 252 次工具调用）。

**未验证**：「点侧边栏会话 → header 出现按钮 → 看到预览」这一整串。
测试 profile 的会话列表展开异常，卡在这里。

**这是发布前最该确认的一件事**：重启 dsh 后打开任意会话点一次「分享」即可。

### 5.2 传输层选型（踩过的坑，别重走）

浏览器半与 Host 通信，试了四种，前三种都是死路且**报错不指向真因**：

| 尝试 | 结果 |
|---|---|
| `ctx.provide('shareHtml')` | Host 进程内作用域，浏览器半取不到 |
| `harness.handle` / `host.call` | 只属于运行时动态插件，包形式没这个 seat |
| `connection.rpc.handle(channel)` | 内部往 `webServer` 注册，而 webServer 是**调用方 fiber** 的依赖，插件 `inject` 声明也没用 |
| **`connection.rpc.intercept('/api', …)`** | ✅ 只挂内存拦截器，不碰 webServer |

最终方案：Host 用 `intercept` 认领 `share-html/` 前缀，Client 调
`ctx.connection.rpc.call('/api', 'share-html/<method>', payload)`。
[`test/host-entry.test.ts`](./test/host-entry.test.ts) 锁住了这条契约。

### 5.3 阶段三未做

| 项 | 实测结论 |
|---|---|
| 体积优化 | **伪优化**。774KB 里 90% 是工具结果原文（「完整」档的定义），`<style>` 只占 3%（20KB）。去重实测节省 0KB。真要小，用户选「对话」档即为 104KB |
| locale 接线 | 真缺口。`locale/*.json` 已备好，但客户端仍是中文硬编码。影响非中文用户 |
| 长会话回归 | **已完成**。120 轮模拟 + 真实 17 轮均通过 |

---

## 6. 迁移后必须改的地方

插件已从原工作区迁出。迁移后**先 `npm install`**（见 §1.1），再改下面三处：

### 6.1 profile 的 package.json

```bash
# 文件：~/.dsh/profiles/web/package.json
"dsh-share-html": "link:<插件根目录绝对路径>"
```

### 6.2 profile 的 node_modules 软链

```bash
ln -sfn <插件根目录绝对路径> ~/.dsh/profiles/web/node_modules/dsh-share-html
```

改完重启 `dsh web` 生效。

### 6.3 package.json 里的占位符

```jsonc
"repository": "git+https://github.com/<your-org>/<your-repo>.git",   // ← 替换
"bugs":       "https://github.com/<your-org>/<your-repo>/issues",    // ← 替换
"homepage":   "https://github.com/<your-org>/<your-repo>#readme"     // ← 替换
```

`repository` 是**必需**的：市场靠它把 npm 包与 GitHub 仓库关联。

---

## 7. 目录内文件说明

```
./
├── DESIGN.md              设计文档（需求与阶段划分的源头）
├── README.md              使用者视角：能力、用法、验收状态
├── PUBLISHING.md          发布路线与市场规则（本文件的早期版本，可参考）
├── HANDOFF.md             本文件
├── package.json           含 dsh.bundle / dsh.client 声明
├── cordis.patch.yml       宿主加载入口（name 必须是裸包名）
├── screenshots.json       市场截图声明（图待补）
├── lib/
│   ├── index.js           Host 半：注册 connection.rpc.intercept
│   ├── kernel.js          ⚙️ 构建产物（esbuild 打包，勿手改）
│   └── client.js          浏览器半：header 按钮 + 弹窗 + 下载
├── src/host/              ✅ 纯函数内核源码（唯一真源）
├── test/                  197 条测试
├── scripts/
│   ├── build.mjs          内核打包
│   ├── snapshot-tokens.mjs 从主题包抽取设计令牌
│   └── replay.ts          拿真实会话日志跑一遍
└── assets/                截图放这里
```

⚠️ `lib/kernel.js` 是构建产物，**改逻辑要改 `src/host/` 再重新 build**。

---

## 8. 第一条命令

```bash
cd <插件根目录> && npm run build && npm test
```

197 条全绿 → 补 `repository` 地址 → 重启 dsh 验证「分享」按钮 → 发 Release。
