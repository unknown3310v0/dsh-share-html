# 已知问题清单

> 记录还没有修、或者修得不彻底的问题。修好的会被移走并在 CHANGELOG/commit 里留痕。

---

## ✅ 已修 — 对话档下拨开关，预览几乎没反应（0.7.1）

**现象**：弹窗默认落在「对话」档。用户在这个档位里逐项拨开关，除了「模型信息」
（以及有附件时的「附件」）之外，**思考过程 / 工具调用 / 工具结果 拨了都没有任何变化**。

**根因（两层叠加）**：

1. **渲染层的行级过滤压过了逐项开关**。`html.ts` 里「对话档 → 只保留 answer / ask / changes 三类行」
   是无条件执行的：即便用户在对话档里打开了 `toolCalls`，模型里的工具块也会在这一步被整行丢掉。
   报告里说「只有模型信息有体现」正是这个过滤的漏网之鱼（模型名在轮次头，不在被过滤的行里）。
2. **渲染层拿不到「用户到底要不要过程」这个信息**。`renderHtml` 只收到 `finalAnswerOnly`
   这个由档位推导出来的布尔值，看不到 `reasoning` / `toolCalls` 的真实取值。

**修复**：

- `html.ts`：`visibleRows` 的判定从「档位说了算」改成「档位 + 用户显式选择一起说了算」——
  `dropMiddleReplies = finalAnswerOnly && !(reasoning || toolCalls)`。
  用户一旦要过程，就按时间线整段导出，中间回复也一并保留。
- `index.ts`：把 `reasoning` / `toolCalls` 一并交给 `renderHtml`（新增两个 `RenderMeta` 输入）。
- `lib/client.js`：开关的「当前有效值」缺键时回落到档位默认（`includeValue()`），
  不再把 `undefined` 当成开；对话档里已打开的过程开关，副标题提示「对话档会按时间线整段导出」。

**回归测试**：`test/html.test.ts`「对话档里打开过程开关后，过程行不能被「只留最终答案」吃掉」、
「对话档里打开模型信息：轮次头出现模型名」；`test/policy.test.ts` 2 条；
`test/session.test.ts`「对话档里逐个打开开关，正文都要有对应变化」端到端一条。

---

## ✅ 已修 — 五个工具开关与预览不对应（0.6.1）

**现象**：弹窗左下的 5 个开关，拨动后预览的变化与开关的字面承诺对不上。逐条：

| 开关 | 修之前 | 根因 | 修之后 |
|---|---|---|---|
| **模型信息** | 只控模型名，耗时永远可见 | `modelMeta` 只 `delete msg.model`；耗时在 `renderTurnProcessHeader` / `renderOpenBanner` 里无条件输出 | 新增派生值 `modelDuration`（≡ `modelMeta`），折叠头与运行横幅都受它控制 |
| **工具结果** | 过程档 = 正文 + 「已按所选粒度截断」；**完整档关了没反应** | 「一行摘要」的实现被覆盖成通用 `clip(result, toolResultChars)`，而完整档该值是 0（=不截断） | 关掉一律走 `summarize()` 一行摘要，且不设 `truncated` 标记（不再误报"被截断"） |
| **工具调用** | 关掉后工具结果一起消失，但界面上「工具结果」开关仍是可拨的 | 这是正确行为，但 UI 没表达依赖 | 父开关关掉时子开关置灰 + 「需先打开「工具调用」」 |
| **附件** | 关掉后图片缩略图照常显示 | `images` 是独立开关且默认恒真，界面上没有它 | `images` 收敛成派生值 ≡ `files`；关附件时 Host 连图都不抓 |
| **思考过程** | — | — | 行为与文案一致，只补了测试 |

**顺带修掉的四处实现问题**（都属于"看起来像开关失灵"）：

1. **`foldProcess` / `finalAnswerOnly` 两个开关在 Web 侧根本没生效** ——
   Client 只发那 5 个键，Host 也不透传。现在契约层接受、Host 透传、`exportSession` 强制按 include 落地
   （覆盖了 `src/host/index.ts` 里「调用方不该通过 meta 绕过策略层」的那条注释）。
2. **完整档下折叠头收起无效** —— `renderOpenBanner` 的横幅插在 `details` 与 `.turn-flow` 之间，
   打断了相邻兄弟选择器。横幅已移到折叠头**之前**。
3. **同一进程连渲两份产物时 diff 抽屉 id 会漂移** —— 计数器只增不减，第二次渲染的 id 与第一次不同，
   测试不可复现。改为每次 `renderHtml()` 归零（`resetDomIds()`）。
4. **关掉脱敏、点过「我已了解」之后，拨任何开关预览都不刷新** ——
   `if (!redact && needConfirm) return` 把后续渲染全挡住了。改成 ref 记录"已确认"。
5. **用户消息的图片容器 `.user-media` 没有任何样式** —— 缩略图横跨整行，把右对齐的用户消息撑成左对齐。
   补了 CSS；顺带把图片放大层层级提到 90（原 60 与 diff 抽屉 40 的层叠关系表述不清）。

**回归测试**：`test/policy.test.ts` 新增「开关：…」8 条（含"完整档关工具结果必须真的变"、
"关附件时图片一起消失"、"images 不能脱离 files 单独打开"、"对话档 finalAnswerOnly 解不开"），
`test/html.test.ts` 新增 2 条耗时用例（含运行横幅打断折叠结构的回归），
`test/contract.test.ts` 2 条，`test/session.test.ts` 3 条（foldProcess 真生效、可选服务缺失不崩、模型信息连带耗时）。

---

## 🔴 P0 — 归轮逻辑错误（用户能直接看到"折叠轮次错乱"）

**状态：已定位根因，未修。** 这是 0.4.x 时代就被报告过的「HTML 折叠轮次错误」，
之前两次尝试（`ce5edf8`、`68a1629`）都改在**显示层**，而真正错在**归轮层**，所以没修好。

### 复现

用真实会话事件跑 `project()`：

```
 1 │ user=有  │ 助手step=26 │ 工具= 33 │ 我需要设置一个自动化任务…
 2 │ user=无  │ 助手step= 2 │ 工具=  1 │ (无user)
 3 │ user=无  │ 助手step= 2 │ 工具=  1 │ (无user)
 4 │ user=无  │ 助手step= 5 │ 工具=  4 │ (无user)
 5 │ user=无  │ 助手step= 2 │ 工具=  1 │ (无user)   ← 实际是 7 个定时任务
 6 │ user=无  │ 助手step= 2 │ 工具=  1 │ (无user)
 7 │ user=无  │ 助手step= 2 │ 工具=  1 │ (无user)
 8 │ user=有  │ 助手step= 5 │ 工具=  8 │ 建议我单独开一个会话…
```

第 1 轮里混进了 7 个定时任务，导出的 HTML 轮次边界全乱。

### 根因（三个独立缺陷叠加）

| # | 位置 | 问题 | 后果 |
|---|---|---|---|
| **A** | `src/host/project.ts` `USER_SOURCE_KINDS = new Set(['user'])` | 17 个 `turn/start` 里有 12 个是 `schedule` 触发的，其 `user/message` 的 `source.kind === 'schedule'`，被当成"注入上下文"直接丢弃 | 定时任务轮次**没有用户气泡**，看不出是定时触发的 |
| **B** | `case 'step/end': break` | 只是跳过事件，**没有清空 `current`**；而 DSH 每轮都在 `current` 上续写 | 定时任务被**并进上一轮**，轮次边界整段错位 |
| **C** | `getAssistant()` | 模型名用全局 `lastModel` 补；`request/context` 事件完全没处理 | 一轮中途切模型时，后续回复**贴错模型名** |

### 修复方向（待定）

1. **A**：`USER_SOURCE_KINDS` 增加 `'schedule'`（以及可能的 `'agent-schedule'`），但要用一个标记区分"真人输入"和"定时触发"，导出的 HTML 给定时轮次加一个小徽标（如 `定时`），而不是伪装成用户气泡
2. **B**：在 `step/end` 与 `turn/end` 上都要正确处理轮的关闭。注意 DSH 的 `assistant/message` 带 `data.turn`／`data.step`，可以**用事件里的 turn 号做归并主键**，而不是靠 `current` 指针猜 —— 更稳
3. **C**：处理 `request/context` 事件，维护 `(turn, step) → model` 映射

### 为什么不现在修

用户明确说"可以先记录下来，不一定是我说的那个 bug"——优先修更确定的附件卡片问题。
修归轮会改变导出形态，需要配合验收清单逐项过。

---

## ✅ 已修 — 用户上传文件不显示卡片（0.5.1）

**根因：字段结构读错。** DSH 会话里附件是**嵌套**的：

```jsonc
// 真实结构
{ "type": "file", "attachment": { "attachmentId": "att-abc", "name": "季度复盘.xlsx", "bytes": 48192 } }
{ "type": "image", "attachment": { "attachmentId": "att-img", "mediaType": "image/png", "bytes": 204800, "width": 1280, "height": 720, "name": "设计稿.png" } }
```

而旧代码只读 `p.name` / `p.bytes`（part 顶层）。因为 `attachment` 是唯一来源，
`name` 永远读不到 → `if (!name) { dropped++; break }` → **所有用户文件卡片静默消失**。

**为什么测试没抓到**：现有测试用的是平铺的假数据 `{type:'file', name, bytes}`，
和 DSH 真实数据不一致，等于测试在验证一个不存在的 schema。

**修复**：`projectUserMessage` 里同时读 `p.attachment.name/bytes/mediaType`，
保留对旧平铺结构的兼容；`image` 同样处理（此前完全没读 `attachment`，名字恒为 `'image'`）。

**回归测试**：`test/project.test.ts` 新增两条「真实嵌套结构」用例，
已验证**修复前必失败、修复后必通过**。

---

## ✅ 核查结论 — AI 消息里的文件卡片

**结论：AI 消息本来就不会有文件卡片，这不是 bug。**

依据（DSH 源码）：
- `dsh-attachment/src/index.ts` 的 `file` 块只由**用户附件/命令**产生
- `dsh-commands/src/index.ts:527` 是唯一构造 `type: 'file'` 的调用点，走的是命令附件路径
- AI 助手回复的 content 只含 `text` / `reasoning` / `tool-call`

**处理**：没删这条分支，改成「真出现了也能渲染」——
`collectAssistantBlocks` 里 `file` / `attachment` part 现在会生成文件卡片块，
而不是落进 `default` 被静默吞掉（防御性修复，避免将来 DSH 支持助手侧附件时又静默丢）。

---

## 待办

- [ ] 归轮逻辑重做（P0，见上）
- [x] 图片附件渲染缩略图（已做：缩略图内嵌为 data URI，仍然零外链；关「附件」时一起关掉）
- [ ] 长会话回归：120 轮 + 大量工具的导出，浏览器打开是否卡顿

---

## ✅ 已修 — 文件改动摘要（「已编辑 N 个文件」）完全不显示

**现象**：AI 回复末尾那个 `已编辑 4 个文件 +223 -6` 的卡片，在导出 HTML 里根本没有。

**根因**：`project.ts` 的 event switch 里**没有 `workspace/changes` 分支**，事件落进 `default` 被静默忽略。

**修复分两层**：

1. **数据层**：新增 `ChangesBlock` 模型 + `project()` 的 `changes` 选项；
   Host 侧 `collectChanges()` 用 `ctx.workspaceChanges.summary(sessionId, seq)`
   把每个 `workspace/changes` 事件的明细取回来。
2. **渲染层**：`renderChanges()` 产出 `<details class="changes">`，
   summary 是 `已编辑 N 个文件 +x -y`（单文件时用文件名），展开列每个文件的 `+/−`；
   二进制、超大文件分别标「二进制」「过大」；被 `maxFiles` 截断时提示「另有 N 个文件未列出」。

**关键约束（写进代码注释了）**：DSH 的 `workspace/changes` 事件 payload **只有 `{turn}`**，
文件明细缓存在 Host **进程内存**里。因此：
- ✅ Host 存活时导出：能看到
- ❌ 重启后再导出旧会话：取不到，**整块不渲染**（而不是伪造「未改动」）

**开关**：跟随「工具调用」开关——「对话」档不显示（读者只关心聊了什么）。

**脱敏**：`display` 可能含绝对路径/家目录路径，走同一套路径脱敏，避免成为新的目录结构泄露点。

**验证**：211 条测试全绿，新增 2 条回归；CDP 实测渲染
`已编辑 9 个文件 +331 -3`，绿 `rgb(34,197,94)` / 红 `rgb(236,19,19)`，
展开显示逐文件 `+34 -3` 与「另有 5 个文件未列出」；产物仍零 `<script>`、零外链。
