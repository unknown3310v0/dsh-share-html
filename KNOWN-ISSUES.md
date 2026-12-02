# 已知问题清单

> 记录还没有修、或者修得不彻底的问题。修好的会被移走并在 CHANGELOG/commit 里留痕。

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
- [ ] 图片附件：目前只出 `IMG` 占位卡片，不渲染缩略图（v1 的硬约束是"不外带字节"，
      若要显示缩略图需重新讨论=x 是否放弃完全离线）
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
