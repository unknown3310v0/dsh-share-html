/**
 * M5 — 消息内 Markdown → HTML 片段。
 *
 * 安全模型（最重要的事）：
 * - **唯一出口是 `esc()`**。渲染器内部只在「已经转义过的文本」上做拼接，
 *   任何来自输入的字符都先经过 `esc` 才会进入输出。
 * - **不识别 raw HTML**：`<img onerror=...>` 这类输入被当成普通文本转义，
 *   这是 DESIGN 5.4「HTML 转义优先」的直接实现，也是最省心的正确解。
 * - **链接白名单**：只有 http/https/mailto 与站内锚点可点，`javascript:` / `data:`
 *   一律降级为纯文本。
 * - 不产生任何行内事件属性、不产生 `<script>`。
 *
 * 支持范围（DESIGN 5.4）：标题、列表（含嵌套与任务列表）、表格、引用、
 * 围栏代码、行内代码、链接、粗体/斜体/删除线、分隔线、数学公式。
 * 数学公式在导出时用 KaTeX 预渲染成静态 HTML；解析失败的公式回退成源文本。
 * 不支持（也不打算支持）：raw HTML、脚注、HTML 注释。
 */

import { highlightCode, LANG_LABEL } from './highlight.ts'
import { renderMath } from './math.ts'

export interface RenderMarkdownOptions {
  /** 表格是否允许出现（某些紧凑场景关闭）；默认允许 */
  tables?: boolean
  /** 是否给外链加视觉标记（默认加） */
  markExternalLinks?: boolean
}

/** HTML 转义。所有输出文本的唯一通道。 */
export function esc(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** 允许的链接协议；返回 null 表示不可点。 */
export function safeHref(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  // 站内锚点
  if (/^#[A-Za-z0-9_-]+$/.test(trimmed)) return trimmed
  // 协议相对与相对链接在离线单文件里没有意义，统一降级为纯文本
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return null
  const scheme = trimmed.slice(0, trimmed.indexOf(':')).toLowerCase()
  if (scheme === 'http' || scheme === 'https' || scheme === 'mailto') return trimmed
  return null
}

/** 把 Markdown 渲染成 HTML 片段。 */
export function renderMarkdown(source: string, options: RenderMarkdownOptions = {}): string {
  const opts: Required<RenderMarkdownOptions> = {
    tables: options.tables ?? true,
    markExternalLinks: options.markExternalLinks ?? true,
  }
  const lines = source.replace(/\r\n?/g, '\n').split('\n')
  const out: string[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i] ?? ''

    // ---- 空行 ----
    if (!line.trim()) {
      i++
      continue
    }

    // ---- 围栏代码 ----
    const fence = /^(\s*)(`{3,}|~{3,})\s*([^\s`]*)\s*$/.exec(line)
    if (fence) {
      const indent = fence[1] ?? ''
      const marker = fence[2] ?? '```'
      const lang = (fence[3] ?? '').toLowerCase()
      const body: string[] = []
      i++
      const closeRe = new RegExp(`^\\s*${marker[0] === '`' ? '`' : '~'}{${marker.length},}\\s*$`)
      while (i < lines.length && !closeRe.test(lines[i] ?? '')) {
        const raw = lines[i] ?? ''
        body.push(indent ? raw.slice(Math.min(indent.length, raw.length - raw.trimStart().length)) : raw)
        i++
      }
      i++ // 跳过闭合围栏
      // ```math 围栏：DSH 把它当块级公式渲染；解析失败时退回普通代码块
      if (lang === 'math') {
        const math = renderMath(body.join('\n'), true)
        if (math) {
          out.push(math)
          continue
        }
      }
      out.push(renderCodeBlock(body.join('\n'), lang))
      continue
    }

    // ---- 块级数学 ----
    const displayMath = tryReadDisplayMath(lines, i)
    if (displayMath) {
      out.push(displayMath.html)
      i = displayMath.next
      continue
    }

    // ---- 标题 ----
    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    if (heading) {
      const level = (heading[1] ?? '#').length
      out.push(`<h${level}>${inline(heading[2] ?? '', opts)}</h${level}>`)
      i++
      continue
    }

    // ---- 分隔线 ----
    if (/^\s{0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/.test(line)) {
      out.push('<hr>')
      i++
      continue
    }

    // ---- 引用 ----
    if (/^\s{0,3}>/.test(line)) {
      const quote: string[] = []
      while (i < lines.length && /^\s{0,3}>/.test(lines[i] ?? '')) {
        quote.push((lines[i] ?? '').replace(/^\s{0,3}>\s?/, ''))
        i++
      }
      out.push(`<blockquote>${renderMarkdown(quote.join('\n'), opts)}</blockquote>`)
      continue
    }

    // ---- 表格 ----
    if (opts.tables) {
      const table = tryTable(lines, i, opts)
      if (table) {
        out.push(table.html)
        i = table.next
        continue
      }
    }

    // ---- 列表 ----
    const listMatch = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/.exec(line)
    if (listMatch) {
      const list = parseList(lines, i, opts)
      out.push(list.html)
      i = list.next
      continue
    }

    // ---- 段落 ----
    const para: string[] = []
    while (i < lines.length) {
      const cur = lines[i] ?? ''
      if (!cur.trim()) break
      if (/^(\s*)(`{3,}|~{3,})/.test(cur)) break
      if (/^(#{1,6})\s+/.test(cur)) break
      if (/^\s{0,3}>/.test(cur)) break
      if (/^(\s*)([-*+]|\d{1,9}[.)])\s+/.test(cur)) break
      if (/^\s{0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/.test(cur)) break
      if (opts.tables && i + 1 < lines.length && isTableHeaderRow(cur, lines[i + 1] ?? '')) break
      // 段中遇到块级公式（$$ / \[）先收口段落；无效的尝试交给下一轮段落处理
      if (para.length && /^\s*(?:\$\$|\\\[)/.test(cur)) break
      para.push(cur)
      i++
    }
    if (para.length) {
      // 段内换行保留为 <br>，与聊天正文的「软换行」直觉一致
      out.push(`<p>${para.map((l) => inline(l, opts)).join('<br>')}</p>`)
    }
  }

  return out.join('\n')
}

// ---------------------------------------------------------------------------
// 围栏代码
// ---------------------------------------------------------------------------

function renderCodeBlock(code: string, lang: string): string {
  const label = LANG_LABEL[lang] ?? (lang ? lang.toUpperCase() : 'TEXT')
  const body = lang ? highlightCode(code, lang) : esc(code)
  const cls = lang ? ` class="language-${esc(lang)}"` : ''
  return (
    `<div class="code-block">` +
    `<div class="code-banner"><span class="code-lang">${esc(label)}</span></div>` +
    `<pre${cls}><code${cls}>${body}</code></pre>` +
    `</div>`
  )
}

// ---------------------------------------------------------------------------
// 列表（支持缩进嵌套与任务列表）
// ---------------------------------------------------------------------------

interface ListMark {
  indent: number
  ordered: boolean
  start: number
  text: string
}

function readListMark(line: string): ListMark | null {
  const m = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/.exec(line)
  if (!m) return null
  const indent = (m[1] ?? '').replace(/\t/g, '    ').length
  const token = m[2] ?? '-'
  const ordered = /^\d/.test(token)
  return {
    indent,
    ordered,
    start: ordered ? Number.parseInt(token, 10) : 1,
    text: m[3] ?? '',
  }
}

function parseList(lines: string[], start: number, opts: Required<RenderMarkdownOptions>): { html: string; next: number } {
  const first = readListMark(lines[start] ?? '')
  if (!first) return { html: '', next: start + 1 }
  const baseIndent = first.indent
  const ordered = first.ordered

  const items: string[] = []
  let i = start
  let current: string[] = []

  const flush = () => {
    if (current.length) items.push(current.join('\n'))
    current = []
  }

  while (i < lines.length) {
    const line = lines[i] ?? ''
    const mark = readListMark(line)

    if (mark && mark.indent <= baseIndent && mark.ordered === ordered && mark.indent === baseIndent) {
      flush()
      current.push(mark.text)
      i++
      continue
    }

    if (!line.trim()) {
      // 空行：后面若还是同类列表项就继续，否则结束
      const ahead = peekNextMeaningful(lines, i + 1)
      if (ahead === null) {
        i++
        break
      }
      const nextMark = readListMark(lines[ahead] ?? '')
      if (nextMark && nextMark.indent >= baseIndent) {
        current.push('')
        i++
        continue
      }
      break
    }

    // 缩进续行或嵌套列表：归到当前项
    if (/^\s+/.test(line) || (mark && mark.indent > baseIndent)) {
      current.push(line)
      i++
      continue
    }

    // 非缩进的普通行：懒惰续行，归到当前项
    if (current.length) {
      current.push(line)
      i++
      continue
    }
    break
  }
  flush()

  const rendered = items.map((raw) => {
    const [head, ...rest] = raw.split('\n')
    let text = head ?? ''
    let task = ''
    const taskMatch = /^\[([ xX])\]\s+(.*)$/.exec(text)
    if (taskMatch) {
      task = `<span class="task-box${taskMatch[1] === ' ' ? '' : ' task-done'}" aria-hidden="true"></span>`
      text = taskMatch[2] ?? ''
    }
    // 列表项第一行以块级公式开头（如 `- \[` / `- $$`）：交给块级渲染处理
    if (/^\s*(?:\$\$|\\\[)/.test(text)) {
      const body = renderMarkdown([text, ...rest].join('\n'), opts)
      return `<li>${task}${body}</li>`
    }
    const tail = rest.length ? renderMarkdown(rest.join('\n'), opts) : ''
    return `<li>${task}${inline(text, opts)}${tail}</li>`
  })

  const tag = ordered ? 'ol' : 'ul'
  const startAttr = ordered && first.start !== 1 ? ` start="${first.start}"` : ''
  return { html: `<${tag}${startAttr}>${rendered.join('')}</${tag}>`, next: i }
}

function peekNextMeaningful(lines: string[], from: number): number | null {
  for (let k = from; k < lines.length; k++) {
    if ((lines[k] ?? '').trim()) return k
  }
  return null
}

// ---------------------------------------------------------------------------
// 表格
// ---------------------------------------------------------------------------

function splitRow(line: string): string[] {
  const cells: string[] = []
  let buf = ''
  let inCode = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i] ?? ''
    if (ch === '\\' && line[i + 1] === '|') {
      buf += '|'
      i++
      continue
    }
    if (ch === '`') inCode = !inCode
    if (ch === '|' && !inCode) {
      cells.push(buf)
      buf = ''
      continue
    }
    buf += ch
  }
  cells.push(buf)
  const trimmed = line.trim()
  if (trimmed.startsWith('|')) cells.shift()
  if (trimmed.endsWith('|') && cells.length) cells.pop()
  return cells.map((c) => c.trim())
}

function isTableHeaderRow(headerLine: string, sepLine: string): boolean {
  if (!headerLine.includes('|')) return false
  const sep = sepLine.trim()
  if (!/^\|?\s*:?-{1,}:?\s*(?:\|\s*:?-{1,}:?\s*)*\|?$/.test(sep)) return false
  const cols = splitRow(headerLine).length
  return cols > 0 && splitRow(sepLine.replace(/^\|/, '').replace(/\|$/, '')).length === cols
}

type Align = 'left' | 'center' | 'right' | null

function parseAlign(sepLine: string): Align[] {
  return splitRow(sepLine).map((cell) => {
    const left = cell.startsWith(':')
    const right = cell.endsWith(':')
    if (left && right) return 'center'
    if (right) return 'right'
    if (left) return 'left'
    return null
  })
}

function tryTable(
  lines: string[],
  start: number,
  opts: Required<RenderMarkdownOptions>,
): { html: string; next: number } | null {
  const headerLine = lines[start] ?? ''
  const sepLine = lines[start + 1] ?? ''
  if (!isTableHeaderRow(headerLine, sepLine)) return null

  const headers = splitRow(headerLine)
  const aligns = parseAlign(sepLine)
  const rows: string[][] = []
  let i = start + 2
  while (i < lines.length) {
    const line = lines[i] ?? ''
    if (!line.trim() || !line.includes('|')) break
    rows.push(splitRow(line))
    i++
  }

  const alignAttr = (idx: number): string => {
    const a = aligns[idx]
    return a ? ` style="text-align:${a}"` : ''
  }

  const head =
    `<tr>${headers.map((h, idx) => `<th${alignAttr(idx)}>${inline(h, opts)}</th>`).join('')}</tr>`
  const body = rows
    .map((row) => {
      const cells = headers.map((_, idx) => `<td${alignAttr(idx)}>${inline(row[idx] ?? '', opts)}</td>`)
      return `<tr>${cells.join('')}</tr>`
    })
    .join('')

  return {
    html: `<div class="table-wrap"><table><thead>${head}</thead><tbody>${body}</tbody></table></div>`,
    next: i,
  }
}

// ---------------------------------------------------------------------------
// 数学公式：识别与块级读取
// ---------------------------------------------------------------------------

interface MathSpan {
  html: string
  end: number
}

interface DisplayMathRead {
  html: string
  next: number
}

/**
 * 读一个块级公式：`$$…$$` 或 `\[…\]`。
 *
 * 口径尽量对齐 DSH 的 MarkdownText：
 * - 块级公式从「段落可以开始的位置」开始，可以跨行、跨空行；
 * - 闭合分隔符必须结束它所在的行，后面跟着正文时按普通段落处理；
 * - 只认恰好两个 `$`，`$$$` 不开启公式；
 * - KaTeX 解析失败时不消费这一行，交给普通 Markdown 逻辑回退成源文本。
 */
function tryReadDisplayMath(lines: string[], start: number): DisplayMathRead | null {
  const line = lines[start] ?? ''
  const open = /^(\s*)(\$\$|\\\[)(.*)$/.exec(line)
  if (!open) return null
  const opener = open[2] ?? ''
  const after = open[3] ?? ''
  if (opener === '$$' && after.startsWith('$')) return null

  const closeDelim = opener === '$$' ? '$$' : '\\]'
  const findClose = opener === '$$' ? findDoubleDollarClose : findBracketClose

  const sameLine = findClose(after, 0)
  if (sameLine === -2) return null
  if (sameLine >= 0) {
    if (after.slice(sameLine + closeDelim.length).trim()) return null
    const html = renderMath(after.slice(0, sameLine), true)
    return html ? { html, next: start + 1 } : null
  }

  const body: string[] = [after]
  let j = start + 1
  let trailing = ''
  let found = false
  while (j < lines.length) {
    const current = lines[j] ?? ''
    const idx = findClose(current, 0)
    if (idx === -2) return null
    if (idx >= 0) {
      body.push(current.slice(0, idx))
      trailing = current.slice(idx + closeDelim.length)
      found = true
      break
    }
    body.push(current)
    j++
  }
  if (!found || trailing.trim()) return null
  const html = renderMath(body.join('\n'), true)
  return html ? { html, next: j + 1 } : null
}

// ---------------------------------------------------------------------------
// 数学公式：行内识别
// ---------------------------------------------------------------------------

function runLength(src: string, index: number, ch: string): number {
  let n = 0
  while (src[index + n] === ch) n++
  return n
}

/** 当前位置的字符是否被奇数个反斜杠转义。 */
function isEscapedAt(src: string, index: number): boolean {
  let backslashes = 0
  for (let i = index - 1; i >= 0 && src[i] === '\\'; i--) backslashes++
  return backslashes % 2 === 1
}

function findNextUnescapedDollar(src: string, from: number): number {
  for (let i = from; i < src.length; i++) {
    if (src[i] === '$' && !isEscapedAt(src, i)) return i
  }
  return -1
}

/**
 * 找块级 `$$` 的闭合位置。
 * 返回 -1 表示没有闭合，-2 表示遇到了比开分隔符更长的 `$$$`（本次尝试作废）。
 */
function findDoubleDollarClose(src: string, from: number): number {
  let i = from
  while (i < src.length) {
    if (src[i] === '$' && !isEscapedAt(src, i)) {
      const run = runLength(src, i, '$')
      if (run === 2) return i
      if (run > 2) return -2
      i += run
      continue
    }
    i++
  }
  return -1
}

function findBracketClose(src: string, from: number): number {
  for (let i = from; i < src.length - 1; i++) {
    if (src[i] === '\\' && src[i + 1] === ']' && !isEscapedAt(src, i)) return i
  }
  return -1
}

/** DSH 的单 `$` 邻接规则：ASCII 字母、数字、反引号、反斜杠不能贴在分隔符外侧。 */
function isDollarOpenBlocked(src: string, index: number): boolean {
  const prev = src[index - 1]
  return prev !== undefined && /[A-Za-z0-9`\\]/.test(prev)
}

function isDollarCloseBlocked(src: string, index: number): boolean {
  const next = src[index + 1]
  if (next === undefined) return false
  // 行尾的反斜杠不拦截（DSH 的例外）
  if (next === '\\') return index + 2 < src.length
  return /[A-Za-z0-9`]/.test(next)
}

/** 参考 NebulaCoder 的启发式：`$5~$10` 这类金额区间的第一个 `$` 不算公式。 */
function isLikelyCurrencyRangeDollar(content: string, nextChar: string | undefined): boolean {
  const stripped = content.trim()
  if (!stripped) return false
  if (!/^\d[\d,.]*\s*[~～-]\s*$/.test(stripped)) return false
  return nextChar !== undefined && /\d/.test(nextChar)
}

/** 参考 NebulaCoder：`$...$` / `$…$` 是占位符，不是公式。 */
function isLikelyPlaceholderDollar(content: string): boolean {
  const stripped = content.trim()
  return /^(?:\.{3,}|…+)$/.test(stripped)
}

function tryInlineDollar(src: string, open: number, run: number): MathSpan | null {
  if (run === 1) {
    if (isDollarOpenBlocked(src, open)) return null
    const close = findNextUnescapedDollar(src, open + 1)
    if (close === -1) return null
    // DSH：开头的单 `$` 由它之后第一个未转义的 `$` 决定；遇到 `$$` 则本次尝试失败
    if (runLength(src, close, '$') !== 1) return null
    if (isDollarCloseBlocked(src, close)) return null
    const content = src.slice(open + 1, close)
    if (isLikelyCurrencyRangeDollar(content, src[close + 1])) return null
    if (isLikelyPlaceholderDollar(content)) return null
    const html = renderMath(content, false)
    return html ? { html, end: close + 1 } : null
  }

  const close = findDoubleDollarClose(src, open + 2)
  if (close < 0) return null
  const content = src.slice(open + 2, close)
  const html = renderMath(content, false)
  return html ? { html, end: close + 2 } : null
}

function tryInlineParen(src: string, open: number): MathSpan | null {
  for (let i = open + 2; i < src.length - 1; i++) {
    if (src[i] === '\\' && src[i + 1] === ')' && !isEscapedAt(src, i)) {
      const html = renderMath(src.slice(open + 2, i), false)
      return html ? { html, end: i + 2 } : null
    }
  }
  return null
}

/** 行内代码：找与开头等长的闭合反引号串。找不到返回 -1。 */
function findCodeSpanClose(src: string, open: number, run: number): number {
  let i = open + run
  while (i < src.length) {
    if (src[i] === '`') {
      const n = runLength(src, i, '`')
      if (n === run) return i
      i += n
    } else {
      i++
    }
  }
  return -1
}

// ---------------------------------------------------------------------------
// 行内
// ---------------------------------------------------------------------------

/**
 * 行内渲染顺序：
 * 1. 扫描出行内代码和数学公式，替换为占位符（代码/公式里的 `*` 不该变成斜体）
 * 2. 其余文本整体转义
 * 3. 在转义后的文本上应用行内标记（此时文本里不可能再有原始 `<` `>`）
 * 4. 把占位符换回
 *
 * 代码与公式必须在同一遍扫描里按出现顺序识别：公式里可以出现反引号
 * （Markdown 标记在公式内属于 TeX），代码里也可以出现 `$`，谁先出现谁优先。
 */
function inline(text: string, opts: Required<RenderMarkdownOptions>): string {
  const rendered: string[] = []
  const PLACEHOLDER = '\u0000H'
  let work = ''
  let i = 0

  const protect = (html: string): void => {
    const idx = rendered.length
    rendered.push(html)
    work += `${PLACEHOLDER}${idx}\u0000`
  }

  while (i < text.length) {
    const ch = text[i] ?? ''

    if (ch === '`') {
      const run = runLength(text, i, '`')
      const close = findCodeSpanClose(text, i, run)
      if (close !== -1) {
        const body = text.slice(i + run, close).replace(/^ | $/g, '')
        protect(`<code>${esc(body)}</code>`)
        i = close + run
      } else {
        work += text.slice(i, i + run)
        i += run
      }
      continue
    }

    if (ch === '$') {
      const run = runLength(text, i, '$')
      if (run === 1 || run === 2) {
        const span = tryInlineDollar(text, i, run)
        if (span) {
          protect(span.html)
          i = span.end
          continue
        }
      }
      work += text.slice(i, i + run)
      i += run
      continue
    }

    // `\$` 是字面美元符号：不进入公式，也不保留反斜杠
    if (ch === '\\' && text[i + 1] === '$' && !isEscapedAt(text, i)) {
      work += '$'
      i += 2
      continue
    }

    if (ch === '\\' && text[i + 1] === '(' && !isEscapedAt(text, i)) {
      const span = tryInlineParen(text, i)
      if (span) {
        protect(span.html)
        i = span.end
        continue
      }
    }

    work += ch
    i++
  }

  work = esc(work)

  // 链接 [text](href "title") —— 在转义后的文本上匹配，href 里可能含 &amp;
  // 同时吞掉 Markdown 允许的空尖括号包裹 `[x](<url>)`，否则 `<` `>` 会漏成裸字符
  work = work.replace(
    /\[([^\]]*)\]\((?:&lt;)?([^)\s]+?)(?:&gt;)?(?:\s+&quot;([^&]*)&quot;)?\)/g,
    (_m, label: string, href: string, title?: string) => {
      const decodedHref = href.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      const safe = safeHref(decodedHref)
      if (!safe) return label
      const isExternal = /^https?:/i.test(safe)
      const cls = isExternal && opts.markExternalLinks ? ' class="ext"' : ''
      const titleAttr = title ? ` title="${title}"` : ''
      const rel = isExternal ? ' rel="noopener noreferrer"' : ''
      const target = isExternal ? ' target="_blank"' : ''
      return `<a href="${esc(safe)}"${cls}${titleAttr}${rel}${target}>${label}</a>`
    },
  )

  // 自动链接 <https://…>（此时尖括号已被转义成 &lt; &gt;）
  work = work.replace(/&lt;(https?:\/\/[^\s&]+)&gt;/g, (_m, url: string) => {
    const safe = safeHref(url)
    if (!safe) return `&lt;${url}&gt;`
    return `<a href="${esc(safe)}" class="ext" rel="noopener noreferrer" target="_blank">${url}</a>`
  })

  // 粗斜体 / 粗体 / 斜体 / 删除线
  work = work.replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>')
  work = work.replace(/(^|[^\w*])\*\*([^*]+)\*\*/g, '$1<strong>$2</strong>')
  work = work.replace(/(^|[^\w*])__([^_]+)__/g, '$1<strong>$2</strong>')
  work = work.replace(/(^|[^\w*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
  work = work.replace(/(^|[^\w_])_([^_\n]+)_(?![\w])/g, '$1<em>$2</em>')
  work = work.replace(/~~([^~]+)~~/g, '<del>$1</del>')

  // 还原行内代码与公式
  work = work.replace(new RegExp(`${PLACEHOLDER}(\\d+)\\u0000`, 'g'), (_m, idx: string) => rendered[Number(idx)] ?? '')

  return work
}

/**
 * 语义化提及标记：把反引号里的路径/命令保持原样（已经由行内代码处理），
 * 这里额外把裸 URL 变成可点链接——聊天里贴链接是最常见的情况。
 * 该函数供 html.ts 复用，避免两处各写一套。
 */
export function autolink(text: string): string {
  return text.replace(/(^|[\s(（])(https?:\/\/[^\s<>()（）"']*[^\s<>()（）"'.,;:!?\]])/g, (_m, lead: string, url: string) => {
    const safe = safeHref(url)
    if (!safe) return `${lead}${url}`
    return `${lead}<a href="${esc(safe)}" class="ext" rel="noopener noreferrer" target="_blank">${esc(url)}</a>`
  })
}
