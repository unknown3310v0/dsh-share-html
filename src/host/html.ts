/**
 * M6 — 会话模型 → 单文件 HTML。
 *
 * 硬性要求（DESIGN 5.3）：
 * - **零 `<script>`**：交互全靠 `<details>`。产物里连 `<script` 这个子串都不该出现。
 * - **零外链**：不引 CDN / 字体 / 图片，样式全部内联；链接只在正文里作为可点的 http(s)
 *   地址出现（那是内容，不是资源加载）。
 * - **深浅主题跟随系统**：两套令牌展开在同一个 `<style>` 里。
 * - 所有文本走 `esc()`；模型输出永远进不了标签位置。
 */

import type { Block, Message, SessionModel, ToolCallBlock, Turn } from './model.ts'
import { renderMarkdown, esc, safeHref } from './md.ts'
import { themeCss } from './theme.ts'
import { THEME_VERSION } from './tokens.generated.ts'

export const GENERATOR = 'dsh-share-html'

export interface RenderMeta {
  /** 版本号，写进 `<meta name="generator">` */
  version?: string
  /** 档位，写进 meta 便于日后辨认这份产物是哪个粒度 */
  preset?: string
  /** 脱敏命中数；> 0 时页脚显示 */
  redactions?: number
  /** 是否已脱敏 */
  redacted?: boolean
  /** 产物级的警告（截断、未脱敏等），写进 meta 并在页脚列出 */
  warnings?: string[]
  /** 导出时间（epoch ms） */
  exportedAt?: number
  /** 时区标识，用于把时间显示成本地格式 */
  timeZone?: string
  /** 语言 */
  lang?: string
}

export interface RenderStats {
  turns: number
  messages: number
  toolCalls: number
  elapsedMs: number
}

export interface RenderResult {
  html: string
  stats: RenderStats
  warnings: string[]
}

/** 主入口：纯函数，同一输入永远产出同一 HTML（时间由 meta 注入）。 */
export function renderHtml(model: SessionModel, meta: RenderMeta = {}): RenderResult {
  const started = performanceNow()
  const warnings: string[] = [...(meta.warnings ?? [])]
  const version = meta.version ?? '0.1.0'
  const lang = meta.lang ?? 'zh-CN'

  const stats: RenderStats = { turns: model.turns.length, messages: 0, toolCalls: 0, elapsedMs: 0 }

  const body: string[] = []
  for (const turn of model.turns) {
    if (turn.user) {
      stats.messages += 1
      body.push(renderUserMessage(turn.user))
    }
    const assistantBlocks: string[] = []
    /** 中间步骤（除最后一条消息外的全部内容），渲染后收进一个「过程」折叠块。 */
    const stepBlocks: string[] = []
    // 这一轮用到的模型：一轮可能跨多个 step，模型通常相同，去重后列在消息头部。
    const turnModels: string[] = []
    // 只有最后一条 assistant 消息是「最终回答」，其余都是中间步骤
    // （每一步夹一段说明 + 工具调用）。不分开的话，一轮几十步的会话会平铺出
    // 几十段正文，「已完成，用时」底下看起来像把别的轮次也吞进来了。
    const lastIndex = turn.assistants.length - 1
    for (const [i, msg] of turn.assistants.entries()) {
      stats.messages += 1
      stats.toolCalls += msg.blocks.filter((b) => b.kind === 'tool').length
      if (msg.model && !turnModels.includes(msg.model)) turnModels.push(msg.model)
      const rendered = renderAssistantMessage(msg, i !== lastIndex)
      if (!rendered) continue
      if (i === lastIndex) assistantBlocks.push(rendered)
      else if (rendered.trim()) stepBlocks.push(rendered)
    }
    // 一轮的助手输出收成一个 article，避免每 step 一个容器把间距撑散
    if (assistantBlocks.length || stepBlocks.length) {
      body.push(renderTurnArticle(turn, stepBlocks, assistantBlocks, turnModels))
    }
  }

  if (!body.length) {
    body.push('<p class="empty-note">这个会话在所选粒度下没有可导出的内容。</p>')
  }

  // ---- 产物级警告判定 ----
  if (meta.redacted === false) warnings.push('unredacted')
  if (model.dropped.systemMessages > 0) {
    warnings.push(`dropped ${model.dropped.systemMessages} system/developer message(s)`)
  }
  if (model.dropped.injectedUserContext > 0) {
    warnings.push(`dropped ${model.dropped.injectedUserContext} injected context message(s)`)
  }

  const html = buildDocument({ model, body: body.join('\n'), meta, version, lang, stats, warnings: dedupe(warnings) })
  stats.elapsedMs = Math.round(performanceNow() - started)
  return { html, stats, warnings: dedupe(warnings) }
}

// ---------------------------------------------------------------------------
// 文档骨架
// ---------------------------------------------------------------------------

function buildDocument(input: {
  model: SessionModel
  body: string
  meta: RenderMeta
  version: string
  lang: string
  stats: RenderStats
  warnings: string[]
}): string {
  const { model, body, meta, version, lang, stats, warnings } = input
  const title = model.title || 'Untitled session'
  const exportedAt = meta.exportedAt ?? model.exportedAt
  const metaWarnings = warnings.length ? warnings.join('; ') : 'none'

  const chips: string[] = []
  chips.push(`<span class="chip">${esc(String(stats.turns))} 轮</span>`)
  chips.push(`<span class="chip">${esc(String(stats.messages))} 条消息</span>`)
  if (stats.toolCalls) chips.push(`<span class="chip">${esc(String(stats.toolCalls))} 次工具调用</span>`)
  if (exportedAt !== undefined) {
    chips.push(`<span class="chip">导出于 ${esc(formatTime(exportedAt, meta.timeZone))}</span>`)
  }
  if (meta.preset) chips.push(`<span class="chip">粒度：${esc(presetLabel(meta.preset))}</span>`)
  if (meta.redacted === false) {
    chips.push('<span class="chip"><span class="badge warn">未脱敏</span></span>')
  } else if (meta.redactions && meta.redactions > 0) {
    chips.push(`<span class="chip"><span class="badge">已脱敏 ${esc(String(meta.redactions))} 处</span></span>`)
  }

  const footer = buildFooter({ meta, warnings, version, stats })

  return `<!DOCTYPE html>
<html lang="${esc(lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="${esc(GENERATOR)} ${esc(version)}">
<meta name="dsh-share-theme" content="${esc(THEME_VERSION)}">
<meta name="dsh-share-warnings" content="${esc(metaWarnings)}">
<meta name="dsh-share-preset" content="${esc(meta.preset ?? 'unknown')}">
<meta name="dsh-share-redacted" content="${meta.redacted === false ? 'false' : 'true'}">
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex, nofollow">
<title>${esc(title)}</title>
<style>
${themeCss()}</style>
</head>
<body>
<div class="doc">
<header class="doc-header">
<h1 class="doc-title">${esc(title)}</h1>
<div class="doc-meta">
${chips.join('\n')}
</div>
</header>
<main>
${body}
</main>
<footer class="doc-footer">
${footer}
</footer>
</div>
</body>
</html>
`
}

function buildFooter(input: {
  meta: RenderMeta
  warnings: string[]
  version: string
  stats: RenderStats
}): string {
  const { meta, warnings, version, stats } = input
  const lines: string[] = []
  lines.push(`<p>由 <code>${esc(GENERATOR)}</code> v${esc(version)} 从 DSH 会话导出（单一自包含文件，离线可用，不含脚本、不加载任何外部资源）。</p>`)
  if (meta.redacted === false) {
    lines.push('<p><strong>本文件未经脱敏</strong>：包含原始文本，分享前请自行检查是否含密钥、内网地址等敏感信息。</p>')
  } else {
    lines.push('<p>已按 best-effort 规则脱敏（API Key、令牌、私钥、邮箱、内网 IP、绝对路径）。自动脱敏可能漏判，分享前仍建议通读。</p>')
  }
  const notable = warnings.filter((w) => w !== 'unredacted')
  if (notable.length) {
    lines.push('<ul>')
    for (const w of notable) lines.push(`<li>${esc(w)}</li>`)
    lines.push('</ul>')
  }
  lines.push(`<p>统计：${esc(String(stats.turns))} 轮 / ${esc(String(stats.messages))} 条消息 / ${esc(String(stats.toolCalls))} 次工具调用。</p>`)
  return lines.join('\n')
}

// ---------------------------------------------------------------------------
// 消息
// ---------------------------------------------------------------------------

function renderUserMessage(msg: Message): string {
  const parts: string[] = []
  const fileBlocks = msg.blocks.filter((b) => b.kind === 'files')
  const textBlocks = msg.blocks.filter((b) => b.kind === 'text')

  for (const block of fileBlocks) {
    if (block.kind === 'files') parts.push(renderFiles(block.files))
  }
  for (const block of textBlocks) {
    if (block.kind === 'text') {
      // 用户消息里的文字按纯文本处理：保留换行，不解析 Markdown
      // （与 DSH 一致：用户输入原样显示，避免把用户的 `<` 当排版意图）
      parts.push(`<div class="bubble">${esc(block.md)}</div>`)
    }
  }
  return `<article class="msg" data-role="user">\n${parts.join('\n')}\n</article>`
}

/**
 * 一轮的助手输出。
 *
 * 结构对齐 DSH 原会话：一个可折叠的轮次头「已完成，用时 9分52秒」，
 * 展开后是过程与最终回答；收起时只留头部。
 *
 * 折叠与否是读者的事：`<details>` 带 `open` 表示默认展开。
 * 这里默认展开——导出的是一份要读的记录，不是要点的车轮；
 * 想让它默认收起，删掉 `open` 即可（CSS 与脚本都不用动）。
 */
/**
 * 一轮的助手输出。
 *
 * 分三层，对齐 DSH 原会话的样子：
 *   1. `<summary>` 轮次头 ——「已完成，用时 9分52秒」
 *   2. 「过程」折叠块 —— 中间每一步的说明与工具调用，默认收起
 *   3. 最终回答 —— 直接可见，不进任何折叠
 *
 * 关键点是第 2 层：中间步骤必须收起来。否则一轮几十步的会话会把几十段正文
 * 平铺在轮次头下面，读起来像是把后面几轮也折叠进了这一轮。
 */
function renderTurnArticle(
  turn: Turn,
  stepBlocks: string[],
  answerBlocks: string[],
  models: string[],
): string {
  const status = statusLabel(turn.status)
  const duration = turn.durationMs !== undefined ? formatDuration(turn.durationMs) : ''
  const metaParts = [status, duration ? `用时 ${duration}` : ''].filter(Boolean)
  const metaHtml = metaParts.length
    ? `<span class="turn-meta">${esc(metaParts.join('，'))}</span>`
    : ''
  const modelHtml = models.length
    ? `<span class="msg-model">${models.map(esc).join(' · ')}</span>`
    : ''

  // 中间步骤合成一个折叠块；只有一步时没必要多套一层
  const processHtml = stepBlocks.length
    ? renderDetails({
        kind: 'steps',
        summary: `过程（${stepBlocks.length} 步）`,
        body: stepBlocks.join('\n'),
        open: false,
      })
    : ''

  const inner = [processHtml, ...answerBlocks].filter(Boolean).join('\n')

  // 没有状态也没有模型名时，整个头部不渲染，避免留一条空行
  if (!metaHtml && !modelHtml) {
    return `<article class="msg" data-role="assistant">\n${inner}\n</article>`
  }
  return `<article class="msg" data-role="assistant">
<details class="turn" open>
<summary class="turn-head">${metaHtml}${modelHtml}</summary>
<div class="turn-body">
${inner}
</div>
</details>
</article>`
}

function renderAssistantMessage(msg: Message, flat = false): string {
  const parts: string[] = []
  for (const block of msg.blocks) {
    parts.push(renderBlock(block, flat))
  }
  // 模型名不在这里渲染：它属于「这一轮」的元信息，由调用方放到 article 头部，
  // 否则一轮多个 step 会在正文末尾重复出现好几次。
  return parts.filter(Boolean).join('\n')
}

/**
 * 渲染一个块。
 *
 * `flat` 用于「已经在外层折叠块里」的内容：此时不再套内层 <details>，
 * 否则会出现 轮次 → 过程 → 工具 三层折叠，读者要点三次才看到一行输出。
 */
function renderBlock(block: Block, flat = false): string {
  switch (block.kind) {
    case 'text':
      return `<div class="md">${renderMarkdown(block.md)}</div>`
    case 'reasoning':
      return renderDetails({
        kind: 'reasoning',
        summary: '思考过程',
        body: `<div class="md">${renderMarkdown(block.text)}</div>`,
        open: flat,
      })
    case 'tool':
      return renderTool(block, flat)
    case 'retrieval':
      return renderRetrieval(block)
    case 'research':
      return renderDetails({
        kind: 'research',
        summary: '深度研究过程',
        name: block.title,
        status: block.status,
        body: `<div class="md">${renderMarkdown(block.text)}</div>`,
      })
    case 'files':
      return renderFiles(block.files)
  }
}

function renderDetails(input: {
  kind: string
  summary: string
  name?: string
  status?: string
  body: string
  /** 默认收起；传 true 则展开（内联在 `<details>` 上，不需要脚本） */
  open?: boolean
}): string {
  const statusAttr = input.status ? ` data-status="${esc(input.status)}"` : ''
  const nameHtml = input.name ? `<span class="sum-name">${esc(input.name)}</span>` : ''
  const openAttr = input.open ? ' open' : ''
  return `<details class="process" data-kind="${esc(input.kind)}"${openAttr}>
<summary><span class="sum-text">${esc(input.summary)}</span>${nameHtml}${statusDot(input.status)}</summary>
<div class="process-body">
${input.body}
</div>
</details>`
}

function statusDot(status: string | undefined): string {
  if (!status || status === 'ok') return ''
  if (status === 'error') return '<span class="sum-state" data-status="error">失败</span>'
  if (status === 'pending') return '<span class="sum-state" data-status="pending">未完成</span>'
  return ''
}

function renderTool(block: ToolCallBlock, flat = false): string {
  const summaryText = toolSummary(block)
  const body: string[] = []

  if (block.argsFields?.length) {
    const rows = block.argsFields
      .map((f) => `<dt>${esc(f.key)}</dt><dd>${esc(f.value)}</dd>`)
      .join('')
    body.push(`<dl class="kv">${rows}</dl>`)
  } else if (block.args) {
    body.push(`<pre class="out">${esc(block.args)}</pre>`)
  }

  if (block.result !== undefined) {
    if (block.result.trim()) {
      body.push(`<pre class="out">${esc(block.result)}</pre>`)
    } else {
      body.push('<div class="trunc-note">（无输出）</div>')
    }
    if (block.truncated) {
      body.push('<div class="trunc-note">内容已按所选粒度截断</div>')
    }
  } else if (block.status === 'pending') {
    body.push('<div class="trunc-note">会话导出时该调用尚未返回</div>')
  }

  const stateText = block.status === 'error' ? '失败' : block.status === 'pending' ? '未完成' : ''
  const head = `<span class="sum-name">${esc(block.name)}</span><span class="sum-dot"></span><span class="sum-text">${esc(summaryText)}</span>${stateText ? `<span class="sum-state" data-status="${esc(block.status)}">${esc(stateText)}</span>` : ''}`

  // flat：外层已经是「过程」折叠块，这里不再套一层，直接摊开
  if (flat) {
    return `<div class="flat-block" data-kind="tool" data-tool="${esc(block.name)}">
<div class="flat-head">${head}</div>
<div class="flat-body">
${body.join('\n')}
</div>
</div>`
  }
  return `<details class="process" data-kind="tool" data-tool="${esc(block.name)}">
<summary>${head}</summary>
<div class="process-body">
${body.join('\n')}
</div>
</details>`
}

/** 工具调用的一行摘要：优先用参数里最有信息量的那个字段。 */
function toolSummary(block: ToolCallBlock): string {
  const fields = block.argsFields ?? []
  const preferred = ['description', 'command', 'file_path', 'path', 'pattern', 'query', 'url', 'name', 'prompt', 'code']
  for (const key of preferred) {
    const hit = fields.find((f) => f.key === key)
    if (hit && hit.value.trim()) return firstLine(hit.value, 110)
  }
  if (fields.length) {
    const first = fields[0]
    if (first && first.value.trim()) return firstLine(first.value, 110)
  }
  if (block.args) return firstLine(block.args, 110)
  return ''
}

function firstLine(text: string, max: number): string {
  const line = text.split('\n').find((l) => l.trim())?.trim() ?? ''
  return line.length > max ? `${line.slice(0, max)}…` : line
}

function renderRetrieval(block: Extract<Block, { kind: 'retrieval' }>): string {
  const items = block.items
    .map((item) => {
      const href = item.url ? safeHref(item.url) : null
      const titleHtml = href
        ? `<a href="${esc(href)}" class="ext" rel="noopener noreferrer" target="_blank">${esc(item.title)}</a>`
        : esc(item.title)
      const siteHtml = item.site ? `<div class="result-site">${esc(item.site)}</div>` : ''
      const snippetHtml = item.snippet ? `<div class="result-snippet">${esc(item.snippet)}</div>` : ''
      return `<li class="result"><div class="result-title">${titleHtml}</div>${siteHtml}${snippetHtml}</li>`
    })
    .join('\n')

  const body = items
    ? `<ul class="results">${items}</ul>`
    : `<div class="md">${renderMarkdown(block.raw ?? '（无结果）')}</div>`

  return renderDetails({
    kind: 'retrieval',
    summary: block.query ? `检索：${block.query}` : `检索结果（${block.items.length} 条）`,
    name: `${block.items.length} 条`,
    body,
  })
}

function renderFiles(files: Extract<Block, { kind: 'files' }>['files']): string {
  const cards = files
    .map((f) => {
      const size = f.bytes !== undefined ? formatBytes(f.bytes) : ''
      const meta = [f.type, size].filter(Boolean).join(' ')
      return `<div class="file-card"><span class="file-type">${esc(f.type.slice(0, 4))}</span><span class="file-body"><span class="file-name">${esc(basename(f.name))}</span><span class="file-meta">${esc(meta)}</span></span></div>`
    })
    .join('')
  return `<div class="files">${cards}</div>`
}

// ---------------------------------------------------------------------------
// 格式化
// ---------------------------------------------------------------------------

export function basename(name: string): string {
  const parts = name.split(/[\\/]/).filter(Boolean)
  return parts.length ? (parts[parts.length - 1] ?? name) : name
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`
}

/**
 * 把毫秒格式化成 DSH 那种「9分52秒」。
 *
 * 与 DSH 一致：满 1 小时才出现「小时」，不足 1 秒显示「不足1秒」。
 * 不显示毫秒——它是给人读的，不是给比对用的。
 */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return ''
  // 向下取整：999ms 说成「1秒」会让人以为跑满了 1 秒，
  // 「不足1秒」才是这段时间的真实描述。
  const totalSeconds = Math.floor(ms / 1000)
  if (totalSeconds < 1) return '不足1秒'
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) return `${hours}小时${minutes}分${seconds}秒`
  if (minutes > 0) return `${minutes}分${seconds}秒`
  return `${seconds}秒`
}

/** 轮次状态 → 中文文案。未知状态原样返回，宁可显示英文也不要显示空白。 */
export function statusLabel(status: string | undefined): string {
  switch (status) {
    case 'completed':
      return '已完成'
    case 'aborted':
      return '已中止'
    case 'failed':
      return '失败'
    case 'cancelled':
      return '已取消'
    case undefined:
      return ''
    default:
      return status
  }
}

function presetLabel(preset: string): string {
  switch (preset) {
    case 'conversation':
      return '对话'
    case 'process':
      return '过程'
    case 'full':
      return '完整'
    default:
      return preset
  }
}

/**
 * 时间格式化。不依赖 ICU 具体行为：手工拼 `YYYY-MM-DD HH:mm`，
 * 时区用 `formatToParts` 取，拿不到就退回 UTC 并标注。
 */
export function formatTime(epochMs: number, timeZone?: string): string {
  try {
    const parts = new Intl.DateTimeFormat('sv-SE', {
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hour12: false,
      ...(timeZone ? { timeZone } : {}),
    }).formatToParts(new Date(epochMs))
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
    const date = `${get('year')}-${get('month')}-${get('day')}`
    const time = `${get('hour')}:${get('minute')}`
    const zone = timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC'
    return `${date} ${time} (${zone})`
  } catch {
    return new Date(epochMs).toISOString().replace('T', ' ').slice(0, 16) + ' (UTC)'
  }
}

function performanceNow(): number {
  const perf = globalThis.performance
  return perf && typeof perf.now === 'function' ? perf.now() : Date.now()
}

/** 警告去重并保序：同一件事被上下游各报一次时，页面上不该出现两遍。 */
function dedupe(items: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of items) {
    if (!item || seen.has(item)) continue
    seen.add(item)
    out.push(item)
  }
  return out
}

// ---------------------------------------------------------------------------
// 文件名（DESIGN 12）
// ---------------------------------------------------------------------------

/** `share-{标题slug}-{id8}-{yyyymmdd-HHmm}.html` */
export function shareFilename(model: SessionModel, at: number, timeZone?: string): string {
  const slug = slugify(model.title).slice(0, 40) || 'session'
  const id8 = (model.id || 'unknown').replace(/^session-/, '').slice(0, 8) || 'unknown'
  const stamp = filenameStamp(at, timeZone)
  return `share-${slug}-${id8}-${stamp}.html`
}

/** 标题 → slug：保留中日韩字符与字母数字，其余折叠成 `-`。 */
export function slugify(title: string): string {
  return title
    .normalize('NFKC')
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .replace(/[^\p{L}\p{N}-]+/gu, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase()
}

export function filenameStamp(epochMs: number, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat('sv-SE', {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
    ...(timeZone ? { timeZone } : {}),
  }).formatToParts(new Date(epochMs))
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00'
  return `${get('year')}${get('month')}${get('day')}-${get('hour')}${get('minute')}`
}
