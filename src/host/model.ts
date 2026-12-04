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
  /** 图片附件的 durable 引用；只有图片才有 */
  image?: ImageRef
}

/** 图片附件的 durable 引用（对齐 DSH 的 ImageAttachmentRef，只保留用到的字段）。 */
export interface ImageRef {
  /** 内容哈希形式的存储标识，如 `sha256:df02ef25…` */
  attachmentId: string
  /** 如 `image/png` */
  mediaType: string
  /** 编码后字节数 */
  bytes?: number
  /** 原始宽高（像素） */
  width?: number
  height?: number
  /** 显示名（DSH 已剥离本地路径） */
  name?: string
}

/**
 * 已内嵌进产物的图片。
 *
 * 缩略图与全图都是 data URI —— 产物必须自包含、零外链。
 * 缩略图用于消息里展示，全图用于点击放大。
 */
export interface EmbeddedImage {
  /**
   * 对应的附件标识（attachmentId）。
   *
   * 收集与渲染是两趟：Host 抓图时还不知道哪张挂在哪条消息上，
   * 所以带上这个键，project 时按它回填。
   */
  key?: string
  /** `data:image/png;base64,…` 形式的缩略图（宽 ≤ 320px） */
  thumb: string
  /** 全图 data URI；体积超预算时为 undefined（只给缩略图） */
  full?: string
  /** 缩略图显示尺寸（用于占位，避免加载时跳动） */
  width: number
  height: number
  /** 缩略图字节数 */
  thumbBytes: number
  /** 全图字节数（未内嵌时为 0） */
  fullBytes?: number
  /** 文件名，用于放大时显示标题 */
  name?: string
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
/**
 * 一个 `ask_user_question` 的问题项。
 *
 * 对齐 DSH：调用参数里带 questions，结果里带 answers。
 * 选项列表对导出读者仍有价值（能看到当时有哪些选择），所以保留。
 */
export interface AskedQuestion {
  id: string
  /** 可选短标题（如「GUI 验收」） */
  header?: string
  question: string
  options?: Array<{ label: string; description?: string }>
  multiSelect?: boolean
}

/** 用户对一个问题的回答：选了哪些项，或填了什么自定义文本。 */
export interface AskedAnswer {
  id: string
  selected: string[]
  custom?: string
}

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
  /**
   * `ask_user_question` 的结构化问答。
   *
   * DSH 把这类调用渲染成「问题 / 回答」卡片，而不是原始 JSON；
   * 导出时同样处理，否则读者看到的是一个巨大的转义 JSON 串。
   */
  questions?: AskedQuestion[]
  /** 用户的回答；设了 `questions` 但没有它就表示尚未回答 */
  answers?: AskedAnswer[]
  /** 结果里附带的图片引用（如 read_image 的截图） */
  resultImages?: ImageRef[]
  /** 已内嵌的图片（导出时由 Host 抓取后挂上） */
  resultImageData?: EmbeddedImage[]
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
/**
 * 一个文件的 diff 段（unified 格式）。
 *
 * 对齐 DSH 的 `WorkspaceDiffHunk`：每行保留 `+` / `-` / 空格 前缀，
 * 渲染时按前缀上色。行号在渲染时按 hunks 顺序推算。
 */
export interface DiffHunk {
  /** 起始行（旧文件侧），1-based */
  oldStart: number
  /** 旧文件侧行数 */
  oldLines: number
  /** 起始行（新文件侧），1-based */
  newStart: number
  /** 新文件侧行数 */
  newLines: number
  /** 行内容，每行以 `+` / `-` / 空格 开头 */
  lines: string[]
}

/** 一个文件的完整对比。取不到内容时只有 kind，没有 hunks。 */
export interface FileDiff {
  /** text = 有逐行对比；binary = 二进制；oversized = 文件过大 */
  kind: 'text' | 'binary' | 'oversized'
  /** 变更前是否存在该文件 */
  before?: boolean
  /** 变更后是否存在该文件 */
  after?: boolean
  hunks?: DiffHunk[]
  /** 逐行对比超时，退化成整文件替换 */
  coarse?: boolean
}

export interface ChangesBlock {
  kind: 'changes'
  files: ChangedFile[]
  /** 改动文件总数（含被 maxFiles 截断掉的） */
  total: number
  /** 全部改动文件的新增行数合计 */
  added: number
  /** 全部改动文件的删除行数合计 */
  deleted: number
  /**
   * 逐文件 diff，按 `files` 的下标索引。
   *
   * 与 files 同源：都来自 Host 内存里的 `workspaceChanges` 服务，
   * 所以重启后导出旧会话两者都取不到。缺失的下标表示这个文件没有 diff 可看，
   * 渲染时该行不可点，并在卡片上标明。
   */
  diffs?: ReadonlyMap<number, FileDiff>
}

/**
 * 交付文件卡片（DSH 的 `deliverables/presented`）。
 *
 * AI 生成/修改完文件后主动「交付」给用户的东西 —— 与「改动摘要」不同：
 * 改动摘要记录这轮改了哪些文件（含行数），交付卡片记录「这份产物给你」，
 * 带一句面向读者的说明。
 */
export interface PresentedFile {
  path: string
  /** 面向读者的说明（如「同事/领导安装指引」） */
  description?: string
  /**
   * 图片类交付文件的缩略图与全图（data URI）。
   *
   * DSH 的 present 工具只记路径与说明，图是运行时从磁盘打开的。
   * 静态产物没有磁盘访问能力，所以在导出时把图片读进来内嵌 ——
   * 交付卡片因此也能点开看大图。
   */
  image?: EmbeddedImage
  /** 图片读取失败的原因（文件已删除/过大/非图片），渲染时标注 */
  imageMissing?: string
}

export interface DeliverablesBlock {
  kind: 'deliverables'
  files: PresentedFile[]
}

/** 一组已内嵌的图片（用户附件、助手产出的图片、工具返回的截图）。 */
export interface ImagesBlock {
  kind: 'images'
  images: EmbeddedImage[]
}

export type Block =
  | TextBlock
  | ReasoningBlock
  | RetrievalBlock
  | ToolCallBlock
  | ResearchBlock
  | FilesBlock
  | ChangesBlock
  | DeliverablesBlock
  | ImagesBlock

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
  /** 所属 step 号（仅 assistant）。折叠边界按 step 判定 */
  step?: number
}

/**
 * 一轮对话：从一条 user 消息到下一个 user 之前的全部 assistant 消息。
 * 这是 `turns` 过滤的最小单位（DESIGN O4：沿用 session-export 的「user → 下一 user」定义）。
 */
/**
 * 这一轮是怎么结束的。对应 DSH `turn/end` 的 `data.reason.kind`。
 *
 * 导出产物只参考「已完成」态：`open` 的轮次按运行中快照处理，
 * aborted/interrupted/error 的轮次在 DSH 里强制展开（读者要判断出了什么事）。
 */
export type TurnEndReason = 'completed' | 'aborted' | 'interrupted' | 'error'

export interface Turn {
  /** 1-based 轮次序号 */
  index: number
  user: Message | null
  assistants: Message[]
  /** 轮次状态。没有 `turn/end` 就是 open（会话正在跑，或日志被截断） */
  status: 'open' | 'closed'
  /** 结束原因；只在 status === 'closed' 时有值 */
  endReason?: TurnEndReason
  /** 轮次开始时间（`turn/start` 的 time） */
  startedAt?: number
  /** 轮次结束时间（`turn/end` 的 time） */
  endedAt?: number
  /**
   * 最终答案所在的 step 号。`null` = 这一轮没有最终答案，整轮助手输出都算过程。
   *
   * 判定规则见 project.ts 的 `latestAnswerStep()`，对齐 DSH 的 `latestAnswer()`：
   * 最后一个 step + 有回复内容 + 不含工具调用。
   */
  answerStep?: number | null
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
  /** 没等到结果的工具调用（对齐 DSH 运行中的 hidden 行为，导出时不渲染） */
  pendingToolCalls: number
}

export function emptyDropped(): DroppedCounts {
  return { systemMessages: 0, injectedUserContext: 0, attachmentBytes: 0, unknownEvents: 0, pendingToolCalls: 0 }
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
