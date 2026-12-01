# dsh-share-html

**[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 会话导出插件** —— 把一次对话导出成**单个自包含 HTML 文件**，观感与原会话一致，双击即可离线打开。

分享给别人、存档复盘、贴进 wiki，都不用再截图拼接。

![导出的 HTML 效果](assets/screenshot-export.png)

## 为什么用它

- **单文件、真离线** —— 产物里零 `<script>`、零外链、零网络请求。发邮件、传网盘、放进任何地方都能打开。
- **观感对齐 DSH** —— 不是自己画一套样式，而是把 DSH 主题包的设计令牌抽成字面值内联进去，浅色/深色跟随系统。
- **按需裁剪** —— 三档粒度：只要问答、带上思考与工具调用、或连工具结果全文一起导出。
- **默认脱敏** —— API Key、令牌、私钥、邮箱、内网 IP 自动打码，支持不可逆哈希。
- **零依赖安装** —— 发布物是预构建 JS，装的时候不需要构建，也不需要批准安装脚本。

## 安装

```bash
dsh plugin --profile web add dsh-share-html
```

装完**重启 `dsh web`**，打开任意会话，header 上会出现「分享」按钮。

<details>
<summary>其他安装方式</summary>

从 GitHub Release（预构建 tarball，不依赖 npm）：

```bash
# 把 <版本> 换成 releases 页上的最新 tag，例如 v0.1.1
dsh plugin --profile web add https://github.com/unknown3310v0/dsh-share-html/releases/download/<版本>/dsh-share-html-<版本去掉v>.tgz
```

可以直接从源码：

```bash
dsh plugin --profile web add github:unknown3310v0/dsh-share-html
```

</details>

## 使用

点会话 header 的「分享」按钮，弹窗里选粒度、勾选要包含的内容，右侧实时预览，确认后下载。

### 三档粒度

| 档位 | 包含内容 | 典型用途 |
|---|---|---|
| **对话** | 提问 + 最终回复 | 分享结论 |
| **过程** | 再加思考、工具调用、检索结果 | 展示推理过程 |
| **完整** | 再加工具结果全文、附件、模型信息 | 完整存档、复盘 |

三档严格递增。档位只是起点 —— 下面的开关（思考过程 / 工具调用 / 工具结果 / 附件 / 模型信息）每一项都能单独开关。

**手动改过任一开关后，档位会标为「自定义」**，并且不再高亮任何一档，这样就不会出现「明明改了，顶上还显示对话」的错觉。再点任一档位即恢复该档默认。

### 每个开关控制什么

| 开关 | 关闭时 | 打开时 |
|---|---|---|
| **思考过程** | 完全看不到模型推理 | 折叠的「思考过程」块，点开可见推理原文 |
| **工具调用** | 整段工具交互消失 | 折叠的「工具名 + 参数摘要」 |
| **工具结果** | 只留一行摘要（`共 3 行 / 52 字符`） | 结果正文全文 |
| **附件** | 不显示文件条目 | 文件名 + 类型 + 大小（不含内容）|
| **模型信息** | 轮次头只显示状态与耗时 | 轮次头多一个模型名 |

> **关于「检索结果」和「深度研究」**：这两个开关曾经存在，v0.3.1 起已从界面上移除。
> 它们的渲染与裁剪逻辑都已写好，但 DSH 的事件流里没有对应的结构化事件 ——
> 检索结果目前表现为普通的工具结果，深研过程也没有独立事件（DESIGN 记为待确认项 O2）。
> 摆一个拨动后毫无变化的开关，比不摆更让人困惑，所以先收起；
> 契约层仍然接受这两个字段（老客户端传过来不会报错），等 DSH 补上事件形态后加回界面即可。

### 想看三档的实际差别

打开 [示例对比页](docs/example-compare.html)：同一段会话（排查订单服务超时）用三档各导一次，并排展示。

也可以单独打开：

- [对话档](docs/example-conversation.html) —— 只有两轮问答
- [过程档](docs/example-process.html) —— 多出思考、工具调用、附件；工具结果只剩一行摘要
- [完整档](docs/example-full.html) —— 工具结果全文，轮次头带模型名

> 想直观看出区别，请用**用过工具**的会话（让模型读过文件、跑过命令）。只有纯问答的会话，
> 大部分开关没有可显示的内容，三档看起来会几乎一样 —— 这是正确的，不是开关失灵。

### 轮次头与折叠

每轮的助手输出与 DSH 原会话结构一致：

```
已完成，用时 9分52秒  ⌄        ← 轮次头，默认展开
  明白了：<details> 的容器边界搞错了…     ← 正文，直接可见
  ▸ 调用 2 次工具  bash                  ← 工具调用，默认收起
  根因找到了…                            ← 继续的正文，直接可见
  ▸ 调用 1 次工具  read
  ……
```

两层折叠，各管各的：

| 折叠项 | 默认 | 展开后 |
|---|---|---|
| **轮次头**（已完成，用时 X） | 展开 | 该轮的全部内容 |
| **调用 N 次工具** | 收起 | 每次调用的参数与结果 |

两条硬规则，都来自 DSH 的做法：

1. **助手回复永远不被折叠**。折叠的是过程，回复必须直接可见 ——
   DSH 文档对它的几种展示模式都是这个约定（"fold … while keeping every Assistant reply visible"）。
   收起轮次头是读者主动选择跳过这一轮，不是我们偷偷把回答藏起来。
2. **过程里不再套第三层**。同一段连续的工具调用聚合成一个「调用 N 次工具」，
   展开就是参数和结果；不会出现「轮次 → 过程 → 工具」要点三次才看到一行输出。

- 状态来自 `turn/end` 的 `reason.kind`（已完成 / 已中止 / 失败 / 已取消）
- 耗时是该轮从开始到结束的实际时长；没有 `turn/end` 的会话不显示轮次头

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

## 产物长什么样

- 单个 `.html` 文件，文件名 `share-{标题slug}-{id8}-{yyyymmdd-HHmm}.html`
- 无 `<script>`、无 `<link>`、无 `<img>` 外链
- 深浅主题跟随系统偏好
- 文件附件只显示名称/类型/大小，不含字节内容

## 已知限制

- **仅 Web**：`dsh.client.platform` 为 `web`，暂不支持其他端。
- **locale 未接线**：`locale/*.json` 已备好，但界面文案目前是中文硬编码，非中文用户看到的是中文。
- **体积**：「完整」档产物中约 90% 是工具结果原文（这本就是该档的定义）。几十轮带大量工具调用的会话可到数百 KB；只要结论请选「对话」档。

## 开发

```bash
npm install          # 只有一个 devDependency：esbuild
npm run build        # 把 src/host 打包成 lib/kernel.js
npm test             # 197 条测试
```

测试只需 Node 内置 `node:test`，但 `build` 需要 esbuild。

<details>
<summary>项目结构</summary>

```
src/host/          纯函数内核（唯一真源）
  model.ts         会话模型：可辨识联合的块类型
  project.ts       事件 → 模型
  policy.ts        三档预设 + 逐项开关
  redact.ts        脱敏（mask / mask-hash）
  md.ts            Markdown → HTML，先转义再生产标签
  highlight.ts     极简代码高亮
  html.ts          HTML 装配：零 script、零外链
  session.ts       接入 ctx.sessionQuery
  contract.ts      手写严格校验
lib/
  index.js         Host 半：注册 /api/share-html/* 路由
  kernel.js        构建产物（勿手改）
  client.js        浏览器半：header 按钮 + 弹窗 + 下载
test/              197 条测试
scripts/
  build.mjs        内核打包
  snapshot-tokens.mjs  从 DSH 主题包抽取设计令牌
  replay.ts        拿真实会话日志回放
```

⚠️ `lib/kernel.js` 是构建产物，改逻辑要改 `src/host/` 再重新 build。

</details>

## 相关文档

- [DESIGN.md](./DESIGN.md) —— 设计文档：需求、数据模型、阶段划分
- [HANDOFF.md](./HANDOFF.md) —— 发布交接：路线、市场规则、已知缺口

## 许可

[MIT](./LICENSE)
