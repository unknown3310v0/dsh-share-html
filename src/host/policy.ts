/**
 * M3 — 分享策略：按档位与逐项开关裁剪模型。
 *
 * 三条不变量（单测锁死）：
 * 1. **严格递减**：conversation ⊆ process ⊆ full，即低档位的输出是高战位输出的子集。
 * 2. **低档不含高档内容**：conversation 档不出现任何 reasoning / tool / retrieval / research 块；
 *    process 档不出现工具结果全文（只留摘要）。
 * 3. **纯函数**：不改入参，返回新模型。
 *
 * 裁剪在**块粒度**而非文本粒度：一个块要么留要么删，
 * 避免出现「删了一半的思考」这种读起来像被截断的产物。
 *
 * **开关语义（界面上的五行承诺，逐条对应本文件）：**
 *
 * | 开关 | 打开 | 关闭 |
 * |---|---|---|
 * | 思考过程 | reasoning 块（折叠） | reasoning 块整块消失 |
 * | 工具调用 | 工具卡片（名字 + 参数） | 工具卡片整组消失（结果无处可挂，一并消失） |
 * | 工具结果 | 结果正文 | 只留一行摘要（行数 / 字符数） |
 * | 附件 | 文件名 + 类型（图片为缩略图） | 文件卡片与图片缩略图一起消失 |
 * | 模型信息 | 轮次头的模型名 + 耗时 | 两者一起消失 |
 *
 * 派生关系只有两条，都由这里强制（不靠界面自觉）：
 * - `images` 恒等于 `files` ── 图片是附件的一种，不是第五类内容；
 * - `modelDuration` 恒等于 `modelMeta` ── 耗时属于「模型信息」。
 */

import type { Block, Message, SessionModel, ToolCallBlock, Turn } from './model.ts'

export type Preset = 'conversation' | 'process' | 'full'

export interface ShareInclude {
  /** 思考过程 */
  reasoning: boolean
  /** 检索结果 */
  retrieval: boolean
  /**
   * 工具调用名称/参数。
   *
   * 关掉时**整组工具（调用 + 结果）都不进模型**：结果没有卡片可挂，
   * 留着只会让读者看到一段没有任何出处的正文。界面据此把「工具结果」置灰。
   */
  toolCalls: boolean
  /** 工具结果正文（false 时只保留状态与一行摘要） */
  toolResults: boolean
  /** 工具参数截断长度（字符）。0 表示不截断 */
  toolArgumentChars: number
  /** 工具结果截断长度（字符）。0 表示不截断 */
  toolResultChars: number
  /**
   * 文件列表与元信息（附件）。
   *
   * 图片缩略图也归这里 —— 图片是「附件」的一种。**看 `images` 字段会失真**：
   * 真正生效的永远是 `images === files`，由 `normalizeInclude()` 强制。
   */
  files: boolean
  /** 文件字节——v1 恒为 false，仅作为显式声明存在 */
  fileBytes: false
  /** 深研/超智能体过程 */
  deepResearch: boolean
  /** 模型名与耗时（轮次头左侧的模型名 + 「已完成，用时 X」） */
  modelMeta: boolean
  /**
   * 是否内嵌图片缩略图。
   *
   * **派生值**：渲染时一律用 `images && files`（等价于恒等于 `files`）。
   * 内嵌会让产物变大（缩略图约 20-48KB/张，全图另算 2MB 总预算），
   * 关掉「附件」就同时关掉图片 —— 界面上没有独立的图片开关。
   */
  images: boolean
  /**
   * 轮次头是否显示耗时（「已完成，用时」/ 运行中的「已用」）。
   *
   * **派生值**：渲染时一律用 `modelDuration && modelMeta`（等价于恒等于 `modelMeta`）。
   * 耗时是模型信息的一部分，不该有一个能单独关掉它的隐藏开关。
   */
  modelDuration: boolean
  /**
   * 只用「最终答案」那一行，丢掉中间回复。
   *
   * 对话档的**档位语义**（DESIGN 4.2）：读者要的是「最后说了什么」。
   * 档位给了 true 就解不开 —— 把它改成 false 等于把中间过程偷偷加回来；
   * 过程档 / 完整档本来就没有这层语义，开关可自由覆盖
   * （对齐 DSH 的 foldedReplies: 'all' / 'final'）。
   */
  finalAnswerOnly: boolean
  /**
   * 是否显示「已完成，用时 X」折叠头，让读者能把过程收起来。
   *
   * 完整档默认打开：这个档位的定位是「完整还原 DSH 的观感」，包含折叠交互。
   * 过程档默认关闭：该档就是为了直接看过程，再加一层折叠反而多一次点击。
   * 与「模型信息」正交 —— 折叠头是过程容器，耗时是它的一种内容，
   * 两者都不由对方开关决定。
   */
  foldProcess: boolean
}

export interface ShareOptions {
  preset: Preset
  /** 导出哪几轮（1-based）。null = 全部 */
  turns: number[] | null
  include: ShareInclude
  /** 是否脱敏（真正的脱敏在 M4，这里只透传） */
  redact: boolean
}

/** 各档位的完整开关组合。**这是档位定义的单一路径**，UI 改开关即改 include。 */
export function presetInclude(preset: Preset): ShareInclude {
  switch (preset) {
    case 'conversation':
      return {
        reasoning: false,
        retrieval: false,
        toolCalls: false,
        toolResults: false,
        toolArgumentChars: 0,
        toolResultChars: 0,
        files: false,
        fileBytes: false,
        deepResearch: false,
        modelMeta: false,
        modelDuration: false,
        finalAnswerOnly: true,
        foldProcess: false,
        images: true,
      }
    case 'process':
      return {
        reasoning: true,
        retrieval: true,
        toolCalls: true,
        // 过程档只给结果摘要，不给全文
        toolResults: false,
        toolArgumentChars: 200,
        toolResultChars: 400,
        files: true,
        fileBytes: false,
        deepResearch: true,
        modelMeta: false,
        modelDuration: false,
        finalAnswerOnly: false,
        foldProcess: false,
        images: true,
      }
    case 'full':
      return {
        reasoning: true,
        retrieval: true,
        toolCalls: true,
        toolResults: true,
        toolArgumentChars: 0,
        toolResultChars: 0,
        files: true,
        fileBytes: false,
        deepResearch: true,
        modelMeta: true,
        modelDuration: true,
        finalAnswerOnly: false,
        foldProcess: true,
        images: true,
      }
  }
}

/**
 * 把派生值收敛成唯一真相，并把硬约束钉死。
 *
 * - `images` ← `files`、`modelDuration` ← `modelMeta`：界面只拨 `files` / `modelMeta`，
 *   渲染只认这两个。即便老客户端或手工请求把 `images: true` 和 `files: false` 一起送进来，
 *   结果也不会自我矛盾（开关说「不带附件」，预览里却有图）。
 * - `fileBytes` 恒为 false（DESIGN 4.3 硬约束，不提供开关）。
 *
 * 纯函数，不改入参；调用方拿到的永远是自洽的一份。
 */
export function normalizeInclude(include: ShareInclude): ShareInclude {
  return {
    ...include,
    fileBytes: false,
    images: include.files,
    modelDuration: include.modelMeta,
  }
}

/** 用档位生成一份完整选项，再按需覆盖。 */
export function shareOptions(preset: Preset, overrides: Partial<ShareOptions> = {}): ShareOptions {
  const include = normalizeInclude({ ...presetInclude(preset), ...(overrides.include ?? {}) })
  // 对话档的「只留最终答案」是档位语义，解不开（见 ShareInclude.finalAnswerOnly）
  if (presetInclude(preset).finalAnswerOnly) include.finalAnswerOnly = true
  return { preset, turns: null, redact: true, ...overrides, include }
}

export interface PolicyStats {
  /** 保留下来的消息数 */
  messages: number
  /** 裁掉的消息数 */
  messagesDropped: number
  /** 每种被裁掉的块计数 */
  blocksDropped: Record<string, number>
  /** 因截断而缩短的块数 */
  truncated: number
}

export interface PolicyResult {
  model: SessionModel
  stats: PolicyStats
}

/** 主入口：返回裁剪后的模型与统计。 */
export function applySharePolicy(model: SessionModel, options: ShareOptions): PolicyResult {
  const include = normalizeInclude(options.include)
  const stats: PolicyStats = { messages: 0, messagesDropped: 0, blocksDropped: {}, truncated: 0 }

  const wanted = options.turns === null ? null : new Set(options.turns)
  const turns: Turn[] = []

  for (const turn of model.turns) {
    if (wanted && !wanted.has(turn.index)) {
      countDropped(stats, 'turn', turn.user ? 1 + turn.assistants.length : turn.assistants.length)
      continue
    }

    const user = turn.user ? pruneMessage(turn.user, include, stats) : null
    if (turn.user && !user) countDropped(stats, 'message', 1)
    if (user) stats.messages += 1

    const assistants: Message[] = []
    for (const msg of turn.assistants) {
      const pruned = pruneMessage(msg, include, stats)
      if (!pruned) {
        countDropped(stats, 'message', 1)
        continue
      }
      assistants.push(pruned)
      stats.messages += 1
    }

    // 整轮被裁空（用户消息也没了、助手也没了）就整轮去掉
    if (!user && !assistants.length) {
      turns.push({ ...turn, user: null, assistants: [] })
      continue
    }
    turns.push({ ...turn, user, assistants })
  }

  const keptTurns = turns.filter((t) => t.user !== null || t.assistants.length > 0)
  const renumbered = keptTurns.map((t, i) => ({ ...t, index: i + 1 }))
  stats.messagesDropped = countMessages(model) - stats.messages

  return {
    model: { ...model, turns: renumbered, dropped: model.dropped },
    stats,
  }
}

function pruneMessage(msg: Message, include: ShareInclude, stats: PolicyStats): Message | null {
  const blocks: Block[] = []
  for (const block of msg.blocks) {
    const kept = pruneBlock(block, include, stats)
    if (kept === null) {
      countDropped(stats, block.kind, 1)
      continue
    }
    blocks.push(kept)
  }
  if (!blocks.length) return null
  const out: Message = { ...msg, blocks }
  if (!include.modelMeta) delete out.model
  return out
}

function pruneBlock(block: Block, include: ShareInclude, stats: PolicyStats): Block | null {
  switch (block.kind) {
    case 'text':
      // 正文永远保留；空正文由投影器挡掉，这里防御一次
      return block.md.trim() ? block : null

    case 'reasoning':
      return include.reasoning ? block : null

    case 'retrieval':
      return include.retrieval ? block : null

    case 'files':
      // 「附件」关掉就整块消失。只保留元信息：v1 不支持内嵌字节
      // （DESIGN 4.3：fileBytes 恒为 false），模型里也没有字节，这里不做裁剪。
      return include.files ? { kind: 'files', files: block.files } : null

    case 'images':
      // 图片是附件的一种：跟着「附件」开关走（images 已由 normalizeInclude 收敛成 files）。
      // 与用户上传图片内嵌在一起的是「不含内容」的承诺 —— 缩略图是图本身，
      // 所以关掉附件时它必须一起消失，否则开关承诺就落空了。
      return include.images ? block : null

    case 'deliverables':
      // 交付卡片是这次对话的产出，永远保留（与「文件列表」开关无关）
      return block

    case 'changes':
      // 文件改动摘要永远保留：它回答的是「这次对话改了什么」，
      // 属于产出而非过程。对话档的读者同样需要知道 AI 动了哪些文件
      // （只是不需要看具体的工具调用细节）。
      return block

    case 'research':
      return include.deepResearch ? block : null

    case 'tool': {
      // ask_user_question 是对话的一部分，不是「过程」：用户在 DSH 里看到的就是
      // 一张问题卡片，所以即使关掉工具调用（对话档）也要保留它。
      // 用 spread 起底：questions / answers / resultImageData / resultImages
      // 这些「附加字段」全部自动保留。逐字段重建会漏掉新加的字段，
      // 这个坑在 questions、resultImageData 上各踩过一次。
      const base: ToolCallBlock = { ...block }
      if (block.questions?.length) return base
      if (!include.toolCalls) return null
      const out: ToolCallBlock = { ...base }

      if (block.args !== undefined) {
        const cut = clip(block.args, include.toolArgumentChars)
        out.args = cut.text
        if (cut.truncated) stats.truncated += 1
      }
      if (block.argsFields?.length) {
        out.argsFields = block.argsFields.map((f) => ({
          key: f.key,
          value: clip(f.value, include.toolArgumentChars).text,
        }))
      }

      if (block.result !== undefined) {
        if (include.toolResults) {
          const cut = clip(block.result, include.toolResultChars)
          out.result = cut.text
          if (cut.truncated) {
            out.truncated = true
            stats.truncated += 1
          }
        } else {
          // 「工具结果」关掉：只留一行摘要，让读者知道「这个工具干了什么规模的活」。
          // 摘要由 summarize() 生成 —— **不是**被截断的半截正文，也**不设**
          // out.truncated：那个标记会让渲染层打出「内容已按所选粒度截断」，
          // 读者会以为结果是被意外剪断的，而这里其实是开关的既定行为。
          out.result = summarize(block.result)
        }
      }
      return out
    }
  }
}

/** 按字符数截断，保留了「是否真的截断」的事实。0 表示不截断。 */
export function clip(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (maxChars <= 0 || text.length <= maxChars) return { text, truncated: false }
  return { text: text.slice(0, maxChars), truncated: true }
}

/** 一行摘要：行数 + 字符数 + 首行，便于一眼判断规模。 */
export function summarize(text: string): string {
  const lines = text ? text.split('\n').length : 0
  const firstLine = text.split('\n').find((l) => l.trim())?.trim() ?? ''
  const head = firstLine.length > 120 ? `${firstLine.slice(0, 120)}…` : firstLine
  return lines > 1 ? `${head}（共 ${lines} 行 / ${text.length} 字符）` : head
}

function countDropped(stats: PolicyStats, kind: string, n: number): void {
  stats.blocksDropped[kind] = (stats.blocksDropped[kind] ?? 0) + n
}

/** 模型里的消息总数（含 user），用于算 messagesDropped。 */
function countMessages(model: SessionModel): number {
  let n = 0
  for (const turn of model.turns) n += (turn.user ? 1 : 0) + turn.assistants.length
  return n
}
