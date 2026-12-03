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

import type { Block, Message, SessionModel, ToolCallBlock } from './model.ts'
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
    // 这一轮用到的模型：一轮可能跨多个 step，模型通常相同，去重后列在消息头部。
    const turnModels: string[] = []
    for (const msg of turn.assistants) {
      stats.messages += 1
      stats.toolCalls += msg.blocks.filter((b) => b.kind === 'tool').length
      if (msg.model && !turnModels.includes(msg.model)) turnModels.push(msg.model)
      assistantBlocks.push(renderAssistantMessage(msg))
    }
    // 一轮的助手输出收成一个 article，避免每 step 一个容器把间距撑散
    if (assistantBlocks.length) {
      // 模型名放在消息头部左侧，与 DSH 原会话一致；不带它时头部整体省略
      const head = turnModels.length
        ? `<header class="msg-head"><span class="msg-model">${turnModels.map(esc).join(' · ')}</span></header>\n`
        : ''
      const attrs = turn.status === 'open' ? ' data-status="open"' : ''
      const banner = turn.status === 'open' ? renderOpenBanner(turn, meta.exportedAt) : ''
      body.push(`<article class="msg" data-role="assistant"${attrs}>\n${head}${banner}${assistantBlocks.join('\n')}\n</article>`)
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

/**
 * 运行中轮次的横幅。
 *
 * 导出产物以「已完成」态为基准，但会话可能正在跑。此时这一轮没有 `turn/end`，
 * 无法给出「已完成，用时 X」—— 与其伪造成完成，不如明确标注这是快照，
 * 并给出到导出时刻为止已用的时间。
 *
 * DSH 在运行中显示的是带流光动画的计时器（RunningStatus + TextShimmer），
 * 静态产物没有动画，用纯文字表达同样的信息。
 */
function renderOpenBanner(turn: Turn, now: number | undefined): string {
  const elapsed = turn.startedAt !== undefined && now !== undefined && now > turn.startedAt
    ? formatElapsed(now - turn.startedAt)
    : undefined
  const time = elapsed === undefined ? '' : `<span class="open-elapsed">已用 ${esc(elapsed)}</span>`
  return `<div class="turn-open" role="note"><span class="open-dot"></span><span class="open-text">进行中</span>${time}<span class="open-note">导出时的快照</span></div>\n`
}

/** 粗略的时长文案：只到分钟，运行中的计时不需要秒级精度。 */
function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return minutes > 0 ? `${minutes} 分 ${seconds} 秒` : `${seconds} 秒`
}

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

function renderAssistantMessage(msg: Message): string {
  const parts: string[] = []
  for (const block of msg.blocks) {
    parts.push(renderBlock(block))
  }
  // 模型名不在这里渲染：它属于「这一轮」的元信息，由调用方放到 article 头部，
  // 否则一轮多个 step 会在正文末尾重复出现好几次。
  return parts.filter(Boolean).join('\n')
}

function renderBlock(block: Block): string {
  switch (block.kind) {
    case 'text':
      return `<div class="md">${renderMarkdown(block.md)}</div>`
    case 'reasoning':
      return renderDetails({
        kind: 'reasoning',
        summary: '思考过程',
        body: `<div class="md">${renderMarkdown(block.text)}</div>`,
      })
    case 'tool':
      return renderTool(block)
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
    case 'changes':
      return renderChanges(block)
  }
}

function renderDetails(input: {
  kind: string
  summary: string
  name?: string
  status?: string
  body: string
}): string {
  const statusAttr = input.status ? ` data-status="${esc(input.status)}"` : ''
  const nameHtml = input.name ? `<span class="sum-name">${esc(input.name)}</span>` : ''
  return `<details class="process" data-kind="${esc(input.kind)}">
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

function renderTool(block: ToolCallBlock): string {
  // ask_user_question 有结构化的问答时走专用卡片 —— 否则读者看到的是
  // 一大段转义 JSON，既读不懂也看不出用户到底选了什么。
  if (block.questions?.length) return renderAskedQuestions(block)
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
  return `<details class="process" data-kind="tool" data-tool="${esc(block.name)}">
<summary><span class="sum-name">${esc(block.name)}</span><span class="sum-dot"></span><span class="sum-text">${esc(summaryText)}</span>${stateText ? `<span class="sum-state" data-status="${esc(block.status)}">${esc(stateText)}</span>` : ''}</summary>
<div class="process-body">
${body.join('\n')}
</div>
</details>`
}

/**
 * `ask_user_question` 的渲染 —— 对齐 DSH 的 QuestionToolRow + AskQuestionCard。
 *
 * DSH 里提问首先是**一条工具行**，跟其它工具一样是小型灰色可点击文字：
 *
 *   [?] 提问 · 选哪种？                         ← 收起态（默认）
 *   [?] 提问 · 选哪种？                          ← 展开态
 *       ┌────────────────────────────────┐
 *       │ 模式                           │      卡片：dt 问题 / dd 回答
 *       │ 选哪种？                        │
 *       │ ✓ 保守方案                     │
 *       └────────────────────────────────┘
 *
 * 注意 DSH 的卡片里**只渲染问题和回答，不渲染选项列表** ——
 * 选项是提问时输入框里的可点按钮，归档后不再出现。
 * 「回答进度」（3/3 已回答）也不在卡片里，它是行摘要的一部分。
 */
function renderAskedQuestions(block: ToolCallBlock): string {
  const questions = block.questions ?? []
  const answers = new Map((block.answers ?? []).map((a) => [a.id, a]))

  // 行摘要：DSH 取问题文本（单条时）或首条的 header/问题
  const head = questions[0]
  const summaryText = head === undefined
    ? ''
    : questions.length === 1
      ? (head.question ?? '')
      : (head.header ?? head.question ?? '')

  const interrupted = block.status === 'error'
  const pending = block.answers === undefined && !interrupted
  const state = interrupted ? 'interrupted' : pending ? 'pending' : 'answered'

  // 卡片条目：dt 是问题（tertiary 灰），dd 是回答（primary 白）
  const items = questions.map((q) => {
    const a = answers.get(q.id)
    const chosen = a === undefined ? [] : a.selected
    const lines: string[] = []
    if (a?.custom !== undefined) lines.push(a.custom)
    for (const label of chosen) lines.push(label)
    const dd = lines.length
      ? lines.map((line) => `<span class="ask-answer-line">${esc(line)}</span>`).join('')
      : `<span class="ask-skipped">未回答</span>`
    const dt = q.header
      ? `<span class="ask-header">${esc(q.header)}</span><span class="ask-question">${esc(q.question)}</span>`
      : `<span class="ask-question">${esc(q.question)}</span>`
    return `<div class="ask-item"><dt class="ask-dt">${dt}</dt><dd class="ask-dd">${dd}</dd></div>`
  }).join('\n')

  // 未回答时 DSH 用另一种形态：一句结论 + 问题列表
  const body = pending || interrupted
    ? `<p class="ask-verdict">${interrupted ? '本轮已中断，未提交回答' : '等待回答'}</p>
<ul class="ask-question-list">
${questions.map((q) => `<li class="ask-list-item">${esc(q.question)}</li>`).join('\n')}
</ul>`
    : `<dl class="ask-list">
${items}
</dl>`

  return `<div class="ask-row" data-tool="ask_user_question" data-state="${state}">
<details class="ask-disclosure">
<summary><span class="ask-icon" aria-hidden="true"></span><span class="ask-title">提问</span><span class="ask-sep" aria-hidden="true"></span><span class="ask-summary">${esc(summaryText)}</span><span class="ask-chevron"></span></summary>
<div class="ask-body">
<div class="ask-card">
${body}
</div>
</div>
</details>
</div>`
}

/** 工具调用的一行摘要：优先用参数里最有信息量的那个字段。 *//** 工具调用的一行摘要：优先用参数里最有信息量的那个字段。 */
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

/**
 * 一轮的文件改动摘要，对齐 DSH 的「已编辑 N 个文件 +x -y」卡片。
 *
 * 用 `<details>`：默认收起，summary 是那行汇总；展开看到每个文件的 +/−。
 * 交互仍然零脚本。文件多时不是靠 JS 折叠，而是一次全渲染（DSH 的 maxFiles 已封顶）。
 */
function renderChanges(block: Extract<Block, { kind: 'changes' }>): string {
  const counts = `<span class="chg-added">+${block.added}</span><span class="chg-deleted">-${block.deleted}</span>`

  // 单文件时标题用文件名（与 DSH 的 singleTitle 一致），多文件用总数
  const single = block.total === 1 ? block.files[0] : undefined
  const title = single ? `已编辑 ${basename(single.display)}` : `已编辑 ${block.total} 个文件`

  // 每份改动摘要需要一个唯一前缀给抽屉用（同一会话可能有多轮改动）
  const uid = `diff-${changeCounter++}`

  const drawers: string[] = []
  const rows = block.files
    .map((f, index) => {
      const stat = f.binary === true
        ? '<span class="chg-note">二进制</span>'
        : f.oversized === true
          ? '<span class="chg-note">过大</span>'
          : `<span class="chg-added">+${f.added}</span><span class="chg-deleted">-${f.deleted}</span>`
      const diff = block.diffs?.get(index)
      if (!diff) {
        // 没有 diff 可看：不可点，并说明原因（Host 重启后旧会话就是这样）
        return `<li class="chg-row" data-no-diff><span class="chg-path">${esc(f.display)}</span><span class="chg-stat">${stat}</span></li>`
      }
      const id = `${uid}-${index}`
      drawers.push(renderDiffDrawer(id, f, diff))
      return `<li class="chg-row"><a class="chg-link" href="#${esc(id)}"><span class="chg-path">${esc(f.display)}</span><span class="chg-stat">${stat}</span></a></li>`
    })
    .join('\n')

  // 被 maxFiles 截断时如实说明，不假装是全部
  const more = block.total > block.files.length
    ? `<li class="chg-row chg-more">另有 ${block.total - block.files.length} 个文件未列出</li>`
    : ''

  const missingNote = block.files.length > 0 && drawers.length === 0 && block.diffs === undefined
    ? '<p class="chg-note-line">diff 明细未随会话保留（DSH 重启后旧会话的改动记录会丢失），只能看到增删行数。</p>'
    : block.files.length > drawers.length
      ? '<p class="chg-note-line">部分文件没有 diff 明细，点击无预览。</p>'
      : ''

  return `<details class="changes">
<summary><span class="chg-title">${esc(title)}</span>${counts}</summary>
<div class="chg-body">
<ul class="chg-list">
${rows}
${more}
</ul>
${missingNote}
</div>
</details>
${drawers.join('\n')}`
}

/** 改动摘要的序号，用来生成抽屉的 DOM id（同一份产物里必须唯一）。 */
let changeCounter = 0

/**
 * 渲染一个文件的 diff 抽屉 —— 纯 CSS 的右侧预览。
 *
 * 点击行为靠 `:target`：文件行的链接指向 `#diff-N-M`，CSS 检测到
 * `:target` 就把对应的抽屉推到屏幕内。关闭按钮是一个指向 `#!` 的链接
 * （不存在的锚点），点击后 `:target` 失配，抽屉自动退回。
 *
 * 零 JS，且不依赖任何外部资源 —— 与产物的离线承诺一致。
 */
function renderDiffDrawer(
  id: string,
  file: Extract<Block, { kind: 'changes' }>['files'][number],
  diff: NonNullable<Extract<Block, { kind: 'changes' }>['diffs']> extends ReadonlyMap<number, infer D> ? D : never,
): string {
  const closeHref = '#diff-closed'

  let body: string
  if (diff.kind === 'binary') {
    body = '<p class="dif-empty">二进制文件，无法逐行对比。</p>'
  } else if (diff.kind === 'oversized') {
    body = '<p class="dif-empty">文件过大，未做逐行对比。</p>'
  } else if (!diff.hunks?.length) {
    body = diff.before === false
      ? '<p class="dif-empty">新增文件（内容为空或无法对比）。</p>'
      : diff.after === false
        ? '<p class="dif-empty">删除该文件（内容为空或无法对比）。</p>'
        : '<p class="dif-empty">两侧内容相同，没有差异。</p>'
  } else {
    body = renderHunks(diff.hunks, diff.coarse === true)
  }

  const stat = diff.kind === 'text'
    ? `<span class="chg-added">+${file.added}</span><span class="chg-deleted">-${file.deleted}</span>`
    : ''

  return `<aside class="dif-drawer" id="${esc(id)}" role="dialog" aria-label="${esc(file.display)} 的改动">
<div class="dif-head">
<span class="dif-path">${esc(file.display)}</span>
<span class="dif-stat">${stat}</span>
<a class="dif-close" href="${closeHref}" aria-label="关闭">×</a>
</div>
<div class="dif-body">
${body}
</div>
</aside>`
}

/** 把 hunks 展开成带行号的表格：旧行号、新行号、内容。 */
function renderHunks(
  hunks: Array<{ oldStart: number; oldLines: number; newStart: number; newLines: number; lines: string[] }>,
  coarse: boolean,
): string {
  const parts: string[] = []
  for (const hunk of hunks) {
    let oldNo = hunk.oldStart
    let newNo = hunk.newStart
    const rows = hunk.lines.map((line) => {
      const mark = line.charAt(0)
      const text = line.slice(1)
      const isAdd = mark === '+'
      const isDel = mark === '-'
      // `+` 行只有新行号，`-` 行只有旧行号，上下文行两个都有
      const oldCell = isAdd ? '' : String(oldNo)
      const newCell = isDel ? '' : String(newNo)
      if (!isAdd) oldNo += 1
      if (!isDel) newNo += 1
      const kind = isAdd ? 'add' : isDel ? 'del' : 'ctx'
      return `<tr class="dif-line" data-kind="${kind}"><td class="dif-no">${oldCell}</td><td class="dif-no">${newCell}</td><td class="dif-text"><span class="dif-mark">${esc(mark === ' ' ? '' : mark)}</span>${esc(text)}</td></tr>`
    }).join('\n')
    parts.push(`<table class="dif-hunk"><tbody>
${rows}
</tbody></table>`)
  }
  const note = coarse
    ? '<p class="dif-empty">逐行对比超时，以下按整文件替换展示。</p>'
    : ''
  return `${note}${parts.join('\n')}`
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
