# dsh-share-html

[![CI](https://github.com/unknown3310v0/dsh-share-html/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/unknown3310v0/dsh-share-html/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/dsh-share-html.svg)](https://www.npmjs.com/package/dsh-share-html)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/unknown3310v0/dsh-share-html/blob/main/LICENSE)

**[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 会话导出插件** —— 把一次对话导出成**单个自包含 HTML 文件**，观感与原会话一致，双击即可离线打开。

存档复盘、交付会话、贴进 wiki，都不用再截图拼接。

---

## 它解决什么问题

日常用 DSH 排查问题、做分析、写方案，结果往往散在会话里。要把一次会话留存或交付出去时，常见做法都不太合适：

| 常见做法 | 问题 |
|---|---|
| **截图** | 长会话要拼十几张图，还截不到折叠内容 |
| **复制粘贴** | Markdown 粘出去格式全丢，表格和代码块散架 |
| **共享会话链接** | 查看方也得登录 DSH，还得有对应权限 |

装了本插件，点一下「分享」，拿到**一个 `.html` 文件**：

- 可以归档，也可以直接发出去，**双击就能打开**
- 对方**不用装任何东西，不用联网**
- 排版、深浅色、代码高亮、LaTeX 公式，跟原会话一模一样
- API Key、邮箱、内网 IP **默认自动打码**

---

## 安装完是什么样

装好并**重启 `dsh web`** 后，打开任意会话，顶部工具栏会多出一个 **「分享」** 按钮：

![分享按钮的位置](assets/install-share-button.png)

点它就会弹出导出面板，选好参数后直接下载。

---

## 导出来长什么样

导出的文件用浏览器打开就是这个样子。下面是真实导出（1 轮 / 9 条消息 / 13 次工具调用，选「完整」档）：

![导出效果](assets/screenshot-export.png)

从这张图能看出几个关键设计：

| 位置 | 说明 |
|---|---|
| **顶部摘要** | 轮次、消息数、工具调用数、导出时间、粒度、脱敏处数 —— 一眼知道文件里有什么 |
| **右侧气泡** | 你的提问，原样保留，不解析 Markdown |
| **左侧正文** | 模型回答，排版与 DSH 一致 |
| **模型名** | 每条回答上方显示所用模型 |
| **`bash` / `read` / `grep` 行** | 工具调用折成一行，**默认收起**，点开才看参数与结果 |
| **表格与代码块** | Markdown 完整渲染，不丢格式 |

工具调用默认收起这点很关键：上图那次会话有 13 次工具调用，收起后正文始终连贯可读；想查某个命令具体跑了什么，再点开那一行。

### 一轮折叠：先看结论，需要时再展开

每轮对话的顶部有一条折叠头，显示状态和耗时。默认收起 —— 长会话里你看到的始终是干净的正文：

![折叠态：已完成，用时 14秒](assets/turn-collapsed.png)

点一下，过程（思考、工具调用）就地展开，正文不动：

![展开态：工具调用逐条列出](assets/turn-expanded.png)

### 文件改动：点开右侧看 diff

轮次末尾会有一张「已编辑 N 个文件 +x −y」的卡片：

![改动卡片](assets/diff-drawer-closed.png)

点文件名，右侧滑出改动抽屉，逐行显示增删：

![diff 抽屉](assets/diff-drawer-open.png)

抽屉是纯 CSS `:target` 实现的 —— **没有一行 JavaScript**，所以离线打开、进企业邮件网关都不受影响。

想看完整一屏的效果：

<details>
<summary>展开查看整页（1280 × 3800）</summary>

<br>

<img src="assets/screenshot-export-full.png" alt="整页效果" width="760">

</details>

---

## 安装

```bash
dsh plugin --profile web add dsh-share-html --config.minimumReleaseAge=0
```

装完**重启 `dsh web`**，打开任意会话，header 上就会出现「分享」按钮。

> **`--config.minimumReleaseAge=0` 建议带上。** pnpm 默认会跳过「刚发布不久」的版本，
> 不带这个参数可能装到上一个版本。详见 [INSTALL.md 的「装到旧版怎么办」](INSTALL.md)。

<details>
<summary>其他安装方式</summary>

**从 GitHub Release 装**（预构建 tarball，不依赖 npm）：

```bash
dsh plugin --profile web add https://github.com/unknown3310v0/dsh-share-html/releases/latest/download/dsh-share-html.tgz
```

**从源码装**：

```bash
dsh plugin --profile web add github:unknown3310v0/dsh-share-html
```

</details>

完整安装指引（含内网源、离线包、排错）见 **[INSTALL.md](INSTALL.md)**。

---

## 为什么用它

- **单文件、真离线** —— 产物里零 `<script>`、零外链、零网络请求。发邮件、传网盘、放进任何地方都能打开。
- **观感对齐 DSH** —— 不是自己画一套样式，而是把 DSH 主题包的设计令牌抽成字面值内联进去，浅色/深色跟随系统。
- **LaTeX 公式** —— 模型输出里的数学公式在导出时预渲染成静态 KaTeX，含公式的会话按需内联 CSS 与 woff2 字体；产物仍然零脚本、零外链。
- **按需裁剪** —— 三档粒度：只要问答、带上思考与工具调用、或连工具结果全文一起导出。
- **默认脱敏** —— API Key、令牌、私钥、邮箱、内网 IP 自动打码，支持不可逆哈希。
- **零依赖安装** —— 发布物是预构建 JS，装的时候不需要构建，也不需要批准安装脚本。

### 和同类插件的区别：能复盘到多细

DSH 生态里做“把会话导出成 HTML”的至少有五家。**它们的共同点是“分享”：给一个人看结论。
本插件的目标是“复盘”：事后能查清当时到底执行了什么命令、返回了什么、改了哪个文件的哪几行。**

差别落在这三件事上，都按各家 README 的原话对照：

| | 工具调用 | 工具结果 | 编辑文件 |
|---|---|---|---|
| **本插件（完整档）** | 名称 + **参数逐字段列出**（`command` / `path` / `query` …） | **全文**，长内容可续读 | 改动卡片，**点开看逐行 diff** |
| [dsh-share](https://github.com/hellodigua/dsh-share) | 「保留 … **工具调用摘要**」 | — | — |
| [dsh-session-share](https://github.com/osman3n/dsh-session-share) | 有（导出为转录稿） | 有 | 无 diff 预览 |
| [dsh-plugin-session-share](https://github.com/cjxiao0718/dsh-plugin-session-share) | 有，可折叠 | 有 | 无 diff 预览 |
| [dsh-session-share](https://github.com/PretttyC/dsh-session-share) | 有（转录稿） | 有 | 无 diff 预览 |

具体到“当你需要复盘时”：

- **命令参数不压缩。** `bash` 调用的 `command`、`read` 的 `path`、搜索的 `query` 都按字段逐条列出，
  不是一行摘要。**打开工具卡片，看到的就是当时发出去的那条命令。**
- **结果保留全文。** 「工具结果」开着时是完整输出；关掉才退化成一行 `共 N 行 / M 字符` 的摘要——
  摘要是一种可选的裁剪，不是默认。
- **文件改动能逐行看。** 轮次末尾的「已编辑 N 个文件」卡片点文件名，右侧滑出该文件的 unified diff，
  带行号与增删配色。这是纯 CSS `:target` 实现的，**没有一行 JavaScript**。
- **图片既在文件里，又不出网。** 用户上传的图和 AI 生成的图以缩略图内嵌（data URI），点击看大图。
  产物仍然零外链、零网络请求，能原样发进企业邮件网关。

> **客观说明，避免夸大**
>
> - 「零脚本、零外链」不是本插件独有：[dsh-session-share](https://github.com/osman3n/dsh-session-share)
>   与 [dsh-session-share](https://github.com/PretttyC/dsh-session-share) 同样做到了。
>   本插件的不同在于**在零外链的前提下仍然内嵌图片**——上述两家按各自 README，
>   附件只显示名称与类型，或走 PNG 长图，不内嵌图片字节。
> - 脱敏这件事 [dsh-plugin-session-share](https://github.com/cjxiao0718/dsh-plugin-session-share)
>   做得更细：它公开了 12 条确定性规则清单。本插件提供开关与掩码模式，但不逐条公开。
> - 若你要的是长图或 Markdown，[dsh-share](https://github.com/hellodigua/dsh-share) 更合适——
>   它导出 PNG 与 Markdown，不是自包含 HTML。
>
> 以上均为各项目 README 的公开表述，核对时间 2026-12；细节请以对方仓库为准。

---

## 使用

点会话 header 的「分享」按钮，弹窗里选粒度、勾选要包含的内容，右侧实时预览，确认后下载。

### 三档粒度

| 档位 | 包含内容 | 典型用途 |
|---|---|---|
| **对话** | 提问 + 最终回复 | 分享结论 |
| **过程** | 再加思考、工具调用（结果只留一行摘要）、附件 | 展示推理过程 |
| **完整** | 再加工具结果全文、附件（含图片缩略图）、模型名与耗时 | 完整存档、复盘 |

三档严格递增。档位只是起点 —— 下面的开关（思考过程 / 工具调用 / 工具结果 / 附件 / 模型信息）每一项都能单独开关。

**手动改过任一开关后，档位会标为「自定义」**，并且不再高亮任何一档，这样就不会出现「明明改了，顶上还显示对话」的错觉。再点任一档位即恢复该档默认。

### 每个开关控制什么

**每个开关只管它字面承诺的那一件事** —— 下面这张表就是 `src/host/policy.ts` 的行为清单，
单测逐条锁死（`test/policy.test.ts` 的「开关：…」一组）。

| 开关 | 关闭时 | 打开时 |
|---|---|---|
| **思考过程** | 完全看不到模型推理 | 折叠的「思考过程」块，点开可见推理原文 |
| **工具调用** | 整段工具交互消失（工具结果无处可挂，一并消失） | 折叠的「工具名 + 参数摘要」 |
| **工具结果** | 只留一行摘要（`apiKey: sk-prod…（共 3 行 / 52 字符）`） | 结果正文全文 |
| **附件** | 文件条目与图片缩略图一起消失 | 文件名 + 类型 + 大小；图片显示缩略图，点击看大图 |
| **模型信息** | 轮次头不显示模型名，也**不显示耗时**（只剩「已完成 / 已中断 / 出错」） | 轮次头显示模型名与耗时 |

几条容易误会的边界，这里说清楚：

- **对话档里也能逐项打开过程，而且确实生效**。打开「思考过程」或「工具调用」后，
  对话档就不再「只留最终答案」，而是按时间线整段导出（开关副标题会提示
  「对话档会按时间线整段导出」）。关掉这些开关，又回到只看结论。
- **「工具结果」依赖「工具调用」**。关掉工具调用后，工具结果开关会置灰并提示「需先打开「工具调用」」——
  不是坏了，是结果本来就要挂在工具卡片上。
- **图片是附件的一种**，没有独立的图片开关。关掉「附件」= 关掉文件条目 + 关掉缩略图，
  产物里也不会再内嵌任何图片字节（这是想让「附件：不含内容」这句话成立）。
- **耗时归「模型信息」**。关掉它，「已完成，用时 2分26秒」退化成「已完成」；
  会话正在跑的那一轮，「已用 1 分 0 秒」也一并消失。
- **折叠头（完整档那个可收起的过程容器）与「模型信息」无关**。它由档位决定，
  关掉模型信息不会让过程变成一排收不起来的卡片。

> **关于「检索结果」和「深度研究」**：这两个开关曾经存在，v0.3.1 起已从界面上移除。
> 它们的渲染与裁剪逻辑都已写好，但 DSH 的事件流里没有对应的结构化事件 ——
> 检索结果目前表现为普通的工具结果，深研过程也没有独立事件（DESIGN 记为待确认项 O2）。
> 摆一个拨动后毫无变化的开关，比不摆更让人困惑，所以先收起；
> 契约层仍然接受这两个字段（老客户端传过来不会报错），等 DSH 补上事件形态后加回界面即可。

### 选择轮次

会话很长时，可以只导出其中几轮。展开「导出轮次」后按轮勾选：

- 每行显示该轮的用户提问摘要、回复条数、工具调用次数
- **默认全选**；全选时请求里不带轮次过滤，会话后续新增的轮次也会一并包含
- 支持「全选 / 全不选」；一轮都不选时下载按钮会禁用
- 选中的轮次在产物里会重新编号为 1、2、3…

### 脱敏

默认开启。内置 14 类模式，命中后替换为 `[REDACTED]`：

| 类别 | 覆盖 |
|---|---|
| 模型密钥 | OpenAI / Anthropic / Google / AWS / Slack 令牌 |
| 通用密钥 | 私钥块、Authorization 头、Bearer 令牌、JWT、数据库连接串中的凭据 |
| 高熵串 | 长十六进制串 |
| 个人信息 | 邮箱地址、内网 IP |
| 代码托管 | GitHub PAT |

两种模式：`mask`（替换成 `[REDACTED]`，默认）和 `mask-hash`（不可逆哈希，同一值结果一致，便于对照）。

关闭脱敏时，产物 meta 与页脚都会标记 `unredacted`，并且在弹窗里需要二次确认。

### 想看三档的实际差别

打开 **[示例对比页](docs/example-compare.html)**：同一段会话（排查订单服务超时）用三档各导一次，并排展示。

也可以单独打开：

- [对话档](docs/example-conversation.html) —— 只有两轮问答
- [过程档](docs/example-process.html) —— 多出思考、工具调用、附件；工具结果只剩一行摘要
- [完整档](docs/example-full.html) —— 工具结果全文，消息头带模型名

> 想直观看出区别，请用**用过工具**的会话（让模型读过文件、跑过命令）。只有纯问答的会话，
> 大部分开关没有可显示的内容，三档看起来会几乎一样 —— 这是正确的，不是开关失灵。

---

## 产物长什么样

- 单个 `.html` 文件，文件名 `share-{标题slug}-{id8}-{yyyymmdd-HHmm}.html`
- 无 `<script>`、无 `<link>`、无 `<img>` 外链
- 深浅主题跟随系统偏好
- 文件附件只显示名称 / 类型 / 大小，不含字节内容
- 每轮末尾的「已编辑 N 个文件 +x −y」摘要可展开查看逐文件行数（受上面的限制影响）

---

## 已知限制

- **仅 Web**：`dsh.client.platform` 为 `web`，暂不支持其他端。
- **locale 未接线**：`locale/*.json` 已备好，但界面文案目前是中文硬编码，非中文用户看到的是中文。
- **体积**：「完整」档产物中约 90% 是工具结果原文（这本就是该档的定义）。几十轮带大量工具调用的会话可到数百 KB；只要结论请选「对话」档。
- **数学资产体积**：包含公式的导出会额外内联约 360KB 的 KaTeX 样式与 woff2 字体（仅在真的出现公式时；无公式的产物不变）。
- **公式渲染范围**：只处理 Markdown 区域（助手正文、思考、工具结果等）；用户消息按纯文本显示，不解析公式。行内公式需写在同一行，跨行请用 `$$` 块级公式。
- **邮件里的公式**：如果邮件客户端剥离 `<style>` 或 `@font-face`，公式可能排版异常或同时露出 MathML 文本；离线浏览器打开是主场景。
- **文件改动摘要受限于 Host 内存**：DSH 的 `workspace/changes` 事件只记录轮次号，改动明细缓存在 Host 进程内存里。重启 DSH 后再导出旧会话，这一块拿不到（此时不显示，而不是显示成「没有改动」）。

---

## 开发

```bash
npm install          # devDependencies：esbuild、katex（固定 0.18.7）
npm run build        # 把 src/host 打包成 lib/kernel.js
npm test             # 275 条测试
```

测试框架用 Node 内置 `node:test`；`npm install` 后即可运行（Markdown 渲染依赖 katex）。`build` 另外需要 esbuild，KaTeX 在构建期内联进内核。

<details>
<summary>项目结构</summary>

```
src/host/          纯函数内核（唯一真源）
  model.ts         会话模型：可辨识联合的块类型
  project.ts       事件 → 模型
  policy.ts        三档预设 + 逐项开关
  redact.ts        脱敏（mask / mask-hash）
  md.ts            Markdown → HTML，先转义再生产标签
  math.ts          KaTeX 预渲染（TeX → 静态 HTML / MathML）
  math-assets.ts   KaTeX CSS 与 woff2 字体的按需内联
  highlight.ts     极简代码高亮
  html.ts          HTML 装配：零 script、零外链
  session.ts       接入 ctx.sessionQuery
  contract.ts      手写严格校验
lib/
  index.js         Host 半：注册 /api/share-html/* 路由
  kernel.js        构建产物（勿手改）
  client.js        浏览器半：header 按钮 + 弹窗 + 下载
test/              275 条测试
scripts/
  build.mjs        内核打包
  snapshot-tokens.mjs  从 DSH 主题包抽取设计令牌
  replay.ts        拿真实会话日志回放
  publish-npm.sh   发 npm 并校验 registry 上的包
  release.sh       建 GitHub Release，资产取 npm 上那一份
```

⚠️ `lib/kernel.js` 是构建产物，改逻辑要改 `src/host/` 再重新 build。

</details>

---

## 相关文档

- [INSTALL.md](./INSTALL.md) —— 安装指引：三种装法、排错、版本说明
- [DESIGN.md](./DESIGN.md) —— 设计文档：需求、数据模型、阶段划分
- [DEV.md](./DEV.md) —— 本地开发、热更新、发版流程
- [CONVENTIONS.md](./CONVENTIONS.md) —— 提交与发版约定、踩坑记录
- [KNOWN-ISSUES.md](./KNOWN-ISSUES.md) —— 已知问题清单
- [PUBLISHING.md](./PUBLISHING.md) —— 发布与 GitHub Release
- [CONTRIBUTING.md](./CONTRIBUTING.md) —— 贡献流程与 CI 约定
- [SECURITY.md](./SECURITY.md) —— 安全问题报告
- [docs/MARKET.md](./docs/MARKET.md) —— 插件市场条目与更新

## 许可

[MIT](./LICENSE)
