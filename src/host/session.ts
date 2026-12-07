/**
 * M7 — Host 半：通过 sessionQuery 读取真实会话事件。
 *
 * 职责边界（DESIGN 3.1）：**只负责取事件，不负责渲染逻辑**。
 * 渲染全部复用阶段一的纯函数（src/host/index.ts 的 exportSession）。
 *
 * 刻意不依赖 dsh-session-format 的类型：`readSession` 返回的就是
 * `{ session, events }`，事件是 `{ type, seq, time, data }`，与阶段一的
 * `RawEvent` 形状一致，因此不需要把 DSH 的类型拖进构建。
 */

import type { RawEvent } from './events.ts'
import { exportSession } from './index.ts'
import { project } from './project.ts'
import type { Turn } from './model.ts'
import type { ChangesBlock, DeliverablesBlock, EmbeddedImage, FileDiff, ImageRef, SessionModel } from './model.ts'
import { readFile, stat } from 'node:fs/promises'
import {
  MAX_ARG_CHARS,
  errorResponse,
  parseCapabilitiesRequest,
  parseRenderRequest,
  type CapabilitiesResponse,
  type RenderRequest,
  type RenderResponse,
  type TurnSummary,
  type TurnsResponse,
} from './contract.ts'
import { presetInclude, shareOptions, type Preset } from './policy.ts'
import { VERSION } from './index.ts'

/** DSH 会话事件的最小形状（readSession 的返回值经 JSON 化后就是这个）。 */
interface LogSnapshot {
  session?: { id?: string; createdAt?: number; cwd?: string }
  events?: Array<{ type?: string; seq?: number; time?: number; data?: unknown }>
}

/** Host 半拿到的 ctx 上会用到的能力（只声明用到的部分）。 */
export interface HostContext {
  sessionQuery: {
    readSession(sessionId: string): Promise<LogSnapshot>
    readTitle?(sessionId: string): Promise<{ title?: string } | undefined>
  }
  /**
   * 本轮文件改动摘要。
   *
   * 会话日志里 `workspace/changes` 事件只存 `{turn}`，明细由这个服务从
   * Host 内存里取。**只有会话仍被本 Host 持有、进程没重启时才取得到**；
   * 重启后导出旧会话一律拿不到，此时该块整体不渲染。
   */
  workspaceChanges?: {
    summary(
      sessionId: string,
      seq: number,
    ): WorkspaceChangesSummary | undefined
    /**
     * 取某个文件的逐行对比。
     *
     * 与 summary 同源（都在 Host 内存里），但可能是异步的 —— 它会现算
     * 对比。取不到返回 undefined（会话已释放 / 重启后旧会话）。
     */
    diff(
      sessionId: string,
      seq: number,
      index: number,
      signal: AbortSignal,
    ): Promise<WorkspaceFileDiff | undefined>
  }
  /**
   * 图片附件服务。
   *
   * `readImageRequest(ref, target)` 按目标尺寸重新编码 —— DSH 内部完成
   * 解码/缩放/压缩，插件不需要引入任何图像库。
   * 取不到（服务未挂载、附件已清理）就跳过该图。
   */
  attachments?: {
    readImageRequest(
      ref: { attachmentId: string; mediaType: string; bytes: number; width: number; height: number },
      target: { width: number; height: number; maxBytes: number },
      signal?: AbortSignal,
    ): Promise<{ data: Uint8Array; mediaType: string; bytes: number; width: number; height: number }>
  }
  logger?: { info(msg: string, ...args: unknown[]): void; warn(msg: string, ...args: unknown[]): void }
}

/** DSH `workspaceChanges.diff()` 的返回形状（只声明用到的字段）。 */
export interface WorkspaceFileDiff {
  kind: 'text' | 'binary' | 'oversized'
  path: string
  display: string
  before?: boolean
  after?: boolean
  hunks?: Array<{ oldStart: number; oldLines: number; newStart: number; newLines: number; lines: string[] }>
  coarse?: boolean
}

/** DSH `workspaceChanges.summary()` 的返回形状（只声明用到的字段）。 */
export interface WorkspaceChangesSummary {
  turn: number
  cwd: string
  files: Array<{
    path: string
    display: string
    added: number
    deleted: number
    binary?: true
    oversized?: true
  }>
  total: number
  added: number
  deleted: number
}

/** 单次导出的产物硬上限：超过就带 warning 而不是让浏览器卡死（DESIGN 7）。 */
export const MAX_HTML_BYTES = 8 * 1024 * 1024
/** 读取事件时的上限，超出截断并告警。 */
export const MAX_EVENTS = 200_000

export interface ShareHostOptions {
  /** 覆盖当前时间（测试注入，保持纯逻辑可测） */
  now?: () => number
  /** 时区名，用于时间格式化与文件名 */
  timeZone?: string
}

/**
 * 把一次导出请求跑成 HTML。这是 Host 半唯一的业务函数。
 * @param ctx - 插件上下文（需要 sessionQuery）。
 * @param rawRequest - 已从 wire 解码的 JSON，可能是任意形状。
 * @param options - 测试注入点。
 * @returns render 响应，或统一形状的错误对象。
 */
export async function renderForRequest(
  ctx: HostContext,
  rawRequest: unknown,
  options: ShareHostOptions = {},
): Promise<RenderResponse | ReturnType<typeof errorResponse>> {
  try {
    const request = parseRenderRequest(rawRequest)
    const now = options.now ?? Date.now
    const timeZone = options.timeZone ?? defaultTimeZone()

    const snapshot = await ctx.sessionQuery.readSession(request.sessionId)
    const events = toRawEvents(snapshot)

    let title: string | undefined
    try {
      const snapshotTitle = await ctx.sessionQuery.readTitle?.(request.sessionId)
      const value = snapshotTitle?.title
      if (value && typeof value === 'string' && value.trim()) title = value.trim()
    } catch {
      // 标题取不到不影响导出：project 会从 session/title 事件里找
    }

    const truncatedEvents = events.length > MAX_EVENTS ? events.slice(0, MAX_EVENTS) : events
    const warnings: string[] = []
    if (truncatedEvents.length < events.length) {
      warnings.push(`会话事件过多，仅导出前 ${MAX_EVENTS} 条（共 ${events.length} 条）`)
    }

    const changes = await collectChanges(ctx, request.sessionId, truncatedEvents)

    // 把请求里的逐项开关解析成一份自洽的 include（派生值、档位语义都在这里收敛）。
    // 图片与折叠头的判定都基于它 —— 不要直接看 request.include，那里可能缺键。
    const include = shareOptions(request.preset as Preset, {
      ...(request.turns !== undefined ? { turns: request.turns } : {}),
      ...(request.include ? { include: request.include } : {}),
      ...(request.redact !== undefined ? { redact: request.redact } : {}),
    }).include

    // 图片：先投影一次找出所有图片引用，再统一抓缩略图。
    // 之所以要「投影两次」：引用散落在用户附件、助手块、工具结果三处，
    // 只有走完 project 才知道有哪些；而 project 是纯函数，跑两遍很便宜。
    // 图片跟着「附件」开关走（policy 已把 images 收敛成 files），
    // 关掉附件时连抓都不抓 —— 省掉一轮附件解码。
    const wantImages = include.images
    let images: EmbeddedImage[] = []
    let deliverableImages = new Map<string, EmbeddedImage>()
    if (wantImages) {
      const preview = project(truncatedEvents, {})
      const refs = collectImageRefs(preview)
      if (refs.length) images = await collectImages(ctx, refs)
      // 交付文件里的图片：从磁盘读进来内嵌，让卡片能点开看大图。
      // 注意：这里改的是 preview 里的块，而渲染用的是 exportSession 内部
      // 重新 project 的模型 —— 所以必须把结果按路径收进 deliverableImages
      // 一并传下去，否则图片在第二次投影时就丢了。
      const deliverableBlocks = [...iterDeliverables(preview)]
      if (deliverableBlocks.length) {
        await attachDeliverableImages(ctx, deliverableBlocks)
        for (const block of deliverableBlocks) {
          for (const file of block.files) {
            if (file.image) deliverableImages.set(file.path, file.image)
          }
        }
      }
    }

    const out = exportSession({
      events: truncatedEvents,
      preset: request.preset as Preset,
      // 把解算后的 include 原样交给内核：exportSession 会再归一化一次（幂等），
      // 但派生值（images / modelDuration）与档位语义在这里就已经定稿，
      // 不会出现「抓图时按开、渲染时按关」这种两套判定。
      options: {
        ...(request.turns !== undefined ? { turns: request.turns } : {}),
        include,
        ...(request.redact !== undefined ? { redact: request.redact } : {}),
      },
      redactOptions: {
        mode: request.redactMode ?? 'mask',
        email: request.redactEmail ?? true,
        internalIp: request.redactInternalIp ?? true,
      },
      projectOptions: {
        sessionId: request.sessionId,
        ...(title ? { title } : {}),
        // images 是数组，projectOptions.images 要的是 Map —— 这里必须转换。
        // 直接传数组会让 project 里的 imageMap.get() 抛 TypeError。
        ...(images.length ? { images: new Map(images.map((i) => [i.key, i])) } : {}),
        ...(deliverableImages.size ? { deliverableImages } : {}),
        ...(changes.size ? { changes } : {}),
      },
      meta: { timeZone },
      exportedAt: now(),
    })

    const bytes = Buffer.byteLength(out.html, 'utf8')
    if (bytes > MAX_HTML_BYTES) {
      throw new Error(`产物 ${(bytes / 1024 / 1024).toFixed(1)}MB 超过 ${MAX_HTML_BYTES / 1024 / 1024}MB 上限，请改用更小的粒度或减少轮次`)
    }

    return {
      filename: out.filename,
      html: out.html,
      stats: {
        turns: out.render.turns,
        messages: out.render.messages,
        toolCalls: out.render.toolCalls,
        bytes,
        elapsedMs: out.render.elapsedMs,
      },
      warnings: [...warnings, ...out.warnings],
      redaction: {
        total: out.redaction.total,
        mode: out.redaction.mode,
        hits: out.redaction.hits,
      },
    }
  } catch (error) {
    return errorResponse(error)
  }
}

/** capabilities 是纯常量响应，不触碰会话数据。 */
export function capabilitiesForRequest(rawRequest: unknown): CapabilitiesResponse | ReturnType<typeof errorResponse> {
  try {
    parseCapabilitiesRequest(rawRequest)
  } catch (error) {
    return errorResponse(error)
  }
  const include = presetInclude('full')
  return {
    version: VERSION,
    presets: ['conversation', 'process', 'full'],
    includeKeys: Object.keys(include).filter((key) => key !== 'fileBytes'),
    limits: { maxTurns: 10_000, maxArgChars: MAX_ARG_CHARS },
    fileBytes: false,
  }
}

/** 摘要里用户提问保留的最大字符数；多出来的截断，别把正文搬过 RPC。 */
const SUMMARY_MAX = 80

/** 把一段可能带换行/空白的文本压成单行摘要。 */
function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? flat.slice(0, max - 1) + '…' : flat
}

/** 从一条 user 消息里抽首段文本作为摘要；没有文本块时给空串。 */
function userSummary(turn: Turn): string {
  const blocks = turn.user?.blocks ?? []
  for (const block of blocks) {
    if (block.kind === 'text' && block.md.trim()) {
      return oneLine(block.md, SUMMARY_MAX)
    }
  }
  return ''
}

/** 统计一轮里的工具调用数（用于让用户判断这轮值不值得导「过程」）。 */
function countToolCalls(turn: Turn): number {
  let n = 0
  for (const message of turn.assistants) {
    for (const block of message.blocks) {
      if (block.kind === 'tool') n += 1
    }
  }
  return n
}

/**
 * 轮次清单：给「选择导出哪些轮」的 UI 用。
 *
 * 只返回摘要与计数，不返回正文——目录不等于内容，选完再走 render 取真的。
 * 注意这里**不套预设过滤**：目录要展示会话的全部轮次，而不是某档粒度下的轮次。
 */
export async function turnSummariesForRequest(
  ctx: HostContext,
  rawRequest: unknown,
  _options: ShareHostOptions = {},
): Promise<TurnsResponse | ReturnType<typeof errorResponse>> {
  try {
    const request = parseRenderRequest({ ...(rawRequest as Record<string, unknown>), preset: 'full' })
    const snapshot = await ctx.sessionQuery.readSession(request.sessionId)
    const events = toRawEvents(snapshot)
    const truncated = events.length > MAX_EVENTS ? events.slice(0, MAX_EVENTS) : events
    const model = project(truncated, { sessionId: request.sessionId })

    const turns: TurnSummary[] = model.turns.map((turn) => {
      const summary: TurnSummary = {
        index: turn.index,
        summary: userSummary(turn),
        assistants: turn.assistants.length,
        toolCalls: countToolCalls(turn),
      }
      if (turn.user?.at !== undefined) summary.at = turn.user.at
      return summary
    })

    return { turns, total: model.turns.length }
  } catch (error) {
    return errorResponse(error)
  }
}

/** readSession 的事件转成本包的 RawEvent；顺带把 seq/time 收敛成数字。 */
export function toRawEvents(snapshot: LogSnapshot): RawEvent[] {
  const events = Array.isArray(snapshot.events) ? snapshot.events : []
  const out: RawEvent[] = []
  for (const event of events) {
    if (!event || typeof event.type !== 'string') continue
    const raw: RawEvent = { type: event.type }
    if (typeof event.seq === 'number') raw.seq = event.seq
    if (typeof event.time === 'number') raw.time = event.time
    if (event.data !== undefined && event.data !== null && typeof event.data === 'object') {
      raw.data = event.data as Record<string, unknown>
    }
    out.push(raw)
  }
  return out
}

/**
 * 把每个 `workspace/changes` 事件对应的文件改动摘要取回来，按事件 seq 索引。
 *
 * 三个前提，缺一个就返回空表（整块不渲染，而不是渲染成「没有改动」）：
 *   1. Host 上下文里有 `workspaceChanges` 服务
 *   2. 该会话仍被这个 Host 持有（重启后内存里就没了）
 *   3. Host 认得出这个 seq
 *
 * 单条取失败不影响整体：跳过它，其余照常渲染。
 */
export async function collectChanges(
  ctx: HostContext,
  sessionId: string,
  events: readonly RawEvent[],
): Promise<Map<number, ChangesBlock>> {
  const out = new Map<number, ChangesBlock>()
  const service = ctx.workspaceChanges
  if (!service) return out

  for (const event of events) {
    if (event.type !== 'workspace/changes') continue
    const seq = event.seq
    if (typeof seq !== 'number') continue
    let summary: WorkspaceChangesSummary | undefined
    try {
      summary = service.summary(sessionId, seq)
    } catch (error) {
      ctx.logger?.warn('[dsh-share-html] 读取文件改动摘要失败（seq=%s）：%s', seq, String(error))
      continue
    }
    if (!summary || !Array.isArray(summary.files)) continue
    const files = summary.files.map((f) => ({
      path: f.path,
      display: f.display,
      added: f.added,
      deleted: f.deleted,
      ...(f.binary === true ? { binary: true } : {}),
      ...(f.oversized === true ? { oversized: true } : {}),
    }))
    // 逐文件抓 diff：读者点开文件要看的是对比内容，静态产物必须提前内嵌
    const diffs = await collectDiffs(ctx, service, sessionId, seq, files.length)
    out.set(seq, {
      kind: 'changes',
      files,
      total: summary.total,
      added: summary.added,
      deleted: summary.deleted,
      ...(diffs.size ? { diffs } : {}),
    })
  }
  return out
}

/**
 * 抓取一份改动摘要里每个文件的逐行对比。
 *
 * 单个文件失败不影响其它文件：跳过那一个，渲染时该行不可点。
 * 有并发上限 —— 大改动（几十个文件）时避免一次开太多 git 进程。
 */
const DIFF_CONCURRENCY = 4

async function collectDiffs(
  ctx: HostContext,
  service: NonNullable<HostContext['workspaceChanges']>,
  sessionId: string,
  seq: number,
  count: number,
): Promise<Map<number, FileDiff>> {
  const out = new Map<number, FileDiff>()
  if (count === 0) return out

  const take = async (index: number): Promise<void> => {
    const controller = new AbortController()
    try {
      const diff = await service.diff(sessionId, seq, index, controller.signal)
      if (!diff) return
      const file: FileDiff = { kind: diff.kind }
      if (diff.kind === 'text') {
        if (diff.before !== undefined) file.before = diff.before
        if (diff.after !== undefined) file.after = diff.after
        if (diff.coarse === true) file.coarse = true
        file.hunks = (diff.hunks ?? []).map((h) => ({
          oldStart: h.oldStart,
          oldLines: h.oldLines,
          newStart: h.newStart,
          newLines: h.newLines,
          lines: Array.isArray(h.lines) ? h.lines.map((l) => String(l)) : [],
        }))
      }
      out.set(index, file)
    } catch (error) {
      ctx.logger?.warn('[dsh-share-html] 读取 diff 失败（seq=%s index=%s）：%s', seq, index, String(error))
    }
  }

  // 分批并发
  let next = 0
  const workers: Promise<void>[] = []
  for (let w = 0; w < Math.min(DIFF_CONCURRENCY, count); w += 1) {
    workers.push((async () => {
      for (;;) {
        const index = next
        next += 1
        if (index >= count) return
        await take(index)
      }
    })())
  }
  await Promise.all(workers)
  return out
}

/**
 * 从投影结果里收集所有图片引用（去重）。
 *
 * 三个来源：用户附件里的 `FileMeta.image`、助手块里的 `ImagesBlock`、
 * 工具结果里的 `ToolCallBlock.resultImages`。
 */
export function collectImageRefs(model: SessionModel): ImageRef[] {
  const seen = new Set<string>()
  const out: ImageRef[] = []
  const push = (ref: ImageRef | undefined): void => {
    if (!ref || seen.has(ref.attachmentId)) return
    seen.add(ref.attachmentId)
    out.push(ref)
  }
  for (const turn of model.turns) {
    if (turn.user) {
      for (const block of turn.user.blocks) {
        if (block.kind !== 'files') continue
        for (const f of block.files) push(f.image)
      }
    }
    for (const msg of turn.assistants) {
      for (const block of msg.blocks) {
        if (block.kind === 'tool') {
          for (const ref of block.resultImages ?? []) push(ref)
        }
        // 助手消息里直接内嵌的图片（部分适配器会这么做）
        if (block.kind === 'images') {
          for (const ref of (block as unknown as { imageRefs?: ImageRef[] }).imageRefs ?? []) push(ref)
        }
      }
    }
  }
  return out
}

/** 遍历模型里的交付块（供 Host 侧回填图片用）。 */
function* iterDeliverables(model: SessionModel): Generator<DeliverablesBlock> {
  for (const turn of model.turns) {
    for (const msg of turn.assistants) {
      for (const block of msg.blocks) {
        if (block.kind === 'deliverables') yield block
      }
    }
  }
}

/** 交付文件里算「图片」的扩展名。 */
const DELIVERABLE_IMAGE_RE = /\.(png|jpe?g|webp|gif)$/i
/** 单个交付图片读取上限：超过就不内嵌（避免一张巨大的图撑爆产物）。 */
const DELIVERABLE_IMAGE_MAX_BYTES = 8 * 1024 * 1024

/**
 * 把交付列表里的图片文件读进来并生成缩略图。
 *
 * DSH 的 present 工具只记 `{ path, description }`；运行时会从磁盘打开文件。
 * 静态产物没有这个能力，所以导出时直接读盘 ——
 * 这也让「AI 交付了一张图」在产物里能真正点开看。
 *
 * 读不到（文件已删除、过大、不是真图片）不抛错，只在卡片上标注。
 */
export async function attachDeliverableImages(
  ctx: HostContext,
  blocks: readonly DeliverablesBlock[],
): Promise<void> {
  if (!blocks.length) return
  const service = ctx.attachments

  for (const block of blocks) {
    for (const file of block.files) {
      if (!DELIVERABLE_IMAGE_RE.test(file.path)) continue
      try {
        const info = await stat(file.path)
        if (!info.isFile()) {
          file.imageMissing = '不是文件'
          continue
        }
        if (info.size > DELIVERABLE_IMAGE_MAX_BYTES) {
          file.imageMissing = '文件过大（>8MB），未内嵌'
          continue
        }
        const bytes = await readFile(file.path)
        // 有 attachments 服务就借它做缩放编码；没有就直接内嵌原图
        if (service) {
          const meta = probeImageSize(bytes)
          if (meta) {
            const target = {
              width: THUMB_MAX_WIDTH,
              height: Math.max(1, Math.round(THUMB_MAX_WIDTH * (meta.height / meta.width))),
              maxBytes: THUMB_MAX_BYTES,
            }
            try {
              const thumb = await service.readImageRequest(
                { attachmentId: `file:${file.path}`, mediaType: meta.mediaType, bytes: bytes.length, width: meta.width, height: meta.height },
                target,
                new AbortController().signal,
              )
              if (thumb?.data?.length) {
                file.image = {
                  key: file.path,
                  thumb: toDataUri(thumb.data, thumb.mediaType),
                  width: thumb.width,
                  height: thumb.height,
                  thumbBytes: thumb.bytes,
                  ...(file.description ? { name: file.description } : {}),
                }
                continue
              }
            } catch {
              // 服务拒绝（比如不是合法附件）→ 退回直接内嵌
            }
          }
        }
        // 兜底：原图直接内嵌（不做缩放，体积由 DELIVERABLE_IMAGE_MAX_BYTES 兜住）。
        // 尺寸仍尽力从图片头解析 —— 渲染层用它算宽高比，0x0 会让缩略图变形。
        const meta = probeImageSize(bytes)
        const mime = meta?.mediaType
          ?? (() => {
            const ext = DELIVERABLE_IMAGE_RE.exec(file.path)?.[1]?.toLowerCase()
            return ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg'
              : ext === 'webp' ? 'image/webp'
                : ext === 'gif' ? 'image/gif' : 'image/png'
          })()
        file.image = {
          key: file.path,
          thumb: toDataUri(bytes, mime),
          width: meta?.width ?? 0,
          height: meta?.height ?? 0,
          thumbBytes: bytes.length,
          ...(file.description ? { name: file.description } : {}),
        }
      } catch (error) {
        file.imageMissing = '文件读取失败'
        ctx.logger?.warn('[dsh-share-html] 读取交付图片失败（%s）：%s', file.path, String(error))
      }
    }
  }
}

/** 从图片头里读宽高与类型。读不出返回 undefined。 */
export function probeImageSize(data: Uint8Array): { width: number; height: number; mediaType: string } | undefined {
  // PNG: 89 50 4E 47 ... IHDR 在偏移 16/20
  if (data.length > 24 && data[0] === 0x89 && data[1] === 0x50) {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
    return { width: view.getUint32(16), height: view.getUint32(20), mediaType: 'image/png' }
  }
  // GIF: GIF8x, 宽高在 6/8（小端 16 位）
  if (data.length > 10 && data[0] === 0x47 && data[1] === 0x49 && data[2] === 0x46) {
    const width = data[6]! | (data[7]! << 8)
    const height = data[8]! | (data[9]! << 8)
    return { width, height, mediaType: 'image/gif' }
  }
  // JPEG: 扫 SOF0/SOF2 段
  if (data.length > 4 && data[0] === 0xff && data[1] === 0xd8) {
    let i = 2
    while (i < data.length - 9) {
      if (data[i] !== 0xff) { i += 1; continue }
      const marker = data[i + 1]!
      const length = (data[i + 2]! << 8) | data[i + 3]!
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        const height = (data[i + 5]! << 8) | data[i + 6]!
        const width = (data[i + 7]! << 8) | data[i + 8]!
        return { width, height, mediaType: 'image/jpeg' }
      }
      i += 2 + length
    }
  }
  // WebP: RIFF....WEBP
  if (data.length > 30 && data[0] === 0x52 && data[1] === 0x49 && data[8] === 0x57) {
    return { width: 0, height: 0, mediaType: 'image/webp' }
  }
  return undefined
}

/** 缩略图目标宽度（像素）。超过这个宽度的图会被缩小，小图保持原尺寸。 */
export const THUMB_MAX_WIDTH = 320
/** 缩略图目标字节数上限。JPEG 在这个尺寸下通常 20-40KB。 */
const THUMB_MAX_BYTES = 48 * 1024
/** 全图内嵌的总预算：超过就不再内嵌新图，退回占位，避免产物无限膨胀。 */
export const FULL_IMAGE_BUDGET = 2 * 1024 * 1024

/**
 * 把一批图片引用抓成可内嵌的 data URI。
 *
 * 策略：
 *   1. 先按 320px 宽取「缩略图」——只要这个，体积可控
 *   2. 全图（原尺寸）单独预算：累计不超过 2MB 才内嵌，超了就只留缩略图
 *      读者点缩略图时，有全图看全图，没有就放大缩略图
 *
 * 用 DSH 的 readImageRequest 做重编码 —— 它内部就是解码 + 缩放 + 压缩，
 * 所以插件不需要任何图像库依赖。
 */
export async function collectImages(
  ctx: HostContext,
  refs: readonly ImageRef[],
): Promise<EmbeddedImage[]> {
  const service = ctx.attachments
  if (!service || !refs.length) return []
  const out: EmbeddedImage[] = []
  let fullBudget = FULL_IMAGE_BUDGET

  for (const ref of refs) {
    const full = { ...ref, bytes: ref.bytes ?? 0, width: ref.width ?? 0, height: ref.height ?? 0 }
    try {
      // 1) 缩略图：长边收到 320px
      const longSide = THUMB_MAX_WIDTH
      const ratio = full.width > 0 && full.height > 0 ? full.height / full.width : 1
      const thumbTarget = {
        width: longSide,
        height: Math.max(1, Math.round(longSide * ratio)),
        maxBytes: THUMB_MAX_BYTES,
      }
      const thumb = await service.readImageRequest(full, thumbTarget, new AbortController().signal)
      if (!thumb?.data?.length) continue
      const thumbUri = toDataUri(thumb.data, thumb.mediaType)

      const image: EmbeddedImage = {
        key: ref.attachmentId,
        thumb: thumbUri,
        width: thumb.width,
        height: thumb.height,
        thumbBytes: thumb.bytes,
      }
      if (ref.name) image.name = ref.name

      // 2) 全图：预算够就内嵌原尺寸
      if (fullBudget > 0 && full.bytes > 0 && full.bytes <= fullBudget) {
        try {
          const fullImage = await service.readImageRequest(full, {
            width: full.width || full.bytes,
            height: full.height || full.bytes,
            maxBytes: full.bytes,
          }, new AbortController().signal)
          if (fullImage?.data?.length && fullImage.bytes <= fullBudget) {
            image.full = toDataUri(fullImage.data, fullImage.mediaType)
            image.fullBytes = fullImage.bytes
            fullBudget -= fullImage.bytes
          }
        } catch {
          // 全图取不到不影响缩略图：读者放大时看到的是缩略图本身
        }
      }

      out.push(image)
    } catch (error) {
      ctx.logger?.warn('[dsh-share-html] 读取图片失败（%s）：%s', ref.attachmentId, String(error))
    }
  }
  return out
}

/** Uint8Array → `data:<mime>;base64,…`。产物必须自包含，所以不用对象 URL。 */
export function toDataUri(data: Uint8Array, mediaType: string): string {
  return `data:${mediaType};base64,${Buffer.from(data).toString('base64')}`
}

function defaultTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone
  } catch {
    return undefined
  }
}

/**
 * 处理器表：与 contract.ts 的 RPC_METHODS 一一对应。
 * `harness.handle(method, fn)` 或包形式的路由都从这里取。
 */
export function createHandlers(ctx: HostContext, options: ShareHostOptions = {}) {
  return {
    'share-html/capabilities': (args: unknown) => capabilitiesForRequest(args),
    'share-html/turns': (args: unknown) => turnSummariesForRequest(ctx, args, options),
    'share-html/render': (args: unknown) => renderForRequest(ctx, args, options),
    'share-html/inspect': async (args: unknown) => {
      // inspect 走同一条链路，只是不把 HTML 回传：用于弹窗里"选完就能看到规模"
      const result = await renderForRequest(ctx, args, options)
      if ('__error' in result) return result
      return {
        filename: result.filename,
        stats: result.stats,
        warnings: result.warnings,
        redaction: { total: result.redaction.total, mode: result.redaction.mode },
      }
    },
  }
}

export type { RenderRequest, RenderResponse, CapabilitiesResponse, SharePreset } from './contract.ts'
