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
import {
  MAX_ARG_CHARS,
  errorResponse,
  parseCapabilitiesRequest,
  parseRenderRequest,
  type CapabilitiesResponse,
  type RenderRequest,
  type RenderResponse,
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
  logger?: { info(msg: string, ...args: unknown[]): void; warn(msg: string, ...args: unknown[]): void }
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
