# DSH 对话渲染结构对照

> 阅读对象：要自己改 `dsh-share-html` 渲染层的人。
> 内容来源：DSH 运行时的 React 源码（本机 npm 包自带），不是推测。

**DSH 源码位置**

```
~/.npm-global/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-ui-chat/src/client/
```

（下面所有行号以 dsh `0.2.2-rc.5` 为准）

---

## 一、总体架构：四层流水线

```
Session 事件流（durable，append-only）
      │
      ▼ ①  投影：事件 → 语义节点
┌──────────────────────────────────────────────┐
│ conversation-nodes/*.ts                       │
│ 每个 Definition 认领自己关心的事件类型            │
│ 产出 ChatNode（扁平数组，带 anchorSeq/groupTree） │
└──────────────────────────────────────────────┘
      │
      ▼ ②  分组：节点 → 渲染清单
┌──────────────────────────────────────────────┐
│ conversation-nodes/process-groups.ts (303 行) │
│ 按 Turn 分批，rebuild() / refresh()            │
│ 产出 RenderEntry[] = NodeRef | GroupRef        │
└──────────────────────────────────────────────┘
      │
      ▼ ③  分发：清单 → React 组件
┌──────────────────────────────────────────────┐
│ chat/ChatFlow.tsx                             │
│ entry.kind === 'node'  → ChatNodeSeat         │
│ entry.kind === 'group' → ChatGroupSeat        │
└──────────────────────────────────────────────┘
      │
      ▼ ④  可见性：每个节点自己判断该不该隐藏
┌──────────────────────────────────────────────┐
│ chat/ChatNodeSeat.tsx:99-117  processHidden   │
│ chat/ChatGroupSeat.tsx        outerHidden     │
└──────────────────────────────────────────────┘
```

### 最关键的一条设计决策

**分组不操作 DOM 嵌套，而是重写「根清单」。**

`GroupUpdate.entries` 是一条**扁平序列**：

```ts
{ kind: 'node',  key }   // 单个节点直接渲染
{ kind: 'group', key }   // 一组节点整体渲染
```

组并不把成员平铺到序列里，它只是序列里的一个占位；展开发生在 `ChatGroupSeat` 内部。

**折叠也不是父容器 `display:none`，而是每个节点自己算 `hidden`。**

所以 DSH 里可以做到「组被折叠，但组内某个成员仍然显示」—— 静态 HTML 用 `<details>` 做不到这种粒度，
但在「整轮已完成」的场景里两者等价（见第四节）。

---

## 二、Node：语义投影单元

`ChatNode` 的字段（`contract/chat-nodes.ts`）：

| 字段 | 含义 |
|---|---|
| `kind` | `assistant-step` / `tool-call` / `user-message` / `turn-process` / `turn-trigger` / `turn-tail` / `command` / `compaction` / `model-retry` / `turn-error` … |
| `anchorSeq` | 事件流锚点序号。**排序与折叠边界都靠它** |
| `location` | 归属哪个 turn / step，以及 turn 的状态与结束原因 |
| `visibility` | `'visible'` / `'hidden'` |
| `groupTree` | 层级声明：`exchange` / `input` / `turn` / `process` / `undefined` |

### groupTree 是层级声明

`contract/group-tree.ts`：

```ts
export type ChatGroupTree = 'exchange' | 'input' | 'turn' | 'process'
const DEPTH = { exchange: 0, input: 1, turn: 2, process: 3 }

export function isAtOrOutside(node, position) {
  return node.groupTree !== undefined && DEPTH[node.groupTree] <= DEPTH[position]
}
```

各 kind 的实际取值：

| 节点 kind | groupTree |
|---|---|
| `turn-trigger` | `'input'` |
| `user-message` | `'exchange'`（开轮）或 `'input'` |
| `turn-process` | `'turn'` |
| `turn-error` / `turn-max-tokens` / `turn-tail` | `'turn'` |
| `model-retry` | `'process'` |
| `assistant-step` / `tool-call` | **`undefined`（最内层）** |

---

## 三、rebuild()：分组的唯一真源

`conversation-nodes/process-groups.ts:120-171`

```ts
rebuild(input, added) {
  let pending: NodeReference[] = []      // 正在累积的组成员
  let previous: NodeKey | undefined
  let followed = false

  for (const key of input.readTurn(this.turn)) {
    const position = readPosition(input, key)

    // ① 顺序断裂 → 收口
    if (previous !== undefined && position.previous !== previous) flush(true)
    previous = key
    followed = position.next !== undefined

    const node = readNode(input, key)

    // ② 在 process 层之外 → 收口，节点自己单列
    if (isAtOrOutside(node, 'process')) {
      flush(true)
      emit(key, { kind: 'node', key })
    }
    // ③ assistant-step：一个节点发两张票
    else if (node.kind === 'assistant-step') {
      if (reasoning(node)) pending.push({ kind: 'node', key, groupPart: 'reasoning' })
      if (reply(node)) {
        flush(true)
        emit(key, { kind: 'node', key, groupPart: 'response' })
      }
    }
    // ④ 其他（tool-call 等）→ 进组
    else pending.push({ kind: 'node', key })
  }
  flush(followed)                         // ⑤ 收尾
}
```

### 四种 flush 触发条件

| # | 条件 | 含义 |
|---|---|---|
| ① | `position.previous !== previous` | 中间有隐藏节点被移除，不是同一段连续流 |
| ② | `isAtOrOutside(node, 'process')` | 遇到轮次层节点（折叠头本身、turn-error…） |
| ③ | `reply(node) === true` | **遇到回复就收口** |
| ⑤ | 遍历结束 | 兜底 |

### 最重要的一行：一个节点，两张票

```ts
if (reasoning(node)) pending.push({ kind: 'node', key, groupPart: 'reasoning' })
if (reply(node))     { flush(true); emit(key, { kind: 'node', key, groupPart: 'response' }) }
```

**同一个 `assistant-step`：**

- `groupPart: 'reasoning'` → 投进组（可折叠）
- `groupPart: 'response'` → 留在根序列（永远可见）

这是 DSH「思考能折叠、回复不能」的实现方式 —— **不是靠 CSS 把回复挪出去，
而是给同一个节点发两张票，一张进组、一张留在外面。**

### reply 的判定

`contract/assistant-content.ts`：

```ts
export function hasAssistantReplyContent(blocks) {
  return blocks.some((block) => {
    if (block.kind === 'reasoning' || block.kind === 'tool-call') return false
    if (block.kind === 'text') return block.text.trim() !== ''
    return true
  })
}
```

即：**任何非空 text（或非 text/reasoning/tool-call 的块）都算回复**。

### 组的身份递增复用

`extendedGroup()`：流式运行中组会不断变长。若旧的完整成员序列仍是新序列的前缀，
就复用同一个 `GroupKey`，只追加新成员 —— 保证 React key 稳定，不整块重挂载。
静态导出不需要，但要知道「组是增量演化的实体」。

---

## 四、摘要与标题

### 摘要

`process-activity.ts` 的 `processActivity(nodes)`：

```ts
for (const node of nodes) if (node.kind === 'tool-call') visit(node.data.root)
// visit 递归遍历 subCalls（子智能体的调用也算），按 activity(name) 分类计数
counts.sort((a, b) => b.count - a.count)   // 按出现次数降序
```

`activity(name)` 的分类表（`process-activity.ts:8-23`）：

| 工具名 | 分类 |
|---|---|
| `read` | `read` |
| `read_image` | `readImage` |
| `grep` / `glob` / `*_inspect` | `search` |
| `write` | `write` |
| `edit` / `apply_patch` | `edit` |
| `bash` / `pwsh` / `exec_command` / `write_stdin` / `terminal_*` | `commands` |
| `run_code` | `code` |
| `web_search` / `web_fetch` | `webSearch` / `webFetch` |
| `subagent` / `subagent_*` | `subagents` |
| `todo_write` / `create_goal` / `update_goal` / `get_goal` | `plan` |
| `ask_user_question` / `request_user_input` | `questions` |
| 其他 | `tools` |

### 标题

`chat/step-process.ts` 的 `processTitle()`，取**前 3 类**拼：

```
两个：「执行了命令并读取文件」（共享「已」前缀时去重）
三个以上：「执行了命令，读取文件，搜索代码等」
运行中：「正在执行命令」
```

文案在 `locale.ts:8-53`：

- 运行中：`message.stepProcess.{activity}` → 「正在运行命令」
- 已完成：`message.stepProcess.done.{activity}` → 「执行了命令」

---

## 五、可见性：每个节点自己判断

`chat/ChatNodeSeat.tsx:99-117`

```ts
const foldable = processWindowReady && (liveProcess || processMember || ownsDisclosure)
const processHidden = controllerInactive || (foldable && processMember && !processOpen)
```

关键变量：

| 变量 | 含义 |
|---|---|
| `processMember` | 该节点是否属于「过程」（按 `anchorSeq` 与 `processStartSeq/answerAnchorSeq` 比较） |
| `processOpen` | 用户选择或默认策略（最新一轮展开，更早折叠） |
| `liveProcess` | 轮次尚未结束 → 永不折叠 |
| `alwaysOpen` | open / aborted / interrupted / error → 永不折叠 |

隐藏的落地方式（`chat/flow-motion.ts`）：

```ts
if (hidden) element.setAttribute('hidden', 'until-found')
```

用 `hidden="until-found"` 而不是 `display:none` —— 浏览器 Ctrl+F 能搜到并自动展开。

---

## 六、运行中 vs 已完成：两套完全不同的渲染

`contract/turn-process.ts:53-58`：

```ts
export function turnProcessAlwaysOpen(node) {
  const reason = location.turn.end?.data.reason.kind
  return location.turn.status === 'open'      // ← 运行中：永不折叠
      || reason === 'aborted' || reason === 'interrupted' || reason === 'error'
}
```

| | 运行中 | 已完成 |
|---|---|---|
| 折叠头 | **不存在**，显示 `RunningStatus` 计时器 | 「已完成，用时 2分26秒」 |
| 组标题 | 「正在执行命令」 | 「执行了命令并读取文件」 |
| 流光效果 | `TextShimmer active` | 无 |
| 工具 preparing 阶段 | `visibility: 'hidden'`，不渲染 | — |
| 折叠 | 永不折叠 | 最新一轮展开，更早折叠 |
| 末尾 | 光标闪烁 | — |

**结论：导出产物应只参考「已完成」态**，运行中只做快照处理。

---

## 七、当前 0.5.1 的 HTML 与 DSH 的对照

当前结构：

```html
<article class="msg" data-role="assistant">
  <header class="msg-head">模型名</header>
  <div class="md">正文</div>
  <details class="process" data-kind="reasoning">思考</details>
  <details class="process" data-kind="tool" data-tool="bash">工具</details>   ← 每工具一个
  <details class="process" data-kind="tool" data-tool="read">工具</details>
  <details class="process" data-kind="tool" data-tool="bash">工具</details>
</article>
```

| 维度 | DSH | 0.5.1 | 一致？ |
|---|---|---|---|
| 轮次归属 | turn 层 | `article.msg` 每轮一个 | ✅ |
| 思考可折叠 | `groupPart:'reasoning'` 进组 | `details[data-kind=reasoning]` | ✅ |
| 回复不折叠 | `groupPart:'response'` 独立行 | 正文直接渲染 | ✅ 结果一致 |
| 单次工具可展开 | 有详情面板 | `details[data-tool]` | ✅ |
| 模型名位置 | 消息头部 | `header.msg-head` | ✅ |
| **「已完成，用时」** | turn-process 折叠头 | **无** | ❌ |
| **工具按动作分组** | 组标题「执行了命令并读取文件」 | **每工具单列，无分组** | ❌ |
| **过程整体折叠** | 折叠头控制整段过程 | **无此层** | ❌ |
| **组内计数** | 「3 次工具调用」 | 无 | ❌ |
| 时间线严格排序 | `anchorSeq` | assistants 数组顺序 | ⚠️ 近似 |
| 隐藏节点 | `visibility:'hidden'` | 无该概念 | ⚠️ |
| 增量更新 | 组 key 复用 | 全量重算 | ✅ 导出无需 |

**本质差异：DSH 是三层折叠（轮次 → 过程组 → 单次调用），0.5.1 只有一层（单次调用）。**

真实会话（18 轮 / 75 次工具调用）的区别：

```
DSH:   一轮 75 次调用 → 按回复切成约 3 段 → 每段按动作归成 1-3 组
0.5.1: 一轮 75 次调用 → 75 个 <details> 平铺在正文后面
```

---

## 八、静态 HTML 的正确映射（如果要做）

上一版实现犯的错：**用 DOM 嵌套模拟 DSH 的语义**（`<details>` 包住过程）。
DSH 从不这么做，它靠每行自己判断隐藏。

正确映射：

| DSH 概念 | 静态 HTML 等价物 |
|---|---|
| `entries` 扁平序列 | `<main>` 下的扁平序列 |
| `{kind:'node'}` | 直接输出节点 HTML |
| `{kind:'group'}` | `<details class="process-group">` 包住 members |
| `groupPart:'response'` | 独立 `<div class="reply">`，永在根层 |
| `isAtOrOutside(node,'process')` | 遍历时遇到非过程节点就 flush |
| 组的动作摘要 | `<summary>` 里的「执行了命令并读取文件」 |

**三个必须守住的点：**

1. **回复行留在组外面**（发两张票，不是塞进组里）
2. **组之间是兄弟**，不套父子
3. **每个组有自己的动作摘要**，别一行一个工具

**唯一的语义落差**：DSH 能「组折叠但某成员仍显示」；静态 `<details>` 是整组同隐同显。
在「整轮已完成」的场景里两者等价（`alwaysOpen` 的轮次 DSH 根本不折叠）。

---

## 九、导出状态的处理约定（本项目）

用户已确认的规则：

| 情况 | 处理 |
|---|---|
| 会话正在运行（存在 `status === 'open'` 的轮次） | **允许分享**，open 轮次按「运行中」快照渲染：不带「已完成」折叠头，显示「进行中 · 已用 X秒」 |
| 工具 `status === 'pending'`（调用发出但没结果） | **不渲染**，对齐 DSH 的 `visibility: 'hidden'` |
| 已完成轮次 | 按完成态规则：中间回复可见、过程组可折叠 |

---

## 十、关键文件索引

按重要性排序：

| 文件 | 行数 | 作用 |
|---|---|---|
| `conversation-nodes/process-groups.ts` | 303 | **`rebuild()` 第 120-171 行 = 分组唯一真源** |
| `contract/group-tree.ts` | 37 | 五层级别与 `DEPTH` 表 |
| `conversation-nodes/turn-process.ts` | 374 | `answerAnchorSeq` 计算、强制展开 |
| `chat/ChatNodeSeat.tsx` | 179 | **第 99-117 行 `processHidden`** |
| `chat/ChatGroupSeat.tsx` | 208 | 组头渲染（第 93-131 行） |
| `chat/TurnProcessNodeView.tsx` | 62 | 「已完成，用时」那一行（第 22-30 行时长文案） |
| `conversation-nodes/process-activity.ts` | 170 | **第 8-23 行 `activity()` 分类表** |
| `chat/step-process.ts` | 28 | `processTitle()` 标题拼接 |
| `contract/assistant-content.ts` | 15 | `hasAssistantReplyContent()` |
| `chat/flow-motion.ts` | — | `hidden="until-found"` 的落地 |
| `presentation-policy.ts` | 109 | 四种视图模式与 `foldCompletedTurns` |
| `locale.ts` | — | 第 8-53 行全部文案 |
