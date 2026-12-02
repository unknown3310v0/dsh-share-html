/**
 * M1 — 会话模型（SessionModel）
 *
 * 设计原则：
 * 1. **可辨识联合**：每个块都有 `kind`，renderer 与 policy 都能穷尽 switch，
 *    新增块类型时编译期就会报错，不会静默漏渲染。
 * 2. **投影期不丢信息**：能拿到什么就存什么（时间戳、模型名、工具状态），
 *    裁剪是 M3 的事。少存就等于没法给「完整」档。
 * 3. **不含字节**：附件只存元信息（名/类型/大小），v1 明确不内嵌。
 */

/** 会话角色。system / developer 在投影期就被丢弃，模型里不存在这两种角色。 */
export type Role = 'user' | 'assistant'

/** 工具调用的终态。`pending` 出现在会话被截断（导出时调用还没结束）的情况。 */
export type ToolStatus = 'ok' | 'error' | 'pending'

/** 附件元信息。**不含字节、不含下载链接**（硬约束见 DESIGN 4.3）。 */
export interface FileMeta {
  /** 文件名，可能是相对路径 */
  name: string
  /** 由扩展名推导的类型标签，如 `PNG` / `TS` / `FILE` */
  type: string
  /** 字节数；取不到时缺省 */
  bytes?: number
}

/** 助手正文。`md` 是原始 Markdown 文本，渲染推迟到 M5。 */
export interface TextBlock {
  kind: 'text'
  /** 原始 Markdown（未渲染、未转义） */
  md: string
}

/** 思考过程。 */
export interface ReasoningBlock {
  kind: 'reasoning'
  text: string
}

/**
 * 检索结果。`items` 已是结构化条目，policy 可按条数截断，
 * 不需要在渲染期再猜一段自由文本里哪几行是结果。
 */
export interface RetrievalBlock {
  kind: 'retrieval'
  /** 检索 query，取不到时缺省 */
  query?: string
  items: RetrievalItem[]
  /** 原始摘要文本（结构化抽取失败时的兜底） */
  raw?: string
}

export interface RetrievalItem {
  title: string
  /** 绝对 URL；渲染期会判定是否可点（安全边界） */
  url?: string
  snippet?: string
  /** 来源站点名 */
  site?: string
}

/** 工具调用。`args` 保留原样（已序列化的文本），截断在 M3 做。 */
export interface ToolCallBlock {
  kind: 'tool'
  /** 工具名，如 `bash` / `read` / `tradewatcher_quotes` */
  name: string
  /** 调用 id，用于把结果配回调用 */
  callId?: string
  /** 参数的人读形式（JSON 文本或单行摘要） */
  args?: string
  /** 结构化参数，便于渲染成列表；拿不到则缺省 */
  argsFields?: Array<{ key: string; value: string }>
  /** 结果正文（已字符串化） */
  result?: string
  status: ToolStatus
  /** 结果是否被 policy 截断；渲染时在页面上标注 */
  truncated?: boolean
}

/** 深度研究过程（v1 按 DESIGN O2 降级为折叠文本）。 */
export interface ResearchBlock {
  kind: 'research'
  /** 步骤标题，如「检索：xxx」 */
  title: string
  text: string
  status: ToolStatus
}

/** 文件列表。只给元信息，不给字节、不给链接。 */
export interface FilesBlock {
  kind: 'files'
  files: FileMeta[]
}

/** 一轮里被改动的文件（对应 DSH 的 workspace/changes 摘要）。 */
export interface ChangedFile {
  /** 路径相对会话工作目录，或工作目录之外的绝对路径 */
  path: string
  /** 展示用标签：工作目录内相对路径、`../` 上层路径、`~` 家目录路径或绝对路径 */
  display: string
  /** 新增行数；二进制/超大文件为 0 */
  added: number
  /** 删除行数；二进制/超大文件为 0 */
  deleted: number
  /** git 报告为二进制，或某一侧含 NUL 字节 */
  binary?: boolean
  /** 某一侧超过记录的字节上限：只列文件，没有行数 */
  oversized?: boolean
}

/**
 * 一轮的文件改动摘要。
 *
 * 重要：DSH 的 `workspace/changes` 事件 payload 只有 `{turn}`，
 * 文件明细缓存在 Host 进程内存里（`ctx.workspaceChanges.summary()`）。
 * 因此这个块**可能取不到**——重启 Host 后导出旧会话就拿不到。
 * 取不到时整块不出现，而不是显示成「未改动」。
 */
export interface ChangesBlock {
  kind: 'changes'
  files: ChangedFile[]
  /** 改动文件总数（含被 maxFiles 截断掉的） */
  total: number
  /** 全部改动文件的新增行数合计 */
  added: number
  /** 全部改动文件的删除行数合计 */
  deleted: number
}

export type Block =
  | TextBlock
  | ReasoningBlock
  | RetrievalBlock
  | ToolCallBlock
  | ResearchBlock
  | FilesBlock
  | ChangesBlock

/** 一条消息。user 消息通常只有 text + files；assistant 消息可含任意过程块。 */
export interface Message {
  /** 稳定 id：优先用事件自带的 messageId，缺失时由投影器补齐 */
  id: string
  role: Role
  blocks: Block[]
  /** 发送/完成时间（epoch ms）。取不到则缺省 */
  at?: number
  /** 模型标识（仅 assistant，取不到则缺省） */
  model?: string
}

/**
 * 一轮对话：从一条 user 消息到下一个 user 之前的全部 assistant 消息。
 * 这是 `turns` 过滤的最小单位（DESIGN O4：沿用 session-export 的「user → 下一 user」定义）。
 */
export interface Turn {
  /** 1-based 轮次序号 */
  index: number
  user: Message | null
  assistants: Message[]
}

export interface SessionModel {
  id: string
  title: string
  /** 导出时间（epoch ms）。由调用方注入，保持纯函数可测 */
  exportedAt?: number
  turns: Turn[]
  /** 投影期被丢弃的硬约束内容计数，进 stats 供审阅 */
  dropped: DroppedCounts
}

/** 硬约束丢弃统计（DESIGN 4.3）。 */
export interface DroppedCounts {
  /** system / developer 消息 */
  systemMessages: number
  /** 非 user 来源的用户角色上下文（注入/工具结果冒充的 user） */
  injectedUserContext: number
  /** 附件字节 */
  attachmentBytes: number
  /** 未知事件类型（不代表丢弃了内容，只是没认出来的事件） */
  unknownEvents: number
}

export function emptyDropped(): DroppedCounts {
  return { systemMessages: 0, injectedUserContext: 0, attachmentBytes: 0, unknownEvents: 0 }
}

/** 遍历模型里的所有块（policy / redact / stats 共用）。 */
export function* iterBlocks(model: SessionModel): Generator<Block> {
  for (const turn of model.turns) {
    if (turn.user) yield* turn.user.blocks
    for (const msg of turn.assistants) yield* msg.blocks
  }
}

/** 遍历模型里的所有消息。 */
export function* iterMessages(model: SessionModel): Generator<Message> {
  for (const turn of model.turns) {
    if (turn.user) yield turn.user
    for (const msg of turn.assistants) yield msg
  }
}
