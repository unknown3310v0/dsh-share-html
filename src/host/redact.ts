/**
 * M4 — 脱敏（best-effort）。
 *
 * 设计要点：
 * 1. **纯 JS 哈希**：`mask-hash` 要求「同值同标记、不同值不同标记」，
 *    用 FNV-1a 32 位摘要即可，不引 `node:crypto` —— 这个模块要在宿主和浏览器两侧都能跑，
 *    而且必须**同步**（渲染是同步流水线）。
 * 2. **先长后短**：正则按「长模式优先」排列，避免 `sk-xxx` 先被短规则吃掉一半。
 * 3. **best-effort 是事实，不是免责声明**：脱敏结果里会记录命中计数，
 *    渲染层据此在页脚写「已脱敏 N 处」，不给用户「一定干净」的错觉。
 * 4. **不改入参**：返回新模型。
 */

import type { Block, Message, RetrievalItem, SessionModel, ToolCallBlock } from './model.ts'

export type RedactMode = 'mask' | 'mask-hash'

export interface RedactOptions {
  mode?: RedactMode
  /** 内网 IP 是否脱敏（DESIGN 6：复盘时可能要保留，默认脱敏） */
  internalIp?: boolean
  /** 邮箱是否脱敏 */
  email?: boolean
  /** 是否把绝对路径折叠成 basename（DESIGN 7：默认不写绝对路径） */
  stripAbsolutePaths?: boolean
}

export interface RedactStats {
  /** 各类命中次数，键是规则名 */
  hits: Record<string, number>
  /** 总命中次数 */
  total: number
  mode: RedactMode
}

export interface RedactResult {
  model: SessionModel
  stats: RedactStats
}

const HASH_TAG = '#'

/** FNV-1a 32 位，返回 8 位十六进制。同输入同输出、跨平台稳定。 */
export function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

interface Rule {
  name: string
  re: RegExp
  /** 第二个捕获组存在时，只替换这个组（保留前缀如 `Bearer `） */
  enabled: (o: Required<RedactOptions>) => boolean
}

const LONG_HEX = /(?<![0-9a-zA-Z])(?:[0-9a-fA-F]{32,})(?![0-9a-zA-Z])/g

const RULES: Rule[] = [
  // ---- 私钥块：必须最先，否则块内的 base64 会被别的规则切碎 ----
  {
    name: 'private-key',
    re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    enabled: () => true,
  },
  // ---- Authorization 头 ----
  { name: 'authorization', re: /\b(Authorization\s*:\s*)((?:Bearer|Basic|Token)\s+[^\s"'\\]+)/gi, enabled: () => true },
  { name: 'bearer', re: /\b(Bearer\s+)([A-Za-z0-9._~+/-]{12,}=*)/g, enabled: () => true },
  // ---- 各类 API Key ----
  { name: 'openai-key', re: /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}/g, enabled: () => true },
  { name: 'anthropic-key', re: /\bsk-ant-[A-Za-z0-9_-]{16,}/g, enabled: () => true },
  { name: 'github-pat', re: /\bgh[pousr]_[A-Za-z0-9]{20,}/g, enabled: () => true },
  { name: 'aws-key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, enabled: () => true },
  { name: 'google-key', re: /\bAIza[0-9A-Za-z_-]{30,}/g, enabled: () => true },
  { name: 'slack-token', re: /\bxox[baprs]-[0-9A-Za-z-]{10,}/g, enabled: () => true },
  { name: 'jwt', re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, enabled: () => true },
  // ---- 数据库 URL 中的凭证 ----
  {
    name: 'db-url-credential',
    re: /\b((?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|amqp|mssql):\/\/)[^\s:/@]+:[^\s@/]+@/gi,
    enabled: () => true,
  },
  // ---- 长 hex（凭证常见形态）----
  { name: 'long-hex', re: LONG_HEX, enabled: () => true },
  // ---- 邮箱 ----
  {
    name: 'email',
    re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    enabled: (o) => o.email,
  },
  // ---- 内网 IP（10/8、172.16/12、192.168/16、127/8、169.254/16）----
  {
    name: 'internal-ip',
    re: /\b(?:10\.\d{1,3}|127\.\d{1,3}|192\.168|169\.254|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/g,
    enabled: (o) => o.internalIp,
  },
]

/** 绝对路径：/home/xxx、/Users/xxx、C:\Users\xxx 等，折叠成 basename。 */
const ABS_PATH = /(?<![\w:/\\])(?:\/(?:home|Users|root|private\/var)\/[^\s"'`<>()[\],;|]*|[A-Za-z]:\\Users\\[^\s"'`<>()[\],;|]*)/g

interface Hits extends Record<string, number> {}

function record(hits: Hits, name: string): void {
  hits[name] = (hits[name] ?? 0) + 1
}

/** 对一段文本执行脱敏。纯函数。 */
export function redactText(text: string, options: RedactOptions = {}, hits?: Hits): string {
  const opts: Required<RedactOptions> = {
    mode: options.mode ?? 'mask',
    internalIp: options.internalIp ?? true,
    email: options.email ?? true,
    stripAbsolutePaths: options.stripAbsolutePaths ?? true,
  }
  const bucket: Hits = hits ?? {}
  const mark = (value: string): string => (opts.mode === 'mask-hash' ? `${HASH_TAG}${fnv1aHex(value)}` : '[REDACTED]')
  let out = text

  for (const rule of RULES) {
    if (!rule.enabled(opts)) continue
    out = out.replace(rule.re, (match: string, ...groups: unknown[]) => {
      // 有捕获组时保留第 1 组前缀，只替换第 2 组
      const g1 = typeof groups[0] === 'string' ? (groups[0] as string) : undefined
      const g2 = typeof groups[1] === 'string' ? (groups[1] as string) : undefined
      record(bucket, rule.name)
      if (g1 !== undefined && g2 !== undefined) {
        return g1 + mark(g2)
      }
      return mark(match)
    })
  }

  if (opts.stripAbsolutePaths) {
    out = out.replace(ABS_PATH, (match: string) => {
      record(bucket, 'absolute-path')
      const base = match.split(/[\\/]/).filter(Boolean).pop() ?? match
      return `…/${base}`
    })
  }

  return out
}

// ---------------------------------------------------------------------------
// 模型级脱敏
// ---------------------------------------------------------------------------

/** 对整份模型脱敏，返回新模型与命中统计。 */
export function redact(model: SessionModel, options: RedactOptions = {}): RedactResult {
  const hits: Hits = {}
  const turns = model.turns.map((turn) => {
    const user = turn.user ? redactMessage(turn.user, options, hits) : null
    const assistants = turn.assistants.map((m) => redactMessage(m, options, hits))
    return { ...turn, user, assistants }
  })
  const total = Object.values(hits).reduce((a, b) => a + b, 0)
  return {
    model: { ...model, turns },
    stats: { hits, total, mode: options.mode ?? 'mask' },
  }
}

function redactMessage(msg: Message, options: RedactOptions, hits: Hits): Message {
  return { ...msg, blocks: msg.blocks.map((b) => redactBlock(b, options, hits)) }
}

function redactBlock(block: Block, options: RedactOptions, hits: Hits): Block {
  switch (block.kind) {
    case 'text':
      return { ...block, md: redactText(block.md, options, hits) }
    case 'reasoning':
      return { ...block, text: redactText(block.text, options, hits) }
    case 'research':
      return {
        ...block,
        title: redactText(block.title, options, hits),
        text: redactText(block.text, options, hits),
      }
    case 'retrieval': {
      const items: RetrievalItem[] = block.items.map((it) => {
        const next: RetrievalItem = { title: redactText(it.title, options, hits) }
        if (it.snippet !== undefined) next.snippet = redactText(it.snippet, options, hits)
        if (it.site !== undefined) next.site = redactText(it.site, options, hits)
        // 检索结果的 URL 不做逐字脱敏（脱完就不是链接了），
        // 由渲染层统一判定可否点击（见 html.ts 的 safeHref）。
        if (it.url !== undefined) next.url = it.url
        return next
      })
      const out: Block = { kind: 'retrieval', items }
      if (block.query !== undefined) out.query = redactText(block.query, options, hits)
      if (block.raw !== undefined) out.raw = redactText(block.raw, options, hits)
      return out
    }
    case 'files':
      // 文件名脱敏成 `…/basename` 形式，避免泄露目录结构
      return {
        kind: 'files',
        files: block.files.map((f) => ({ ...f, name: redactText(f.name, options, hits) })),
      }
    case 'images':
      // data URI 是图片字节，不脱敏；只脱敏文件名
      return {
        ...block,
        images: block.images.map((img) => (img.name === undefined ? img : { ...img, name: redactText(img.name, options, hits) })),
      }
    case 'deliverables':
      // 交付卡片：路径与说明都可能含敏感信息，一并脱敏。
      // 注意用 spread 保留 image / imageMissing —— 逐字段重建会让
      // 图片数据在这里静默丢失（这个坑已经踩过多次）。
      return {
        ...block,
        files: block.files.map((f) => {
          const next = { ...f, path: redactText(f.path, options, hits) }
          if (f.description !== undefined) next.description = redactText(f.description, options, hits)
          return next
        }),
      }
    case 'changes':
      // display 里可能带绝对路径或家目录路径（DSH 对工作目录之外的文件就是这样给），
      // 走同一套路径脱敏，否则改动列表会成为新的目录结构泄露点。
      return {
        ...block,
        files: block.files.map((f) => ({
          ...f,
          path: redactText(f.path, options, hits),
          display: redactText(f.display, options, hits),
        })),
      }
    case 'tool': {
      const out: ToolCallBlock = { ...block }
      if (block.args !== undefined) out.args = redactText(block.args, options, hits)
      if (block.argsFields) {
        out.argsFields = block.argsFields.map((f) => ({ key: f.key, value: redactText(f.value, options, hits) }))
      }
      if (block.result !== undefined) out.result = redactText(block.result, options, hits)
      return out
    }
  }
}
