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

import type { Block, EmbeddedImage, Message, SessionModel, ToolCallBlock } from './model.ts'
import { renderMarkdown, esc, safeHref } from './md.ts'
import { mathCss } from './math-assets.ts'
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
  /** 只保留最终答案那一行，丢掉中间回复（对话档）。见 ShareInclude.finalAnswerOnly */
  finalAnswerOnly?: boolean
  /**
   * 用户是否打开了「思考过程」/「工具调用」。
   *
   * 用来判断对话档里「只留最终答案」还该不该生效：一旦用户手动要了过程，
   * 就按时间线整段导出，否则刚打开的开关会被档位过滤掉，看起来毫无反应。
   * 见下方 `visibleRows` 的判定。
   */
  reasoning?: boolean
  toolCalls?: boolean
  /** 显示「已完成，用时」折叠头（完整档）。见 ShareInclude.foldProcess */
  foldProcess?: boolean
  /**
   * 轮次头是否显示耗时（「已完成，用时」/ 运行中的「已用」）。
   *
   * 与 `modelMeta` 联动：调用方传 `modelMeta && modelDuration` 得出的值
   * （见 policy.normalizeInclude）。缺省按 true —— 直接调用 renderHtml 的
   * 老代码（单测、回放脚本）行为不变。
   */
  modelDuration?: boolean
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
  resetDomIds()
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

    const turnModels: string[] = []
    // 模型名放头部；一轮多 step 时去重
    for (const msg of turn.assistants) {
      stats.messages += 1
      stats.toolCalls += msg.blocks.filter((b) => b.kind === 'tool').length
      if (msg.model && !turnModels.includes(msg.model)) turnModels.push(msg.model)
    }
    if (!turn.assistants.length) continue

    // ---- 按 DSH 的 rebuild() 规则把助手输出切成「过程组」和「回复行」 ----
    //
    //   遇到有正文的 assistant-step → 收口当前过程组，回复单独成行
    //   思考(reasoning)与工具(tool) → 进当前过程组
    //   最终答案(step >= answerStep) → 收口后单独成行（永远可见）
    //
    // 产物结构：折叠头 + 平级的内容区，回复行不在折叠容器里。
    const answerStep = turn.answerStep ?? null
    const rows: TurnRow[] = []
    // 轮末产出（改动摘要、交付卡片）：先收集，循环结束后统一追加。
    // 不能按消息顺序就地插入 —— deliverables 事件常单独成一条无 step 的消息，
    // 就地插会跑到折叠头和正文前面去。
    const tailRows: TurnRow[] = []
    let run: { parts: string[]; tools: ToolCallBlock[] } | null = null
    const ensureRun = () => (run ??= { parts: [], tools: [] })
    const flushRun = (): void => {
      if (run === null) return
      const { parts, tools } = run
      run = null
      if (!parts.length && !tools.length) return
      rows.push({ kind: 'process', html: parts.join('\n'), tools })
    }

    for (const msg of turn.assistants) {
      const isAnswer = answerStep !== null && msg.step !== undefined && msg.step >= answerStep
      const replies = msg.blocks.filter((b): b is Extract<Block, { kind: 'text' }> => b.kind === 'text' && b.md.trim() !== '')
      const thinks = msg.blocks.filter((b): b is Extract<Block, { kind: 'reasoning' }> => b.kind === 'reasoning' && b.text.trim() !== '')
      const tools = msg.blocks.filter((b): b is ToolCallBlock => b.kind === 'tool')
      // 文件改动摘要单独成行，排在轮末（对齐 DSH 的位置），
      // 不归进过程组 —— 否则会被折叠头收起，对话档也会丢掉。
      const changeBlocks = msg.blocks.filter((b): b is Extract<Block, { kind: 'changes' }> => b.kind === 'changes')
      // 交付卡片同理：它是一次对话的产出，不该被折叠收起
      const deliverableBlocks = msg.blocks.filter(
        (b): b is Extract<Block, { kind: 'deliverables' }> => b.kind === 'deliverables',
      )
      // 助手侧的图片：AI 的产出，不是「过程」。单独成行，不受折叠控制，
      // 否则读者收起过程就看不到 AI 画的图了。
      const assistantImages = msg.blocks.filter(
        (b): b is Extract<Block, { kind: 'images' }> => b.kind === 'images' && b.images.length > 0,
      )
      const others = msg.blocks.filter(
        (b) => b.kind !== 'text' && b.kind !== 'reasoning' && b.kind !== 'tool'
          && b.kind !== 'changes' && b.kind !== 'deliverables' && b.kind !== 'images',
      )

      // 提问是对话内容而非过程：单独成行，连对话档也要保留
      const asks = tools.filter((t) => t.questions !== undefined)
      const plainTools = tools.filter((t) => t.questions === undefined)
      for (const ask of asks) {
        flushRun()
        rows.push({ kind: 'ask', html: renderTool(ask) })
      }

      // 思考、其它块、普通工具进过程组
      if (thinks.length || others.length) {
        const r = ensureRun()
        for (const b of thinks) r.parts.push(renderBlock(b))
        for (const b of others) r.parts.push(renderBlock(b))
      }
      if (plainTools.length) ensureRun().tools.push(...plainTools)

      // 有正文 → 收口，正文单独成行
      if (replies.length) {
        flushRun()
        const html = replies.map((b) => renderBlock(b)).join('\n')
        rows.push({ kind: isAnswer ? 'answer' : 'reply', html })
      } else if (isAnswer) {
        // 最终答案里只有思考、没有正文：也算一次收口
        flushRun()
      }

      // 助手图片：作为永远可见的行输出（与最终答案同级）
      for (const ib of assistantImages) {
        flushRun()
        rows.push({ kind: 'answer', html: renderBlock(ib) })
      }

      // 改动摘要与交付卡片：收集起来，稍后统一追加到轮末
      for (const cb of changeBlocks) tailRows.push({ kind: 'changes', html: renderBlock(cb) })
      for (const db of deliverableBlocks) tailRows.push({ kind: 'changes', html: renderBlock(db) })
    }
    flushRun()
    // 轮末产出统一排在最后（与 DSH 的位置一致：整轮内容的末尾）
    rows.push(...tailRows)

    // 对话档：只留最终答案，中间回复一并丢掉。
    //
    // **手动的逐项开关优先于档位的「只留最终答案」**：用户在对话档里打开了
    // 思考过程 / 工具调用，说明他明确要看过程 —— 这时再把过程行按档位过滤掉，
    // 开关就成了摆设（这正是「对话模式下拨开关预览没反应」的成因）。
    // 所以这里不是「档位说了算」，而是「档位 + 用户的显式选择」一起说了算。
    const userWantsProcess = meta.reasoning === true || meta.toolCalls === true
    const dropMiddleReplies = meta.finalAnswerOnly === true && !userWantsProcess
    // 改动摘要与提问在**所有档位**都保留：它们是那次对话产出的东西，
    // 不算「过程」。对话档读者同样需要知道 AI 改了哪些文件。
    const visibleRows = dropMiddleReplies
      ? rows.filter((r) => r.kind === 'answer' || r.kind === 'ask' || r.kind === 'changes')
      : rows
    const processRows = visibleRows.filter((r): r is Extract<TurnRow, { kind: 'process' }> => r.kind === 'process')
    const toolCount = processRows.reduce((n, r) => n + r.tools.length, 0)
    const hasProcess = processRows.length > 0

    const head = turnModels.length
      ? `<header class="msg-head"><span class="msg-model">${turnModels.map(esc).join(' · ')}</span></header>\n`
      : ''
    const attrs = turn.status === 'open' ? ' data-status="open"' : ''
    // 耗时归「模型信息」管：modelMeta 关掉时折叠头 / 运行横幅都不出时间。
    const showDuration = meta.modelDuration !== false
    const banner = turn.status === 'open' ? renderOpenBanner(turn, meta.exportedAt, showDuration) : ''

    // 过程组渲染：本轮先不做工具分组，工具直接展开成各自的卡片
    const renderRun = (row: Extract<TurnRow, { kind: 'process' }>): string => {
      const toolHtml = row.tools.map((t) => renderTool(t)).join('\n')
      const inner = [row.html, toolHtml].filter(Boolean).join('\n')
      return inner ? `<div class="turn-run">${inner}</div>` : ''
    }
    const renderRow = (row: TurnRow): string => {
      if (row.kind === 'process') return renderRun(row)
      const cls = row.kind === 'answer' ? 'turn-answer'
        : row.kind === 'ask' ? 'turn-ask'
          : row.kind === 'changes' ? 'turn-changes'
            : 'turn-reply'
      return `<div class="${cls}">${row.html}</div>`
    }

    // 没有折叠头（过程档）：内容按时间线平铺，正是该档位的语义
    if (meta.foldProcess !== true) {
      const flat = visibleRows.map(renderRow).filter(Boolean).join('\n')
      if (flat) body.push(`<article class="msg" data-role="assistant"${attrs}>\n${head}${banner}${flat}\n</article>`)
      continue
    }

    // 折叠头只在「有过程可折叠」时出现；没有过程就只有答案
    if (!hasProcess) {
      const only = visibleRows.map(renderRow).filter(Boolean).join('\n')
      if (only) body.push(`<article class="msg" data-role="assistant"${attrs}>\n${head}${banner}${only}\n</article>`)
      continue
    }

    const flow = visibleRows
      .map((row) => (row.kind === 'process' ? renderRun(row) : renderRow(row)))
      .filter(Boolean)
      .join('\n')

    // 顺序很关键：折叠头必须**紧挨着** `.turn-flow`。
    // 收起时靠 `details:not([open]) + .turn-flow > .turn-run` 隐藏过程组，
    // 中间夹一条运行中横幅就会让相邻兄弟选择器失配 —— 折叠头点了没反应。
    // 所以横幅放在折叠头**之前**（与 msg-head 同层，都在折叠块外面）。
    body.push(`<article class="msg" data-role="assistant"${attrs}>
${head}${banner}${renderTurnProcessHeader(turn, toolCount, processRows.length, showDuration)}
<div class="turn-flow">
${flow}
</div>
</article>`)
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
  // body 里只有 KaTeX 能产生真实的 class="katex" 标签；模型文本都经过 esc()。
  // 没有公式的导出不注入任何数学资产，体积与之前完全一致。
  const usesMath = body.includes('<span class="katex"')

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
${themeCss()}${usesMath ? mathCss() : ''}</style>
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
function renderOpenBanner(turn: Turn, now: number | undefined, showDuration: boolean): string {
  const elapsed = showDuration && turn.startedAt !== undefined && now !== undefined && now > turn.startedAt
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

/**
 * 一轮里内容区的一行。
 *
 * - `process`：过程组（思考 + 工具），受折叠头控制
 * - `reply`：中间回复，永远可见
 * - `answer`：最终答案，永远可见
 *
 * 对齐 DSH 的 group-tree：回复行不在折叠容器内，靠平级关系 + CSS 控制可见性。
 */
type TurnRow =
  | { kind: 'process'; html: string; tools: ToolCallBlock[] }
  /** 提问卡片：对话内容，任何档位都保留 */
  | { kind: 'ask'; html: string }
  | { kind: 'reply'; html: string }
  | { kind: 'answer'; html: string }
  /** 文件改动摘要：独立块，永远可见（DSH 里它在整轮末尾） */
  | { kind: 'changes'; html: string }

/**
 * 折叠头：「已完成，用时 2分26秒」。
 *
 * 注意它**不包裹**内容区 —— 与 .turn-flow 是兄弟，且必须是**紧邻**的那个兄弟。
 * 收起时靠 CSS 的 `details:not([open]) + .turn-flow > .turn-run` 只隐藏过程组，
 * 回复行与最终答案不受影响（对齐 DSH 的 foldedReplies: 'all'）。
 * 所以调用方只能在折叠头**之前**插别的块（消息头、运行横幅），不能插在中间。
 *
 * `showDuration` 为 false 时只显示状态（已完成 / 已中断 / 出错），不带时间 ——
 * 这是「模型信息」关闭时的形态。
 */
function renderTurnProcessHeader(turn: Turn, toolCount: number, runCount: number, showDuration = true): string {
  const stopped = turn.endReason === 'aborted' || turn.endReason === 'interrupted'
  const failed = turn.endReason === 'error'
  const elapsed = showDuration && turn.startedAt !== undefined && turn.endedAt !== undefined
    ? Math.max(1000, turn.endedAt - turn.startedAt)
    : undefined
  const duration = elapsed === undefined || stopped || failed ? undefined : formatDuration(elapsed)

  const label: string[] = []
  if (stopped) label.push('已中断')
  else if (failed) label.push('出错')
  else if (duration === undefined) label.push('已完成')
  else {
    label.push('已完成，用时 ')
    for (const part of duration) {
      label.push(part.numeric ? `<span class="tp-num">${esc(part.text)}</span>` : esc(part.text))
    }
  }

  // 中断 / 出错 / 未结束的轮次强制展开（对齐 DSH turnProcessAlwaysOpen）
  const forced = turn.status === 'open' || stopped || failed
  const openAttr = forced ? ' open' : ''
  const status = stopped ? 'stopped' : failed ? 'failed' : turn.status === 'open' ? 'open' : 'completed'
  const dataAttrs = [
    ` data-status="${status}"`,
    toolCount > 0 ? ` data-tools="${toolCount}"` : '',
    runCount > 1 ? ` data-runs="${runCount}"` : '',
  ].join('')

  return `<details class="turn-process"${dataAttrs}${openAttr}>
<summary><span class="tp-label">${label.join('')}</span><span class="tp-chevron"></span></summary>
</details>`
}

/** 时长片段。对齐 DSH 的 formatRunDuration：秒数总有；≥60 秒才给分钟。 */
function formatDuration(ms: number): Array<{ text: string; numeric: boolean }> {
  const total = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor(total / 60) % 60
  const seconds = total % 60
  const parts: Array<{ text: string; numeric: boolean }> = []
  if (hours > 0) parts.push({ text: String(hours), numeric: true }, { text: '小时', numeric: false })
  if (total >= 60) parts.push({ text: String(minutes), numeric: true }, { text: '分', numeric: false })
  parts.push({ text: String(seconds), numeric: true }, { text: '秒', numeric: false })
  return parts
}

function renderUserMessage(msg: Message): string {
  const parts: string[] = []
  const textBlocks = msg.blocks.filter((b) => b.kind === 'text')
  const fileBlocks = msg.blocks.filter((b) => b.kind === 'files')
  const imageBlocks = msg.blocks.filter((b) => b.kind === 'images')

  for (const block of textBlocks) {
    if (block.kind === 'text') {
      // 用户消息里的文字按纯文本处理：保留换行，不解析 Markdown
      // （与 DSH 一致：用户输入原样显示，避免把用户的 `<` 当排版意图）
      parts.push(`<div class="bubble">${esc(block.md)}</div>`)
    }
  }
  // 图片与附件卡片贴在气泡下方（对齐 DSH：附图跟在文字后面）
  for (const block of imageBlocks) {
    if (block.kind === 'images') {
      const html = renderImages(block.images)
      if (html) parts.push(`<div class="user-media">${html}</div>`)
    }
  }
  for (const block of fileBlocks) {
    if (block.kind === 'files') parts.push(renderFiles(block.files))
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
    case 'deliverables':
      return renderDeliverables(block)
    case 'images':
      return renderImages(block.images)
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
  // 工具结果里的图片（如 read_image 的截图）：缩略图直接展开在结果下面，
  // 不必再点一次工具行 —— 读者要看的往往就是这张图。
  const imageHtml = block.resultImageData?.length ? renderImages(block.resultImageData) : ''
  return `<details class="process" data-kind="tool" data-tool="${esc(block.name)}">
<summary><span class="sum-name">${esc(block.name)}</span><span class="sum-dot"></span><span class="sum-text">${esc(summaryText)}</span>${stateText ? `<span class="sum-state" data-status="${esc(block.status)}">${esc(stateText)}</span>` : ''}</summary>
<div class="process-body">
${body.join('\n')}
${imageHtml}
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
/**
 * 图片缩略图 + 点击放大。
 *
 * 缩略图在消息里展示；点击后由 CSS :target 把对应的放大层推到屏幕中央 ——
 * 与 diff 抽屉同一套零 JS 思路。
 */
function renderImages(images: EmbeddedImage[]): string {
  if (!images.length) return ''
  const ids: string[] = []
  const thumbs = images
    .map((img) => {
      const id = nextImageId()
      ids.push(id)
      const ratio = img.width > 0 ? img.height / img.width : 1
      const w = img.width
      const h = Math.max(1, Math.round(w * ratio))
      const alt = img.name ? esc(img.name) : '图片'
      return `<a class="img-thumb" href="#${id}" title="${alt}"><img src="${img.thumb}" width="${w}" height="${h}" alt="${alt}" loading="lazy"></a>`
    })
    .join('\n')

  const lightboxes = images
    .map((img, index) => {
      const src = img.full ?? img.thumb
      const label = img.name ? esc(img.name) : `图片 ${String(index + 1)}`
      return `<div class="img-lightbox" id="${ids[index]}"><a class="lb-close" href="#img-closed" aria-label="关闭">×</a><img src="${src}" alt="${label}"><div class="lb-caption">${label}</div></div>`
    })
    .join('\n')

  return `<div class="images">\n${thumbs}\n</div>\n${lightboxes}`
}

/**
 * 图片序号：保证**同一份产物**里 id 唯一。
 *
 * 每次 `renderHtml()` 开始时由 `resetDomIds()` 归零 —— 宿主进程是常驻的，
 * 同一进程里先后渲染两份会话时，模块级计数器若只增不减，第二次的 id 会和
 * 第一次错开，看起来「能用」但测试不可复现。归零后同一输入永远产出同一 HTML。
 */
let imageCounter = 0
function nextImageId(): string {
  imageCounter += 1
  return `img-${String(imageCounter)}`
}

/** 改动摘要的序号，用来生成抽屉的 DOM id（同一份产物里必须唯一，理由同上）。 */
let changeCounter = 0

/** 一份产物的 DOM id 起点：每次渲染前归零，保证 id 在同一文档内唯一且可复现。 */
function resetDomIds(): void {
  imageCounter = 0
  changeCounter = 0
}

/**
 * 交付文件卡片 —— 对齐 DSH 的 PresentedFileCard。
 *
 * AI 主动交付的产物：文件名 + 一句说明。DSH 里卡片可点开右侧预览；
 * 静态产物没有文件内容，所以做成不可点的静态卡片。
 */
function renderDeliverables(block: Extract<Block, { kind: 'deliverables' }>): string {
  const lightboxes: string[] = []
  const cards = block.files
    .map((f) => {
      const name = basename(f.path)
      const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toUpperCase().slice(0, 8) : 'FILE'
      const desc = f.description ? `<span class="dl-desc">${esc(f.description)}</span>` : ''
      const missing = f.imageMissing ? `<span class="dl-missing">${esc(f.imageMissing)}</span>` : ''
      const body = `<span class="dl-body"><span class="dl-name">${esc(name)}</span>${desc}${missing}</span>`

      // 图片类交付：卡片左侧显示缩略图，整张卡可点开大图
      if (f.image) {
        const id = nextImageId()
        lightboxes.push(
          `<div class="img-lightbox" id="${esc(id)}"><a class="lb-close" href="#img-closed" aria-label="关闭">×</a><img src="${f.image.full ?? f.image.thumb}" alt="${esc(name)}"><div class="lb-caption">${esc(name)}</div></div>`,
        )
        return `<a class="dl-card dl-card-image" href="#${esc(id)}" title="${esc(f.path)}"><span class="dl-thumb"><img src="${f.image.thumb}" alt="${esc(name)}" loading="lazy"></span>${body}</a>`
      }

      return `<div class="dl-card" title="${esc(f.path)}"><span class="dl-icon">${esc(ext)}</span>${body}</div>`
    })
    .join('\n')

  return `<div class="deliverables">
${cards}
</div>
${lightboxes.join('\n')}`
}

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
