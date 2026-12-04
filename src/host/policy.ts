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
 */

import type { Block, Message, SessionModel, ToolCallBlock, Turn } from './model.ts'

export type Preset = 'conversation' | 'process' | 'full'

export interface ShareInclude {
  /** 思考过程 */
  reasoning: boolean
  /** 检索结果 */
  retrieval: boolean
  /** 工具调用名称/参数 */
  toolCalls: boolean
  /** 工具结果正文（false 时只保留状态与一行摘要） */
  toolResults: boolean
  /** 工具参数截断长度（字符）。0 表示不截断 */
  toolArgumentChars: number
  /** 工具结果截断长度（字符）。0 表示不截断 */
  toolResultChars: number
  /** 文件列表与元信息 */
  files: boolean
  /** 文件字节——v1 恒为 false，仅作为显式声明存在 */
  fileBytes: false
  /** 深研/超智能体过程 */
  deepResearch: boolean
  /** 模型名与耗时 */
  modelMeta: boolean
  /**
   * 只用「最终答案」那一行，丢掉中间回复。
   *
   * 对话档打开：读者要的是「最后说了什么」。
   * 过程档 / 完整档关闭：中间回复是时间线的一部分，必须保留
   * （对齐 DSH 的 foldedReplies: 'all' —— 回复永远可见）。
   */
  finalAnswerOnly: boolean
  /**
   * 是否显示「已完成，用时 X」折叠头，让读者能把过程收起来。
   *
   * 只有完整档打开：这个档位的定位是「完整还原 DSH 的观感」，包含折叠交互。
   * 过程档关闭：该档就是为了直接看过程，再加一层折叠反而多一次点击。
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
        finalAnswerOnly: true,
        foldProcess: false,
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
        finalAnswerOnly: false,
        foldProcess: false,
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
        finalAnswerOnly: false,
        foldProcess: true,
      }
  }
}

/** 用档位生成一份完整选项，再按需覆盖。 */
export function shareOptions(preset: Preset, overrides: Partial<ShareOptions> = {}): ShareOptions {
  const base: ShareOptions = {
    preset,
    turns: null,
    include: presetInclude(preset),
    redact: true,
  }
  const include = { ...base.include, ...(overrides.include ?? {}) }
  delete (include as { fileBytes?: unknown }).fileBytes
  include.fileBytes = false
  return { ...base, ...overrides, preset, include }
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

function normalizeInclude(include: ShareInclude): ShareInclude {
  return { ...include, fileBytes: false }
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
      if (!include.files) return null
      // 只保留元信息。v1 不支持内嵌字节（DESIGN 4.2：fileBytes 恒为 false），
      // 模型里本来也没有字节，这里不做任何裁剪。
      return { kind: 'files', files: block.files }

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
      if (block.questions?.length) {
        const out: ToolCallBlock = { kind: 'tool', name: block.name, status: block.status }
        if (block.callId) out.callId = block.callId
        out.questions = block.questions
        if (block.answers) out.answers = block.answers
        return out
      }
      if (!include.toolCalls) return null
      const out: ToolCallBlock = { kind: 'tool', name: block.name, status: block.status }
      if (block.callId) out.callId = block.callId
      // 结构化问答要原样带过去：渲染层靠它决定走「问答卡片」还是普通工具行。
      // 这是整块重建而非 spread，漏掉字段就会静默退回原始 JSON。
      if (block.questions) out.questions = block.questions
      if (block.answers) out.answers = block.answers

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
          // 过程档：只留一行摘要，让读者知道「这个工具干了什么规模的活」
          out.result = summarize(block.result)
          out.truncated = true
        }
      }
      if (block.truncated && !include.toolResults) out.truncated = true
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
