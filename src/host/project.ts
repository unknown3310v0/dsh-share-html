/**
 * M2 — 投影器：事件流 → SessionModel。
 *
 * 纯函数：不读文件、不碰时钟、不联网。同样的 events 永远得到同样的 model
 * （`exportedAt` 由调用方传入，不在这里取 `Date.now()`）。
 *
 * 关键行为：
 * - **硬约束在投影期就丢弃**（DESIGN 4.3）：system / developer 消息、
 *   非 `source.kind === 'user'` 的用户角色上下文，一律不进模型。
 *   丢弃计数写进 `dropped`，供 stats 与警告使用。
 * - **轮次切分**：一条真实用户消息开启新一轮，后续 assistant 全部归属该轮
 *   （DESIGN O4：沿用「user → 下一 user」）。
 * - **工具结果配对**：`tool/result` 按 `toolCallId` 配回 `tool/call`，
 *   配不上的孤立结果直接丢弃——孤立的工具结果没有上下文，读起来是噪音。
 * - assistant 的 `tool-call` 部分不单独成块：真正的调用与结果在 `tool/call` /
 *   `tool/result` 事件里，两边都记会出现重复卡片。
 */

import {
  emptyDropped,
  type AskedAnswer,
  type AskedQuestion,
  type Block,
  type ChangesBlock,
  type DroppedCounts,
  type EmbeddedImage,
  type FileMeta,
  type ImageRef,
  type Message,
  type RetrievalItem,
  type Role,
  type SessionModel,
  type ToolCallBlock,
  type ToolStatus,
  type Turn,
} from './model.ts'
import { asNumber, asRecord, asString, type RawEvent, type RawMessage, type RawPart } from './events.ts'

/** 投影选项。 */
export interface ProjectOptions {
  /** 会话 id；未给时从首个事件或空串兜底 */
  sessionId?: string
  /** 会话标题；未给时尝试从 `session/title` 事件取 */
  title?: string
  /** 导出时间，由调用方注入以保持纯函数 */
  exportedAt?: number
  /** 单条工具结果最多保留的字符数（超出截断并标 truncated）。缺省不限制 */
  maxToolResultChars?: number
  /**
   * 文件改动摘要，按 `workspace/changes` 事件的 seq 索引。
   *
   * DSH 的事件 payload 只有 `{turn}`，明细要由 Host 侧用
   * `ctx.workspaceChanges.summary(sessionId, seq)` 取回后传进来。
   * 取不到就没有这个键——此时整块不渲染（而不是渲染成「未改动」）。
   */
  changes?: ReadonlyMap<number, ChangesBlock>
  /**
   * 已内嵌的图片，按 attachmentId 索引。
   *
   * 由 Host 侧在导出前抓取（见 session.ts 的 collectImages），
   * project 只负责把它们挂到对应的块上 —— 投影本身仍是纯函数。
   */
  images?: ReadonlyMap<string, EmbeddedImage>
  /**
   * 交付文件的图片，按文件路径索引。
   *
   * 与 images 分开是因为来源不同：images 来自会话里的附件引用，
   * 这个来自导出时对磁盘文件的读取（见 session.ts 的 attachDeliverableImages）。
   * 同样是 Map —— 传数组会被类型防御挡下并退化为无图。
   */
  deliverableImages?: ReadonlyMap<string, EmbeddedImage>
}

const DEFAULT_TITLE = 'Untitled session'

/** user 消息里哪些 source.kind 算「真实用户输入」。其余一律视为注入上下文。 */
const USER_SOURCE_KINDS = new Set(['user'])

export function project(events: readonly RawEvent[], options: ProjectOptions = {}): SessionModel {
  const dropped: DroppedCounts = emptyDropped()
  const turns: Turn[] = []
  let current: Turn | null = null
  let sessionTitle: string | undefined
  let sessionId = options.sessionId
  let lastModel: string | undefined

  /** 工具调用登记表：callId → 块引用，用于结果回填 */
  const pendingCalls = new Map<string, ToolCallBlock>()
  /** 块的归属消息：callId → assistant message，便于结果落到正确消息上 */
  const callOwner = new Map<string, Message>()

  const openTurn = (user: Message | null, at?: number): Turn => {
    const turn: Turn = {
      index: turns.length + 1,
      user,
      assistants: [],
      // 默认 open：只有真的收到 turn/end 才算结束
      status: 'open',
    }
    if (at !== undefined) turn.startedAt = at
    turns.push(turn)
    current = turn
    return turn
  }

  /** 当前轮；若还没有助手容器则补一个空的（理论上不会发生，防御用）。 */
  const ensureTurn = (): Turn => current ?? openTurn(null)

  /** 取/建一条属于当前轮的 assistant 消息，按 turn/step 归并。 */
  const assistantSlot = new Map<string, Message>()
  const clearStepSlots = () => assistantSlot.clear()

  const getAssistant = (turnNo: number, stepNo: number, at?: number): Message => {
    const key = `${turnNo}:${stepNo}`
    const existing = assistantSlot.get(key)
    if (existing) return existing
    const turn = ensureTurn()
    const msg: Message = { id: `a-${turnNo}-${stepNo}-${turn.assistants.length}`, role: 'assistant', blocks: [], step: stepNo }
    if (at !== undefined) msg.at = at
    turn.assistants.push(msg)
    assistantSlot.set(key, msg)
    return msg
  }

  for (const raw of events) {
    const type = asString(raw.type) ?? ''
    const data = asRecord(raw.data) ?? {}
    const at = asNumber(raw.time)

    switch (type) {
      case 'session/title': {
        const title = asString(data.title)
        if (title && title.trim()) sessionTitle = title.trim()
        break
      }

      case 'request/context': {
        const model = asString(data.model)
        if (model) lastModel = model
        break
      }

      // ---- 硬约束：直接丢弃 ------------------------------------------------
      case 'system/message':
      case 'developer/message': {
        dropped.systemMessages += 1
        break
      }

      // ---- 用户消息 -------------------------------------------------------
      case 'user/message': {
        const msg = asRecord(data) as RawMessage | null
        if (!msg) break
        const kind = asString(asRecord(msg.source)?.kind)
        // 只有 kind === 'user' 才是真人输入；其余（runtime-context / skill-catalog /
        // liangshen-tool-catalog / agent-instructions …）都是注入的上下文。
        if (!kind || !USER_SOURCE_KINDS.has(kind)) {
          dropped.injectedUserContext += 1
          break
        }
        const user = projectUserMessage(msg, at, dropped)
        if (!user) break
        openTurn(user, at)
        clearStepSlots()
        break
      }

      // ---- 助手消息 -------------------------------------------------------
      case 'assistant/message': {
        const msg = asRecord(data.message) as RawMessage | null
        if (!msg) break
        const turnNo = asNumber(data.turn) ?? ensureTurn().index
        const stepNo = asNumber(data.step) ?? 1
        const target = getAssistant(turnNo, stepNo, at)
        if (lastModel && !target.model) target.model = lastModel
        collectAssistantBlocks(msg, target, dropped)
        break
      }

      // ---- 工具调用 -------------------------------------------------------
      case 'tool/call': {
        const callId = asString(data.callId)
        const name = asString(data.name) ?? 'tool'
        const rawArgs = data.arguments
        const argsText = typeof rawArgs === 'string' ? rawArgs : rawArgs === undefined ? undefined : JSON.stringify(rawArgs)
        const turnNo = asNumber(data.turn) ?? ensureTurn().index
        const stepNo = asNumber(data.step) ?? 1
        const owner = getAssistant(turnNo, stepNo, at)
        // 工具调用是过程信息，作为独立块挂在它所属的那条 assistant 消息末尾。
        const block: ToolCallBlock = { kind: 'tool', name, status: 'pending' }
        if (callId) block.callId = callId
        if (argsText !== undefined) block.args = argsText
        const fields = argsToFields(rawArgs)
        if (fields.length) block.argsFields = fields
        // ask_user_question：把参数里的 questions 解析成结构，渲染成问答卡片
        if (name === 'ask_user_question' || name === 'request_user_input') {
          const questions = parseAskedQuestions(rawArgs)
          if (questions.length) block.questions = questions
        }
        owner.blocks.push(block)
        if (callId) {
          pendingCalls.set(callId, block)
          callOwner.set(callId, owner)
        }
        break
      }

      // ---- 工具结果 -------------------------------------------------------
      case 'tool/result': {
        const msg = asRecord(data.message) as RawMessage | null
        if (!msg) break
        const callId = asString(msg.toolCallId) ?? asString(asRecord(msg.source)?.callId)
        if (!callId) break
        const block = pendingCalls.get(callId)
        const owner = callOwner.get(callId)
        if (!block || !owner) break // 孤立结果：没有对应调用，不渲染
        const text = partsToText(msg.content)
        const isError = msg.isError === true || asRecord(data)?.isError === true
        applyResult(block, text, isError, options.maxToolResultChars)
        // 工具结果里的图片（如 read_image 的截图）：记下引用，导出时抓缩略图。
        // 它们来自 AI 的产出，读者需要看到实际画面。
        const resultImages = extractImages(msg.content)
        if (resultImages.length) block.resultImages = resultImages
        // ask_user_question 的回答：从结果 JSON 里取 answers
        if (block.questions?.length) {
          const answers = parseAskedAnswers(text)
          if (answers.length) block.answers = answers
        }
        break
      }

      // ---- 轮次与步骤边界 -----------------------------------------------
      case 'turn/start': {
        // 有些会话没有 turn/start（被裁剪的日志），有就补上开始时间
        if (current !== null && current.startedAt === undefined && at !== undefined) current.startedAt = at
        break
      }
      case 'turn/end': {
        if (current !== null) {
          current.status = 'closed'
          if (at !== undefined) current.endedAt = at
          const reasonKind = asString(asRecord(data.reason)?.kind)
          // DSH 只有这几种；认不出按正常完成处理
          current.endReason = reasonKind === 'aborted' || reasonKind === 'interrupted' || reasonKind === 'error'
            ? reasonKind
            : 'completed'
        }
        current = null
        clearStepSlots()
        break
      }

      // ---- 本轮文件改动摘要 -----------------------------------------------
      // 事件本身只有 {turn}，明细靠 options.changes 从 Host 取回。
      // 挂到本轮最后一条 assistant 消息上，渲染在轮末（与 DSH 的位置一致）。
      case 'workspace/changes': {
        const changes = options.changes?.get(raw.seq ?? -1)
        if (!changes || !changes.files.length) break
        const turnNo = asNumber(data.turn)
        const turn = turnNo !== undefined ? turns.find((t) => t.index === turnNo) ?? current : current
        if (!turn) break
        const last = turn.assistants[turn.assistants.length - 1]
        if (last) {
          last.blocks.push(changes)
        } else {
          // 该轮还没有 assistant 消息（一轮只改了文件、没说话）：补一个容器，只放改动块
          const host = { id: `changes-${turn.index}`, role: 'assistant' as Role, blocks: [changes as Block] }
          if (at !== undefined) host.at = at
          turn.assistants.push(host)
        }
        break
      }
      // ---- 交付文件卡片 -----------------------------------------------
      // AI 生成/修改完文件后主动交付的东西。DSH 在轮末渲染成文件卡片，
      // 带一句面向读者的说明。旧实现完全没处理这个事件，所以产出的文件不显示。
      case 'deliverables/presented': {
        const list = Array.isArray(data.files) ? data.files : []
        const files = list
          .map((item) => {
            const rec = asRecord(item)
            const path = asString(rec?.path)
            if (!path) return null
            const description = asString(rec?.description)
            const file = { path } as { path: string; description?: string }
            if (description && description.trim()) file.description = description.trim()
            return file
          })
          .filter((f): f is { path: string; description?: string } => f !== null)
        if (!files.length) break
        // 挂到当前轮（deliverables 事件总在该轮的 turn/end 之前）
        const turn = current
        if (!turn) break
        turn.assistants.push({
          id: `deliverables-${turn.index}-${raw.seq ?? 0}`,
          role: 'assistant' as Role,
          blocks: [{ kind: 'deliverables', files }],
        })
        break
      }

      case 'step/end':
        break

      default: {
        // 不认识的类型不计入 dropped（它没被丢弃，只是不关心）。
        break
      }
    }
  }

  // 丢弃还没等到结果的工具（status === 'pending'）。
  //
  // DSH 在运行中把这类调用的 visibility 设为 'hidden'（conversation-nodes/tool.ts
  // 的 buildViewNode：preparing 阶段不渲染）。导出产物对齐这个行为 ——
  // 「调用了但没返回」对读者没有信息量，留着反而误以为它失败了。
  for (const turn of turns) {
    for (let i = 0; i < turn.assistants.length; i += 1) {
      const msg = turn.assistants[i]
      if (!msg) continue
      // 例外：ask_user_question 即使没等到回答也要保留 —— 它是用户实际
      // 看到（并可能正在犹豫）的一次交互，丢掉会让读者以为从没问过。
      const kept = msg.blocks.filter((b) => !(
        b.kind === 'tool'
        && b.status === 'pending'
        && b.questions === undefined
      ))
      if (kept.length === msg.blocks.length) continue
      dropped.pendingToolCalls += msg.blocks.length - kept.length
      turn.assistants[i] = { ...msg, blocks: kept }
    }
  }

  // 算出每一轮的「最终答案」在哪个 step，渲染层据此切分折叠边界
  for (const turn of turns) {
    turn.answerStep = latestAnswerStep(turn)
  }

  // 把已内嵌的图片挂到对应的块上。
  // 找不到对应图片（Host 拿不到附件）的引用直接丢掉，不留空卡片。
  // 防御：images 必须是 Map；传成数组/对象（如 JSON 往返后）时退回「没有图片」，
  // 而不是在 imageMap.get() 处抛 TypeError 让整次导出失败。
  const rawImages: unknown = options.images
  const imageMap = rawImages instanceof Map ? (rawImages as ReadonlyMap<string, EmbeddedImage>) : undefined
  const lookup = (ref: ImageRef | undefined): EmbeddedImage | undefined =>
    ref === undefined ? undefined : imageMap?.get(ref.attachmentId)

  // 交付图片回填：按文件路径把磁盘读到的缩略图挂到对应卡片上
  const rawDeliverable: unknown = options.deliverableImages
  const deliverableMap = rawDeliverable instanceof Map
    ? (rawDeliverable as ReadonlyMap<string, EmbeddedImage>)
    : undefined

  for (const turn of turns) {
    if (turn.user) {
      // 用户消息：图片从文件卡片里摘出来，单独成为一个图片块放在卡片之后
      const userImages: EmbeddedImage[] = []
      const keptBlocks: Block[] = []
      for (const block of turn.user.blocks) {
        if (block.kind !== 'files') {
          keptBlocks.push(block)
          continue
        }
        const kept: FileMeta[] = []
        for (const f of block.files) {
          const img = lookup(f.image)
          if (img) userImages.push({ ...img, ...(f.name ? { name: f.name } : {}) })
          else kept.push(f)
        }
        if (kept.length) keptBlocks.push({ kind: 'files', files: kept })
      }
      if (userImages.length) keptBlocks.push({ kind: 'images', images: userImages })
      turn.user.blocks = keptBlocks
    }

    for (const msg of turn.assistants) {
      for (const block of msg.blocks) {
        if (block.kind === 'tool' && block.resultImages?.length) {
          const imgs = block.resultImages.map(lookup).filter((i): i is EmbeddedImage => i !== undefined)
          if (imgs.length) block.resultImageData = imgs
        }
        if (block.kind === 'deliverables' && deliverableMap) {
          for (const file of block.files) {
            const img = deliverableMap.get(file.path)
            if (img) file.image = img
          }
        }
        // 助手内容里的图片：把占位块换成真正的图片块
        if (block.kind === 'images') {
          const refs = (block as unknown as { imageRefs?: ImageRef[] }).imageRefs ?? []
          const imgs = refs.map(lookup).filter((i): i is EmbeddedImage => i !== undefined)
          if (imgs.length) block.images = imgs
        }
      }
    }
  }

  const model: SessionModel = {
    id: sessionId ?? '',
    title: options.title?.trim() || sessionTitle || DEFAULT_TITLE,
    turns: pruneEmptyTurns(turns),
    dropped,
  }
  if (options.exportedAt !== undefined) model.exportedAt = options.exportedAt
  return model
}

// ---------------------------------------------------------------------------
// 局部工具函数
// ---------------------------------------------------------------------------

function projectUserMessage(msg: RawMessage, at: number | undefined, dropped: DroppedCounts): Message | null {
  const blocks: Block[] = []
  const files: FileMeta[] = []

  if (typeof msg.content === 'string') {
    if (msg.content.trim()) blocks.push({ kind: 'text', md: msg.content })
  } else if (Array.isArray(msg.content)) {
    for (const part of msg.content) {
      const p = asRecord(part) as RawPart | null
      if (!p) continue
      switch (p.type) {
        case 'text': {
          const text = asString(p.text)
          if (text && text.trim()) blocks.push({ kind: 'text', md: text })
          break
        }
        case 'image': {
          // 真实结构：{ type: 'image', attachment: { attachmentId, mediaType, bytes, width, height, name? } }
          // 字节本身不外带，但保留 durable 引用 —— Host 侧据此在导出时抓缩略图。
          dropped.attachmentBytes += 1
          const a = asRecord(p.attachment)
          const meta: FileMeta = {
            name: asString(a?.name) ?? asString(p.name) ?? 'image',
            type: 'IMG',
          }
          const bytes = asNumber(a?.bytes) ?? asNumber(p.bytes) ?? asNumber(p.size)
          if (bytes !== undefined) meta.bytes = bytes
          const image = asImageRef(a)
          if (image) meta.image = image
          files.push(meta)
          break
        }
        case 'file':
        case 'attachment': {
          // 真实结构：{ type: 'file', attachment: { attachmentId, name, bytes } }
          // —— name / bytes 都嵌在 attachment 里，不在 part 顶层。旧代码只读 p.name，
          // 于是所有用户上传的文件都被判成「没有文件名」，整张卡片静默消失。
          const a = asRecord(p.attachment)
          const name = asString(a?.name) ?? asString(p.name) ?? asString(p.filename)
          if (!name) {
            dropped.attachmentBytes += 1
            break
          }
          const meta: FileMeta = { name, type: fileType(name) }
          const mediaType = asString(a?.mediaType)
          if (mediaType) meta.type = mediaType
          const bytes = asNumber(a?.bytes) ?? asNumber(p.bytes) ?? asNumber(p.size)
          if (bytes !== undefined) meta.bytes = bytes
          files.push(meta)
          break
        }
        default:
          // 用户消息里的 tool-call / reasoning 等不该出现，忽略即可
          break
      }
    }
  }

  if (files.length) blocks.push({ kind: 'files', files })

  if (!blocks.length) return null

  const id = asString(msg.id) ?? `u-${at ?? 0}`
  const message: Message = { id, role: 'user' as Role, blocks }
  if (at !== undefined) message.at = at
  return message
}

function collectAssistantBlocks(msg: RawMessage, target: Message, dropped: DroppedCounts): void {
  if (typeof msg.content === 'string') {
    if (msg.content.trim()) target.blocks.push({ kind: 'text', md: msg.content })
    return
  }
  if (!Array.isArray(msg.content)) return

  for (const part of msg.content) {
    const p = asRecord(part) as RawPart | null
    if (!p) continue
    switch (p.type) {
      case 'text': {
        const text = asString(p.text)
        if (text && text.trim()) target.blocks.push({ kind: 'text', md: text })
        break
      }
      case 'reasoning':
      case 'thinking': {
        const text = asString(p.text) ?? asString(p.thinking)
        if (text && text.trim()) target.blocks.push({ kind: 'reasoning', text })
        break
      }
      case 'image': {
        // 助手消息里的图片（部分适配器会把它放在回复内容里）：
        // 保留引用，导出时抓缩略图；字节不内联到模型。
        const a = asRecord(p.attachment)
        const image = asImageRef(a)
        if (image) {
          target.blocks.push({ kind: 'images', images: [], imageRefs: [image] } as unknown as Block)
        }
        dropped.attachmentBytes += 1
        break
      }
      case 'file':
      case 'attachment': {
        // DSH 的 file 块只出现在用户消息/命令里，助手回复正常不会有；
        // 真出现了也别当成未知类型吞掉，按用户侧同一套元信息渲染。
        const a = asRecord(p.attachment)
        const name = asString(a?.name) ?? asString(p.name) ?? asString(p.filename)
        if (!name) {
          dropped.attachmentBytes += 1
          break
        }
        const meta: FileMeta = { name, type: asString(a?.mediaType) ?? fileType(name) }
        const bytes = asNumber(a?.bytes) ?? asNumber(p.bytes) ?? asNumber(p.size)
        if (bytes !== undefined) meta.bytes = bytes
        target.blocks.push({ kind: 'files', files: [meta] })
        break
      }
      case 'tool-call':
      case 'tool-call-delta':
        // 真正的调用记录在 `tool/call` 事件里，这里跳过避免重复
        break
      default:
        break
    }
  }
}

function applyResult(block: ToolCallBlock, text: string, isError: boolean, maxChars: number | undefined): void {
  block.status = isError ? 'error' : 'ok'
  let value = text
  if (maxChars !== undefined && maxChars >= 0 && value.length > maxChars) {
    value = value.slice(0, maxChars)
    block.truncated = true
  }
  block.result = value
}

/** 消息 content 数组 → 纯文本（工具结果可能是多段）。 */
/**
 * 把会话里的图片附件结构解析成 ImageRef。
 *
 * 结构见 DSH 的 ImageAttachmentRef：
 * `{ attachmentId, mediaType, bytes, width, height, name? }`
 * 缺 attachmentId 或 mediaType 就不认 —— 没有它们取不到图。
 */
/** 从工具结果的 content 里取出所有图片引用。 */
export function extractImages(content: unknown): ImageRef[] {
  if (!Array.isArray(content)) return []
  const out: ImageRef[] = []
  for (const part of content) {
    const rec = asRecord(part)
    if (rec?.type !== 'image') continue
    const ref = asImageRef(rec.attachment)
    if (ref) out.push(ref)
  }
  return out
}

export function asImageRef(value: unknown): ImageRef | null {
  const rec = asRecord(value)
  if (!rec) return null
  const attachmentId = asString(rec.attachmentId)
  const mediaType = asString(rec.mediaType)
  if (!attachmentId || !mediaType || !mediaType.startsWith('image/')) return null
  const ref: ImageRef = { attachmentId, mediaType }
  const bytes = asNumber(rec.bytes)
  if (bytes !== undefined) ref.bytes = bytes
  const width = asNumber(rec.width)
  if (width !== undefined) ref.width = width
  const height = asNumber(rec.height)
  if (height !== undefined) ref.height = height
  const name = asString(rec.name)
  if (name) ref.name = name
  return ref
}

export function partsToText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const out: string[] = []
  for (const part of content) {
    const p = asRecord(part)
    if (!p) continue
    const text = asString(p.text)
    if (text !== undefined) out.push(text)
    else if (p.type === 'image') out.push('[image]')
  }
  return out.join('\n')
}

/** 工具参数 → 结构化字段列表。JSON 对象才拆；否则原样一行。 */
/**
 * 从 `ask_user_question` 的调用参数里取出问题列表。
 *
 * 参数形如 `{ questions: [{ id, header?, question, options?, multi_select? }] }`。
 * 解析失败或形状不对就返回空数组 —— 调用方据此退回普通的工具渲染。
 */
export function parseAskedQuestions(rawArgs: unknown): AskedQuestion[] {
  let parsed: unknown = rawArgs
  if (typeof rawArgs === 'string') {
    try {
      parsed = JSON.parse(rawArgs)
    } catch {
      return []
    }
  }
  const rec = asRecord(parsed)
  const list = Array.isArray(rec?.questions) ? rec.questions : null
  if (!list) return []
  const out: AskedQuestion[] = []
  for (const item of list) {
    const q = asRecord(item)
    if (!q) continue
    const text = asString(q.question)
    if (!text) continue
    const question: AskedQuestion = { id: asString(q.id) ?? String(out.length), question: text }
    const header = asString(q.header)
    if (header) question.header = header
    if (Array.isArray(q.options)) {
      const options: Array<{ label: string; description?: string }> = []
      for (const opt of q.options) {
        const o = asRecord(opt)
        const label = asString(o?.label)
        if (!label) continue
        const description = asString(o?.description)
        options.push(description ? { label, description } : { label })
      }
      if (options.length) question.options = options
    }
    // DSH 用 multi_select，工具 schema 里也有 multiSelect 写法，两种都认
    const multi = q.multi_select === true || q.multiSelect === true
    if (multi) question.multiSelect = true
    out.push(question)
  }
  return out
}

/**
 * 从 `ask_user_question` 的结果里取出回答。
 *
 * 结果形如 `{"answers":[{"id":"q1","selected":["选项 A"],"custom":"..."}]}`；
 * 有些适配器把它包在 content 的 text 里，所以调用方传进来的是纯文本。
 */
export function parseAskedAnswers(text: string): AskedAnswer[] {
  const trimmed = text.trim()
  if (!trimmed) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return []
  }
  const rec = asRecord(parsed)
  const list = Array.isArray(rec?.answers) ? rec.answers : null
  if (!list) return []
  const out: AskedAnswer[] = []
  for (const item of list) {
    const a = asRecord(item)
    if (!a) continue
    const id = asString(a.id)
    if (!id) continue
    const selected = Array.isArray(a.selected)
      ? a.selected.map((v) => asString(v)).filter((v): v is string => typeof v === 'string' && v !== '')
      : []
    const custom = asString(a.custom)
    const answer: AskedAnswer = { id, selected }
    if (custom && custom.trim()) answer.custom = custom
    out.push(answer)
  }
  return out
}

/**
 * 判定这一轮的「最终答案」在哪个 step —— 对齐 DSH 的 `latestAnswer()`。
 *
 * 三条规则缺一不可：
 *   1. 只看**最后一个 step**
 *   2. 必须有实际回复内容（非空 text / reasoning）
 *   3. **不能含任何工具调用** —— 还在用工具，说明没到最终答案
 *
 * 不满足就返回 null，渲染层把整轮助手输出都当成「过程」。
 */
export function latestAnswerStep(turn: Turn): number | null {
  const last = turn.assistants[turn.assistants.length - 1]
  if (!last || last.step === undefined) return null
  const hasReply = last.blocks.some((b) => {
    if (b.kind === 'text') return b.md.trim() !== ''
    return b.kind === 'reasoning' && b.text.trim() !== ''
  })
  if (!hasReply) return null
  if (last.blocks.some((b) => b.kind === 'tool')) return null
  return last.step
}

export function argsToFields(rawArgs: unknown): Array<{ key: string; value: string }> {
  let parsed: unknown = rawArgs
  if (typeof rawArgs === 'string') {
    try {
      parsed = JSON.parse(rawArgs)
    } catch {
      return rawArgs.trim() ? [{ key: '', value: rawArgs }] : []
    }
  }
  const rec = asRecord(parsed)
  if (!rec) return []
  const fields: Array<{ key: string; value: string }> = []
  for (const [key, value] of Object.entries(rec)) {
    fields.push({ key, value: stringifyArg(value) })
  }
  return fields
}

function stringifyArg(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === null || value === undefined) return String(value)
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

const EXT_TYPE: Record<string, string> = {
  png: 'PNG', jpg: 'JPG', jpeg: 'JPG', gif: 'GIF', webp: 'WEBP', svg: 'SVG', bmp: 'BMP', ico: 'ICO',
  pdf: 'PDF', doc: 'DOC', docx: 'DOCX', xls: 'XLS', xlsx: 'XLSX', ppt: 'PPT', pptx: 'PPTX',
  csv: 'CSV', tsv: 'TSV', json: 'JSON', jsonl: 'JSONL', xml: 'XML', yaml: 'YAML', yml: 'YAML',
  txt: 'TXT', md: 'MD', html: 'HTML', htm: 'HTML', css: 'CSS', scss: 'SCSS', less: 'LESS',
  js: 'JS', mjs: 'MJS', cjs: 'CJS', ts: 'TS', tsx: 'TSX', jsx: 'JSX', vue: 'VUE',
  py: 'PY', go: 'GO', rs: 'RS', java: 'JAVA', kt: 'KT', c: 'C', h: 'H', cpp: 'CPP', hpp: 'HPP',
  cs: 'CS', rb: 'RB', php: 'PHP', sh: 'SH', bash: 'SH', zsh: 'SH', ps1: 'PS1',
  sql: 'SQL', sqlite: 'SQLITE', db: 'DB', zip: 'ZIP', gz: 'GZ', tar: 'TAR', rar: 'RAR', '7z': '7Z',
  ipynb: 'IPYNB', toml: 'TOML', ini: 'INI', log: 'LOG', env: 'ENV',
}

/** 由文件名推导类型标签（大写扩展名，兜底 `FILE`）。 */
export function fileType(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? name
  const dot = base.lastIndexOf('.')
  if (dot <= 0 || dot === base.length - 1) return 'FILE'
  const ext = base.slice(dot + 1).toLowerCase()
  return EXT_TYPE[ext] ?? ext.toUpperCase().slice(0, 8)
}

/** 去掉首尾空轮（只有空 assistant、无 user 也无内容），并重排 index。 */
function pruneEmptyTurns(turns: Turn[]): Turn[] {
  const kept = turns.filter((t) => t.user !== null || t.assistants.some((m) => m.blocks.length > 0))
  return kept.map((t, i) => ({ ...t, index: i + 1 }))
}

/** 工具块里尚未配到结果的，统一标 pending（会话被截断时会出现）。 */
export function finalizeStatuses(model: SessionModel): SessionModel {
  // 目前 project 已在构造时置 pending，此函数保留给「结果事件缺失」的显式收尾，
  // 让调用方（Host 半）有统一的钩子。纯函数，可安全重复调用。
  return model
}
