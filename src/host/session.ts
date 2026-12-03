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
import type { ChangesBlock, FileDiff } from './model.ts'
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
import { presetInclude, type Preset, type ShareOptions } from './policy.ts'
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

    const shareOptions: Partial<ShareOptions> = {}
    if (request.turns !== undefined) shareOptions.turns = request.turns
    if (request.include) shareOptions.include = { ...presetInclude(request.preset as Preset), ...request.include } as ShareOptions['include']
    if (request.redact !== undefined) shareOptions.redact = request.redact

    const out = exportSession({
      events: truncatedEvents,
      preset: request.preset as Preset,
      options: shareOptions,
      redactOptions: {
        mode: request.redactMode ?? 'mask',
        email: request.redactEmail ?? true,
        internalIp: request.redactInternalIp ?? true,
      },
      projectOptions: {
        sessionId: request.sessionId,
        ...(title ? { title } : {}),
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
