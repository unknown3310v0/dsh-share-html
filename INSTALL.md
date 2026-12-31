# dsh-share-html 安装指引

> 把 DSH 的一次对话导出成**单个 HTML 文件**，双击就能打开，观感与原会话一致。
>
> 适用版本：DSH `>=0.2.0-rc.1 <0.5.0-0` ｜ 当前插件版本：`0.8.0`

---

## 这个插件解决什么问题

日常用 DSH 排查问题、做分析、写方案，结果往往散在会话里。要把一次会话留存或交付时，
常见做法都不太合适：

- **截图**：长会话要拼十几张图，还截不到折叠内容
- **复制粘贴**：Markdown 粘贴出去格式全丢，表格和代码块散架
- **共享会话链接**：查看方也要登录 DSH，还得有对应权限

装了本插件后，点一下「分享」按钮，得到**一个 `.html` 文件**：

- 可直接归档，或用任何方式发送出去，打开时双击即可
- 不用装任何东西，不用联网
- 排版、深浅色、代码高亮都跟原来一样
- API Key、邮箱、内网 IP 默认自动打码

---

## 安装好之后长什么样

重启 `dsh web` 后打开任意会话，会话顶部工具栏上会多出一个 **「分享」** 按钮
（在「创造模式」那一排的右侧）：

![分享按钮的位置](assets/install-share-button.png)

点它就会弹出导出面板，选好参数后直接下载。

---

## 导出效果

导出的文件用浏览器打开就是这个样子。下面这张是真实导出（1 轮 / 9 条消息 /
13 次工具调用，选「完整」档）：

![导出效果](assets/screenshot-export.png)

从这张图能看到插件的几个关键设计：

| 位置 | 说明 |
|---|---|
| 顶部摘要 | 轮次、消息数、工具调用数、导出时间、粒度、脱敏处数，一眼知道文件里有什么 |
| 右侧气泡 | 你的提问，原样保留，不解析 Markdown |
| 左侧正文 | 模型回答，排版与 DSH 一致 |
| 模型名 | 每条回答上方显示所用模型 |
| `bash` / `read` / `grep` 行 | 工具调用折成一行，**默认收起**，点开才看参数与结果 |
| 表格与代码块 | Markdown 完整渲染，不丢格式 |

工具调用默认收起这点很重要：上图的会话有 13 次工具调用，收起后正文始终连贯可读；
需要查某个命令具体跑了什么，再点开那一行。

<details>
<summary>展开查看整页效果（1280 × 3800）</summary>

<br>

<img src="assets/screenshot-export-full.png" alt="整页效果" width="760">

</details>

---

## 和市面上的 HTML 分享插件比

插件市场里有 30 多个会话导出类插件。同样导出成 HTML 的那几个，**真正的差别在“能复盘到多细”**——
零脚本、零外链是底线，不是特长。

| | 常见做法 | 本插件 |
|---|---|---|
| **工具调用** | 只留一行摘要 | **参数逐字段列出**：`command` / `path` / `query` 都在，看到的就是当时发出去的那条命令 |
| **工具结果** | 截断或摘要 | **全文**；关掉开关才退化成 `共 N 行 / M 字符` 的一行摘要 |
| **编辑文件** | 一句话带过 | **改动卡片 + 点开看逐行 diff**（纯 CSS `:target`，零 JS） |
| **图片** | 不内嵌，只显示文件名 | **缩略图内嵌（data URI），点击看大图**，产物仍零外链 |
| **脚本 / 外链** | 有的带 `<script>` 或引 CDN | 零脚本、零外部请求（**多家共有，不算差异**） |
| **样式来源** | 自己写一套 CSS | 从 DSH 主题抽令牌，观感一致 |

同类逐条对照（含各家 README 原文与仓库链接）见
[README.md 的「和同类插件的区别」](./README.md#和同类插件的区别能复盘到多细)。

### 零脚本为什么重要

带 JS 的 HTML 在正式场合经常发不出去：

- 邮件网关拦截带脚本的附件
- 内网文档系统/网盘直接拒绝
- 终端安全软件可能弹警告

我们的产物 `grep -c '<script'` 结果是 **0**，任何渠道都能过。

要说明的是：这一点 [dsh-session-share](https://github.com/osman3n/dsh-session-share)
与 [dsh-session-share](https://github.com/PretttyC/dsh-session-share) 也做到了。
对本插件而言，它的价值在于**让“内嵌图片”和“零外链”能同时成立**——
不少插件为了守住零外链，干脆放弃内嵌图片，只显示文件名。

### 零外部请求

没有 CDN、字体、图片外链。断网、飞行模式、隔离环境都能正常打开，
也不会因为访问某个域名而留下访问记录。

### 样式为什么能对齐

颜色、圆角、字体、间距是从 DSH 主题包抽出的**字面值快照**（构建时生成，带版本号），
不是自己画的。产物里 `var(--dsw-*)` 残留为 **0** —— 那些变量只在宿主页面内有效。

### 另外两点

- **脱敏默认开**：14 类密钥/邮箱/内网 IP 自动打码，关闭需二次确认
- **粒度可选**：对话 52KB / 过程 104KB / 完整 192KB（16 轮实测），还能只导指定轮次

### 什么时候别用它

要长图发微信 → 用截图类；要二次编辑 → 用 Markdown 类；要实时看 → 用在线分享类；
要 PDF → 浏览器打开后「打印 → 另存为 PDF」。

---

## 系统要求

| 项 | 要求 |
|---|---|
| DSH 版本 | `0.2.0-rc.1` ~ `0.4.x` |
| Node.js | ≥ 20 |
| 端 | Web 版（`dsh web`） |

> 检查 DSH 版本：`dsh --version`

---

## 安装

### 方式一：npm（推荐，需内网权限）

公司内网 npm 源已代理本包，无需额外配置：

```bash
dsh plugin --profile web add dsh-share-html --config.minimumReleaseAge=0
```

最后那个参数**不要省**，原因见下面的「装到旧版怎么办」。

装了旧版（0.4.x 及更早）的同事，用同一条命令覆盖即可升级，不需要先卸载。

### 装到旧版怎么办

如果装完发现版本不对，不是 npm 的 latest 标签错了，是 **pnpm 的「最短发布时长」保护**
（`minimumReleaseAge`）在起作用：新版本发布不满一定时间，pnpm 会跳过它、装上一个更老的版本。
这样能防住上游投毒，但对我们这种「刚发完就想让同事用」的场景正好卡住。

排查与解决：

```bash
# 1. 看实际装的是哪个版本
dsh plugin --profile web why dsh-share-html

# 2. 确认 registry 上的 latest
npm view dsh-share-html@latest version

# 3. 用 --config.minimumReleaseAge=0 重装，关掉这个保护
dsh plugin --profile web add dsh-share-html --config.minimumReleaseAge=0
```

想一次性全局关掉（会同时影响你装的所有包，自行取舍）：

```bash
npm config set minimum-release-age 0
```

### 关于版本号

本包历史上一天内连发过很多版本，npm 上 0.0.x～0.5.x 都还留着（npm 不允许删除已发布超过
72 小时的版本）。这些版本都已打上 **deprecated** 标记，`npm view <版本> deprecated` 能看到
提示，但它们**仍然可以被显式安装**，也可能被上面说的 `minimumReleaseAge` 保护间接选中。

所以：

| 你想做什么 | 用这条命令 |
|---|---|
| 装最新版（推荐） | `dsh plugin --profile web add dsh-share-html --config.minimumReleaseAge=0` |
| 固定版本、可复现 | `dsh plugin --profile web add dsh-share-html@0.8.0` |
| 明确要旧版（不推荐） | `dsh plugin --profile web add dsh-share-html@0.4.1` |

**看到 `@0.4.x` 之类的版本号出现在任何文档或同事的命令行里，都当作笔误。** 0.4.x 存在
已知的轮次折叠错乱问题，导出的 HTML 会把不相关的轮次折到一起。

如果已经装了旧版，升级就是再执行一次上面的命令，然后重启 `dsh web`。

### 方式二：指定源安装（若方式一拉不到）

`dsh plugin` 把参数原样转发给 pnpm，所以 `--registry` 写在**包名之后**：

```bash
dsh plugin --profile web add dsh-share-html --config.minimumReleaseAge=0 \
  --registry https://artxa.zte.com.cn/artifactory/api/npm/public-npm-remote/
```

> 如果提示 corepack 要下载 pnpm 且失败（406），说明你本机 pnpm 是 corepack 按需拉取的、
> 而内网源上没有 pnpm 二进制。先让 pnpm 独立可用再重试：
> `npm i -g pnpm`，或临时切回公网源装好 pnpm。

### 方式三：离线包（无内网 npm 权限时）

向插件维护者索取 `dsh-share-html-0.8.0.tgz`，或从 GitHub Release 下载：

```
https://github.com/unknown3310v0/dsh-share-html/releases
```

然后本地安装：

```bash
dsh plugin --profile web add /path/to/dsh-share-html-0.8.0.tgz
```

---

## 装完必须先重启

插件在 DSH 启动时加载，**装完不重启不会生效**。

```bash
# 停掉当前 dsh web（Ctrl+C），然后重新启动
dsh web
```

---

## 怎么确认装好了

重启后打开任意会话，看会话顶部工具栏：

- ✅ **出现「分享」按钮** → 安装成功
- ❌ 没有按钮 → 看下面「常见问题」

点一下「分享」，应该弹出对话框：

- 左侧：分享粒度（对话 / 过程 / 完整）、导出轮次、内容开关、脱敏设置
- 右侧：实时预览
- 底部：「下载 .html」

---

## 使用方法

### 基本流程

1. 打开要导出的会话
2. 点「分享」
3. 选粒度和内容
4. 点「下载 .html」

### 三种粒度怎么选

| 粒度 | 包含内容 | 什么时候用 |
|---|---|---|
| **对话** | 只含提问和最终回复 | 只需要结论，体积最小 |
| **过程** | 再加思考过程、工具调用（只留摘要） | 展示推理思路、说明结论是怎么来的 |
| **完整** | 再加工具结果全文、附件、模型信息 | 存档复盘、交接排查过程 |

**体积参考**（实测一个 16 轮、含 73 次工具调用的排查会话）：

| 粒度 | 大小 | 说明 |
|---|---|---|
| 对话 | 52 KB | 只含问答，最省 |
| 过程 | 104 KB | 加上工具调用摘要 |
| 完整 | 192 KB | 工具结果全文都在里面 |

只需要结论时选「对话」即可；含大量命令输出的会话，完整档会明显更大。

### 只导出其中几轮

会话很长但只有中间几轮有用时：

1. 展开「导出轮次」
2. 取消不需要的轮次
3. 右侧预览会立刻更新

默认全选。一轮都不选时下载按钮会禁用。

### 内容开关

| 开关 | 关掉后 |
|---|---|
| 思考过程 | 看不到模型的推理内容 |
| 工具调用 | 整段工具交互消失 |
| 工具结果 | 只留一行摘要（如「共 12 行 / 184 字符」） |
| 附件 | 不显示文件条目 |
| 模型信息 | 消息头不显示模型名 |

手动改动任一开关后，粒度会标记为「自定义」，再点任一档位可恢复该档默认。

### 脱敏（默认开启）

自动打码 14 类内容：OpenAI / Anthropic / AWS / Google / Slack 密钥、私钥块、JWT、
Bearer 令牌、数据库连接串凭据、GitHub PAT、长十六进制串、邮箱、内网 IP。

**关闭脱敏的后果**：原始文本会原样写进文件。关闭后会弹出二次确认，
产物里也会标记 `unredacted`。

> ⚠️ 自动脱敏是**尽力而为**，不能保证 100% 命中。对外发送前请通读一遍。

---

## 常见问题

### 装完没看到「分享」按钮

按顺序排查：

**1. 有没有重启 `dsh web`？**
插件只在启动时加载，不重启不生效。

**2. 确认插件真的装上了**

```bash
ls ~/.dsh/profiles/web/node_modules/dsh-share-html
```

目录不存在说明没装成功。

**3. 看 DSH 启动日志**

启动时应该出现这行：

```
[dsh-share-html] host half ready on /api/share-html/* (methods: share-html/capabilities, ...)
```

没有这行说明 Host 半没加载。

**4. 检查版本兼容**

```bash
dsh --version
```

需要满足 `engines.dsh` 的版本（当前支持 `0.2.0-rc.1` ~ `0.4.x`）。DSH `0.5.0` 及以上暂不支持。

### 报错 `Unknown file extension ".ts"`

插件版本过旧或装错包。重新安装最新版：

```bash
dsh plugin --profile web add dsh-share-html --config.minimumReleaseAge=0
```

### 点「分享」报错「传输失败」

Host 半没加载或 API 通道被拦截。

1. 确认启动日志里有 `host half ready`
2. 检查是否同时装了其他代理 `/api` 的插件（如某些网关类插件），冲突时先禁用它们

### 下载的文件打不开 / 显示空白

- 确认用浏览器打开（Chrome / Edge / Firefox），而不是文本编辑器
- 文件应该是 `.html` 后缀，大小不为 0

### 导出内容比预期少

- 选了「对话」粒度：「过程」和「完整」才包含思考、工具等
- 用了轮次筛选：检查是否取消了部分轮次
- 会话本身内容被 DSH 截断：事件过多时只导出前 10000 条，产物里会有警告

### 内网 npm 拉不到包

用方式二显式指定源，或改用方式三的离线包。

---

## 卸载

```bash
dsh plugin --profile web remove dsh-share-html
```

然后重启 `dsh web`。

---

## 反馈

发现问题请附带：

1. `dsh --version` 和插件版本
2. DSH 启动日志里 `dsh-share-html` 相关的行
3. 出错时浏览器控制台（F12 → Console）的报错
4. 能复现的话，导出文件里出问题的片段

---

## 附：源码与文档

插件仓库：https://github.com/unknown3310v0/dsh-share-html

- 设计文档：[DESIGN.md](DESIGN.md)
- 发布流程：[HANDOFF.md](HANDOFF.md)
- 三档对比示例：[docs/example-compare.html](docs/example-compare.html)

本插件只读取当前会话内容，不上传任何数据，导出文件不含脚本、不加载任何外部资源。
