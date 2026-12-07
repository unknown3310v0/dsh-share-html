/**
 * M8 — RPC 契约：请求参数校验与响应形状。
 *
 * 阶段二把「Client 想要什么」和「Host 愿意给什么」之间的边界收敛到这里：
 * - **严格校验**：未知字段、越界数值、缺失必填项一律拒绝，而不是"尽量接受"。
 *   DESIGN M8 的验收就是「非法入参被拒」。
 * - 校验函数是纯函数，不依赖 DSH，因此可脱离宿主单测。
 *
 * 为什么不用 zod：本包以纯 ESM 发布，阶段一已经零运行时依赖；
 * 这里手写的小校验器只有一百来行，比引一个 schema 库更容易在宿主进程里保持可控。
 */

export const RPC_METHODS = {
  /** 列出可导出的档位与开关能力（供弹窗初始化） */
  capabilities: 'share-html/capabilities',
  /** 为一次导出准备模型与统计（不返回 HTML，用于预览前的快速反馈） */
  inspect: 'share-html/inspect',
  /** 真正渲染出 HTML */
  render: 'share-html/render',
} as const

export type SharePreset = 'conversation' | 'process' | 'full'
const PRESETS: readonly SharePreset[] = ['conversation', 'process', 'full']

export interface RenderIncludeRequest {
  reasoning?: boolean
  retrieval?: boolean
  toolCalls?: boolean
  toolResults?: boolean
  toolArgumentChars?: number
  toolResultChars?: number
  /** 附件（文件元信息；图片是附件的一种，跟着它走） */
  files?: boolean
  deepResearch?: boolean
  /** 模型名与耗时 */
  modelMeta?: boolean
  /**
   * 图片缩略图。**派生值**：只有 `files === true` 时这个开关才作数，
   * 否则一律按 false 处理（见 policy.ts 的 normalizeInclude）。
   */
  images?: boolean
  /** 完整档的折叠头。可自由开关，与 modelMeta 正交 */
  foldProcess?: boolean
  /** 只留最终答案。对话档的档位语义，给了也解不开 */
  finalAnswerOnly?: boolean
}

export interface RenderRequest {
  sessionId: string
  preset: SharePreset
  turns?: number[] | null
  include?: RenderIncludeRequest
  redact?: boolean
  /** mask | mask-hash */
  redactMode?: 'mask' | 'mask-hash'
  /** 是否对邮箱脱敏 */
  redactEmail?: boolean
  /** 是否对内网 IP 脱敏 */
  redactInternalIp?: boolean
}

export class ContractError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'ContractError'
    this.code = code
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function rejectUnknown(prefix: string, input: Record<string, unknown>, allowed: readonly string[]): void {
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) {
      throw new ContractError('unknown-field', `${prefix} 不接受字段 "${key}"（允许：${allowed.join(', ')}）`)
    }
  }
}

function optionalBoolean(prefix: string, input: Record<string, unknown>, key: string): boolean | undefined {
  const value = input[key]
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') throw new ContractError('bad-type', `${prefix}.${key} 必须是布尔值`)
  return value
}

function optionalCount(prefix: string, input: Record<string, unknown>, key: string, max: number): number | undefined {
  const value = input[key]
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > max) {
    throw new ContractError('bad-range', `${prefix}.${key} 必须是 0..${max} 之间的整数`)
  }
  return value
}

const INCLUDE_KEYS = [
  'reasoning', 'retrieval', 'toolCalls', 'toolResults',
  'toolArgumentChars', 'toolResultChars',
  'files', 'deepResearch', 'modelMeta', 'images', 'foldProcess', 'finalAnswerOnly',
] as const

const REQUEST_KEYS = [
  'sessionId', 'preset', 'turns', 'include', 'redact',
  'redactMode', 'redactEmail', 'redactInternalIp',
] as const

/** 单次导出的体积上限（DESIGN 7：超大产物拖垮浏览器）。 */
export const MAX_TURNS = 10_000
export const MAX_ARG_CHARS = 100_000

/** 校验 render / inspect 请求。不通过时抛 ContractError。 */
export function parseRenderRequest(raw: unknown): RenderRequest {
  if (!isRecord(raw)) throw new ContractError('bad-shape', '请求必须是一个对象')
  rejectUnknown('请求', raw, REQUEST_KEYS)

  const sessionId = raw.sessionId
  if (typeof sessionId !== 'string' || !sessionId.trim()) {
    throw new ContractError('bad-session', 'sessionId 必须是非空字符串')
  }
  // 只接受这两种形态：带 session- 前缀的规范 id，或裸 uuid。挡掉路径穿越与空控制符。
  if (!/^(?:session-)?[A-Za-z0-9_-]{8,128}$/.test(sessionId)) {
    throw new ContractError('bad-session', 'sessionId 形态非法')
  }

  const preset = raw.preset
  if (typeof preset !== 'string' || !PRESETS.includes(preset as SharePreset)) {
    throw new ContractError('bad-preset', `preset 必须是 ${PRESETS.join(' / ')} 之一`)
  }

  let turns: number[] | null | undefined
  if (raw.turns !== undefined) {
    if (raw.turns === null) {
      turns = null
    } else if (Array.isArray(raw.turns)) {
      if (raw.turns.length > MAX_TURNS) throw new ContractError('bad-turns', `turns 最多 ${MAX_TURNS} 项`)
      for (const t of raw.turns) {
        if (typeof t !== 'number' || !Number.isInteger(t) || t < 1) {
          throw new ContractError('bad-turns', 'turns 只能包含 >= 1 的整数')
        }
      }
      turns = [...new Set(raw.turns as number[])].sort((a, b) => a - b)
    } else {
      throw new ContractError('bad-turns', 'turns 必须是整数数组或 null')
    }
  }

  let include: RenderIncludeRequest | undefined
  if (raw.include !== undefined) {
    if (!isRecord(raw.include)) throw new ContractError('bad-include', 'include 必须是对象')
    rejectUnknown('include', raw.include, INCLUDE_KEYS)
    include = {}
    for (const key of [
      'reasoning', 'retrieval', 'toolCalls', 'toolResults',
      'files', 'deepResearch', 'modelMeta', 'images', 'foldProcess', 'finalAnswerOnly',
    ] as const) {
      const value = optionalBoolean('include', raw.include, key)
      if (value !== undefined) include[key] = value
    }
    const argChars = optionalCount('include', raw.include, 'toolArgumentChars', MAX_ARG_CHARS)
    if (argChars !== undefined) include.toolArgumentChars = argChars
    const resChars = optionalCount('include', raw.include, 'toolResultChars', MAX_ARG_CHARS)
    if (resChars !== undefined) include.toolResultChars = resChars
    // images 只会收「仍然以 files 为真」的值：图片是附件的一种，
    // 不接受「关掉附件但保留图片」这种自相矛盾的请求（详见 policy.normalizeInclude）。
    if (include.images === true && include.files === false) include.images = false
    // fileBytes 是硬约束，客户端不该传；传了就被 rejectUnknown 挡掉
  }

  const redact = optionalBoolean('请求', raw, 'redact')
  const redactEmail = optionalBoolean('请求', raw, 'redactEmail')
  const redactInternalIp = optionalBoolean('请求', raw, 'redactInternalIp')

  let redactMode: 'mask' | 'mask-hash' | undefined
  if (raw.redactMode !== undefined) {
    if (raw.redactMode !== 'mask' && raw.redactMode !== 'mask-hash') {
      throw new ContractError('bad-redact-mode', 'redactMode 必须是 mask 或 mask-hash')
    }
    redactMode = raw.redactMode
  }

  const request: RenderRequest = { sessionId, preset: preset as SharePreset }
  if (turns !== undefined) request.turns = turns
  if (include !== undefined && Object.keys(include).length) request.include = include
  if (redact !== undefined) request.redact = redact
  if (redactMode !== undefined) request.redactMode = redactMode
  if (redactEmail !== undefined) request.redactEmail = redactEmail
  if (redactInternalIp !== undefined) request.redactInternalIp = redactInternalIp
  return request
}

/** capabilities 请求不带参数；带了任何字段就拒绝，避免以后悄悄漂移。 */
export function parseCapabilitiesRequest(raw: unknown): Record<string, never> {
  if (raw === undefined || raw === null) return {}
  if (!isRecord(raw)) throw new ContractError('bad-shape', 'capabilities 不接受参数')
  const keys = Object.keys(raw)
  if (keys.length > 0) {
    throw new ContractError('bad-shape', `capabilities 不接受参数（收到：${keys.join(', ')}）`)
  }
  return {}
}

/** 响应形状（仅作类型约束；运行时以 JSON 直接返回）。 */
export interface CapabilitiesResponse {
  version: string
  presets: SharePreset[]
  includeKeys: string[]
  limits: { maxTurns: number; maxArgChars: number }
  /** 恒为 false，向 UI 明示 v1 不支持内嵌文件字节 */
  fileBytes: false
}

export interface RenderResponse {
  filename: string
  html: string
  stats: {
    turns: number
    messages: number
    toolCalls: number
    bytes: number
    elapsedMs: number
  }
  warnings: string[]
  redaction: { total: number; mode: string; hits: Record<string, number> }
}

/**
 * 轮次清单的一行：给「选择导出哪些轮」用的目录，不含正文。
 * 只带摘要，是为了让一次列目录不把整段会话正文搬过 RPC。
 */
export interface TurnSummary {
  /** 1-based 轮次序号，与 render 请求的 turns 对齐 */
  index: number
  /** 该轮用户提问的首行摘要（截断后），空轮次给空串 */
  summary: string
  /** 该轮助手回复条数 */
  assistants: number
  /** 该轮是否有工具调用（用户判断要不要导「过程」的线索） */
  toolCalls: number
  /** 该轮用户消息的时间（epoch ms），取不到则缺省 */
  at?: number
}

export interface TurnsResponse {
  turns: TurnSummary[]
  /** 总轮数（含被后续过滤丢弃前的原始轮数） */
  total: number
}

/** 错误响应的统一形状（Client 侧据此显示可读原因）。 */
export interface ErrorResponse {
  __error: true
  code: string
  message: string
}

export function errorResponse(error: unknown): ErrorResponse {
  if (error instanceof ContractError) {
    return { __error: true, code: error.code, message: error.message }
  }
  const message = error instanceof Error ? error.message : String(error)
  return { __error: true, code: 'internal', message }
}
