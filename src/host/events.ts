/**
 * 事件形状声明。
 *
 * 这里**不 import @deepseek-ai/dsh-session-format**：阶段一要求脱离 DSH 跑，
 * 而 DSH 的会话事件是通用的 `{ type, seq, time, data }` 载体，没有可复用的判别联合。
 * 因此按真实日志（v4 格式）观测到的形状声明一份**宽松**的本地类型：
 * 字段尽量可选，未知字段一律忽略，投影器对缺失字段做防御。
 *
 * 已核对（2026-11，从 ~/.dsh/sessions 的真实会话抽取）：
 * - `user/message`     data = Message（role=user）
 * - `assistant/message` data = { turn, step, message }
 * - `system/message`   data = { turn, step, message }（硬约束：丢弃）
 * - `tool/call`        data = { turn, step, callId, name, arguments }
 * - `tool/result`      data = { turn, step, message: { role:'tool', toolCallId, content } }
 * - `turn/start` `turn/end` `step/start` `step/end`
 * - `session/title`    data = { title }
 * - `request/context`  data = { provider, model }
 */

export interface RawPart {
  type?: string
  text?: string
  id?: string
  name?: string
  /** tool-call 参数：JSON 字符串 */
  arguments?: unknown
  /** 某些版本把 reasoning 放在 thinking 里 */
  thinking?: string
  [key: string]: unknown
}

export interface RawMessage {
  role?: string
  id?: string
  content?: RawPart[] | string
  source?: { kind?: string; [key: string]: unknown }
  model?: string
  toolCallId?: string
  createdAt?: number
  [key: string]: unknown
}

export interface RawEvent {
  type?: string
  seq?: number
  time?: number
  data?: Record<string, unknown>
  [key: string]: unknown
}

/** 从任意对象里安全取字段。 */
export function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

export function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

export function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}
