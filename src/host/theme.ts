/**
 * 主题：把令牌快照展开成两层 CSS —— 先是字面值变量，再是组件样式。
 *
 * 硬约束（DESIGN 5.2.2）：产物里**不出现任何 `var(--dsw-*)` 引用**，
 * 因为那些变量只在宿主 DOM 内有效。这里所有取值都来自 tokens.generated.ts
 * 的字面值，输出的自定义属性统一用 `--dsh-*` 前缀，避免与宿主撞名。
 */

import { SCALARS, SYNTAX, THEME_VERSION, TOKENS } from './tokens.generated.ts'

/** 生成一轮变量声明（浅色或深色）。 */
function varsFor(mode: 'light' | 'dark'): string {
  const lines: string[] = []
  for (const key of Object.keys(TOKENS)) {
    const literal = TOKENS[key]?.[mode]
    if (!literal) continue
    lines.push(`  --dsh-${key.replace(/_/g, '-')}: ${literal};`)
  }
  for (const key of Object.keys(SYNTAX)) {
    const literal = SYNTAX[key]?.[mode]
    if (!literal) continue
    lines.push(`  --dsh-code-${key}: ${literal};`)
  }
  if (mode === 'light') {
    for (const key of Object.keys(SCALARS)) {
      const value = SCALARS[key]
      if (value === undefined) continue
      lines.push(`  --dsh-${key}: ${value};`)
    }
  }
  return lines.join('\n')
}

/** 令牌变量块：浅色为默认，深色由媒体查询覆盖。 */
export function tokenCss(): string {
  return [
    ':root {',
    varsFor('light'),
    '  color-scheme: light dark;',
    '}',
    '@media (prefers-color-scheme: dark) {',
    '  :root {',
    varsFor('dark'),
    '  }',
    '}',
    '',
    '/* 显式主题覆盖：允许读者手动切到任意一套（无需脚本，靠 data-theme） */',
    ':root[data-theme="light"] {',
    varsFor('light'),
    '}',
    ':root[data-theme="dark"] {',
    varsFor('dark'),
    '}',
  ].join('\n')
}

/**
 * 组件样式。数值来自对 DSH 实际样式的核对（见 DESIGN 5.2.3）：
 * - 用户气泡：底色 deepseek-50、radius-xl(20px)、padding 10px 16px、14px/22px
 * - 正文：14px / 24px（--dsw-font-markdown-base）
 * - 代码块：11px/19px，radius-lg，带 banner 条
 * - 内容宽度 748px，用户气泡最宽 82% / 748*0.702
 */
export function componentCss(): string {
  return `
*, *::before, *::after { box-sizing: border-box; }

html { -webkit-text-size-adjust: 100%; }

body {
  margin: 0;
  background: var(--dsh-bg-base);
  color: var(--dsh-label-primary);
  font-family: var(--dsh-font-text);
  font-size: 14px;
  line-height: 24px;
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
}

a { color: var(--dsh-link); text-decoration: none; font-weight: 500; }
a:hover { text-decoration: underline dotted var(--dsh-link); text-underline-offset: 3px; }
a.ext::after {
  content: "↗";
  display: inline-block;
  margin-left: 2px;
  font-size: .85em;
  opacity: .7;
  text-decoration: none;
}

/* ---------- 文档外壳 ---------- */

.doc {
  max-width: 748px;
  margin: 0 auto;
  padding: 40px 24px 96px;
}

.doc-header {
  border-bottom: .5px solid var(--dsh-border-l2);
  padding-bottom: 20px;
  margin-bottom: 32px;
}

.doc-title {
  margin: 0;
  font-size: 24px;
  line-height: 32px;
  font-weight: 600;
  color: var(--dsh-brand-text);
  overflow-wrap: anywhere;
}

.doc-meta {
  margin-top: 10px;
  display: flex;
  flex-wrap: wrap;
  gap: 6px 14px;
  color: var(--dsh-label-tertiary);
  font-size: 12px;
  line-height: 18px;
  font-variant-numeric: tabular-nums;
}

.doc-meta .chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.doc-meta .chip + .chip::before {
  content: "";
  width: 2px;
  height: 2px;
  border-radius: 1px;
  background: var(--dsh-label-caption);
  margin-right: 9px;
}

.doc-meta .chip:first-child::before { content: none; }

.badge {
  display: inline-flex;
  align-items: center;
  border-radius: var(--dsh-radius-sm);
  padding: 1px 6px;
  font-size: 11px;
  line-height: 18px;
  background: var(--dsh-markdown-tag);
  color: var(--dsh-label-secondary);
}

.badge.warn {
  background: color-mix(in srgb, var(--dsh-state-warn-primary) 14%, transparent);
  color: var(--dsh-state-warn-primary);
}

/* ---------- 消息 ---------- */

main { display: flex; flex-direction: column; gap: 28px; }

.msg { display: flex; flex-direction: column; }

.msg[data-role="user"] {
  align-items: flex-end;
  gap: 8px;
}

.msg[data-role="assistant"] {
  align-items: stretch;
  gap: 4px;
}

.bubble {
  max-width: min(calc(748px * .702), 82%);
  background: var(--dsh-bubble);
  border-radius: var(--dsh-radius-xl);
  padding: 10px 16px;
  font-size: 14px;
  line-height: 22px;
  color: var(--dsh-label-primary);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: break-word;
}

/* 消息头部：模型名放左侧，与 DSH 原会话一致。
   没有模型信息时整个 header 不渲染，不留空行。 */
.msg-head {
  display: flex;
  align-items: center;
  min-height: 24px;
  margin-bottom: 2px;
}

.msg-model {
  color: var(--dsh-label-tertiary);
  font-size: 12px;
  line-height: 18px;
  font-variant-numeric: tabular-nums;
}

/* ---------- 文件元信息 ---------- */

.files {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  justify-content: flex-end;
  max-width: 100%;
}

.file-card {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  width: 240px;
  max-width: 100%;
  min-height: 64px;
  padding: 8px 12px;
  border: .5px solid var(--dsh-border-l2);
  border-radius: var(--dsh-radius-lg);
  background: var(--dsh-input-major);
}

.file-type {
  flex: none;
  width: 28px;
  height: 28px;
  display: grid;
  place-items: center;
  border-radius: var(--dsh-radius-sm);
  background: var(--dsh-markdown-tag);
  color: var(--dsh-label-secondary);
  font-family: var(--dsh-font-code);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: -.02em;
}

.file-body { min-width: 0; display: flex; flex-direction: column; }

.file-name {
  color: var(--dsh-label-primary);
  font-size: 14px;
  font-weight: 500;
  line-height: 22px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.file-meta { color: var(--dsh-label-tertiary); font-size: 12px; line-height: 15px; }

/* ---------- 折叠块（思考 / 工具 / 检索 / 深研） ---------- */

details.process {
  margin: 2px 0;
  border-radius: var(--dsh-radius-sm);
}

details.process > summary {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 28px;
  padding: 2px 0;
  cursor: pointer;
  color: var(--dsh-label-tertiary);
  font-size: 13px;
  line-height: 20px;
  list-style: none;
  user-select: none;
}

details.process > summary::-webkit-details-marker { display: none; }

details.process > summary::after {
  content: "";
  flex: none;
  width: 6px;
  height: 6px;
  margin-right: 2px;
  border-right: 1.5px solid currentColor;
  border-bottom: 1.5px solid currentColor;
  transform: rotate(-45deg);
  transition: transform var(--dsh-duration-fast) var(--dsh-ease-in-out);
}

details.process[open] > summary::after { transform: rotate(45deg); }

/* ---------- 轮次头（已完成，用时 9分52秒） ---------- */

/* 与 .process 同一套折叠手感：同一个箭头、同一处对齐、同样只在悬停/tab 时回应。 */
details.turn {
  margin: 2px 0;
}

details.turn > summary.turn-head {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 28px;
  padding: 2px 0;
  cursor: pointer;
  list-style: none;
  color: var(--dsh-label-tertiary);
  font-size: 12px;
  line-height: 18px;
}

details.turn > summary.turn-head::-webkit-details-marker { display: none; }

details.turn > summary.turn-head::after {
  content: "";
  flex: none;
  width: 6px;
  height: 6px;
  border-right: 1.5px solid currentColor;
  border-bottom: 1.5px solid currentColor;
  transform: rotate(-45deg);
  transition: transform var(--dsh-duration-fast) var(--dsh-ease-in-out);
}

details.turn[open] > summary.turn-head::after { transform: rotate(45deg); }

.turn-head .turn-meta { font-variant-numeric: tabular-nums; }
.turn-head .msg-model { color: var(--dsh-label-caption); }

details.turn > summary.turn-head:focus-visible {
  outline: 1.5px solid var(--dsh-link);
  outline-offset: 2px;
  border-radius: var(--dsh-radius-sm);
}

@media (hover: hover) {
  details.turn > summary.turn-head:hover { color: var(--dsh-label-secondary); }
}

/* 展开后正文与头部左边缘对齐，不额外缩进（这一层不是"过程"的子项） */
.turn-body { margin: 2px 0 0; }
.turn-body > *:first-child { margin-top: 0; }

/* ---------- 工具调用组（调用 N 次工具） ---------- */

/* 与 .process 同一套折叠手感，但标题是宿主那种"调用 2 次工具"的说法。 */
details.tool-group {
  margin: 6px 0;
  border-radius: var(--dsh-radius-sm);
}

details.tool-group > summary {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 26px;
  padding: 2px 0;
  cursor: pointer;
  list-style: none;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsh-label-tertiary);
}

details.tool-group > summary::-webkit-details-marker { display: none; }

details.tool-group > summary::after {
  content: "";
  flex: none;
  width: 6px;
  height: 6px;
  border-right: 1.5px solid currentColor;
  border-bottom: 1.5px solid currentColor;
  transform: rotate(-45deg);
  transition: transform var(--dsh-duration-fast) var(--dsh-ease-in-out);
}

details.tool-group[open] > summary::after { transform: rotate(45deg); }

details.tool-group > summary:focus-visible {
  outline: 1.5px solid var(--dsh-link);
  outline-offset: 2px;
  border-radius: var(--dsh-radius-sm);
}

@media (hover: hover) {
  details.tool-group > summary:hover { color: var(--dsh-label-secondary); }
}

.tool-group .sum-names {
  color: var(--dsh-label-caption);
  font-family: var(--dsh-font-code);
  font-size: 11px;
}

.tool-group-body {
  margin: 2px 0 4px 14px;
  padding-left: 10px;
  border-left: 1px solid var(--dsh-border-l2);
}

/* ---------- 工具调用的扁平内容 ---------- */
/* 已经在「调用 N 次工具」里了，就不再套第二层 <details>：
   否则读一行输出要点两次（轮次 → 工具组 → 工具）。 */
.flat-block {
  margin: 6px 0;
}

.flat-head {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsh-label-tertiary);
}

.flat-head .sum-name {
  color: var(--dsh-label-secondary);
  font-family: var(--dsh-font-code);
}

.flat-body {
  margin: 2px 0 0;
  overflow-wrap: anywhere;
}

.flat-body > *:first-child { margin-top: 0; }
.flat-body > *:last-child { margin-bottom: 0; }

@media (hover: hover) {
  details.process > summary:hover { color: var(--dsh-label-secondary); }
}

details.process > summary:focus-visible {
  outline: 1.5px solid var(--dsh-link);
  outline-offset: 2px;
  border-radius: var(--dsh-radius-xs);
}

.sum-name {
  flex: none;
  color: var(--dsh-label-secondary);
  font-family: var(--dsh-font-code);
  font-size: 12px;
}

.sum-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sum-dot {
  flex: none;
  width: 2px;
  height: 2px;
  border-radius: 1px;
  background: var(--dsh-label-caption);
}

.sum-state {
  flex: none;
  font-size: 12px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.sum-state::before {
  content: "";
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--dsh-state-success-primary);
}

.sum-state[data-status="error"] { color: var(--dsh-state-error-primary); }
.sum-state[data-status="error"]::before { background: var(--dsh-state-error-primary); }
.sum-state[data-status="pending"] { color: var(--dsh-label-tertiary); }
.sum-state[data-status="pending"]::before { background: var(--dsh-state-warn-primary); }

.process-body {
  margin: 4px 0 8px 22px;
  color: var(--dsh-label-tertiary);
  font-size: 13px;
  line-height: 22px;
  overflow-wrap: anywhere;
}

.process-body > *:first-child { margin-top: 0; }
.process-body > *:last-child { margin-bottom: 0; }

.kv {
  display: grid;
  grid-template-columns: minmax(72px, auto) minmax(0, 1fr);
  gap: 2px 14px;
  margin: 0 0 8px;
}

.kv dt {
  color: var(--dsh-label-caption);
  font-family: var(--dsh-font-code);
  font-size: 11px;
  line-height: 20px;
}

.kv dd {
  margin: 0;
  color: var(--dsh-label-secondary);
  font-family: var(--dsh-font-code);
  font-size: 11px;
  line-height: 20px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

pre.out {
  margin: 8px 0 0;
  padding: 8px 12px;
  max-height: 260px;
  overflow: auto;
  border-radius: var(--dsh-radius-sm);
  background: var(--dsh-markdown-code-block);
  border: .5px solid var(--dsh-border-l1);
  font-family: var(--dsh-font-code);
  font-size: 11px;
  line-height: 19px;
  color: var(--dsh-label-secondary);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.trunc-note {
  margin-top: 6px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--dsh-label-tertiary);
}

/* ---------- 检索结果 ---------- */

.results { margin: 6px 0 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 8px; }

.result {
  padding: 8px 12px;
  border: .5px solid var(--dsh-border-l1);
  border-radius: var(--dsh-radius-sm);
  background: var(--dsh-markdown-citation);
}

.result-title { font-size: 13px; line-height: 20px; color: var(--dsh-label-primary); font-weight: 500; }
.result-title a { font-weight: 500; }
.result-site { font-size: 11px; line-height: 16px; color: var(--dsh-label-tertiary); margin-top: 2px; }
.result-snippet { font-size: 12px; line-height: 20px; color: var(--dsh-label-secondary); margin-top: 4px; }

/* ---------- Markdown 正文 ---------- */

.md {
  min-width: 0;
  overflow-wrap: anywhere;
  font-size: 14px;
  line-height: 24px;
  color: var(--dsh-label-primary);
}

.md > *:first-child { margin-top: 0 !important; }
.md > *:last-child { margin-bottom: 0 !important; }

.md h1 { font-size: 21px; line-height: 30px; font-weight: 700; margin: 32px 0 16px; }
.md h2 { font-size: 19px; line-height: 28px; font-weight: 700; margin: 32px 0 16px; }
.md h3 { font-size: 18px; line-height: 26px; font-weight: 700; margin: 32px 0 16px; }
.md h4 { font-size: 14px; line-height: 24px; font-weight: 600; margin: 16px 0; }
.md h5, .md h6 { font-size: 14px; line-height: 24px; font-weight: 600; margin: 16px 0; color: var(--dsh-label-secondary); }
.md h1 strong, .md h2 strong, .md h3 strong, .md h4 strong { font-weight: inherit; }
.md h1 code, .md h2 code, .md h3 code, .md h4 code { font: inherit; font-family: var(--dsh-font-code); }

.md p { margin: 16px 0; }
.md strong { font-weight: 600; }

.md ul, .md ol { margin: 16px 0; padding-left: 18px; }
.md li:not(:first-child) { margin-top: 6px; }
.md li > ul, .md li > ol { margin-top: 4px; }
.md li::marker { color: var(--dsh-label-secondary); line-height: 24px; }
.md li > p { margin: 8px 0; }
.md li > *:first-child { margin-top: 0; }
.md li > *:last-child { margin-bottom: 0; }

.md blockquote {
  margin: 16px 0;
  padding-left: 14px;
  border-left: 2px solid var(--dsh-label-caption);
  color: var(--dsh-label-secondary);
}

.md hr {
  display: block;
  border: none;
  height: .5px;
  margin: 32px 0;
  background: var(--dsh-border-l2);
}

.md :not(pre) > code {
  font-family: var(--dsh-font-code);
  font-size: .875em;
  padding: 1px 5px;
  border-radius: var(--dsh-radius-xs);
  background: var(--dsh-markdown-inline-code);
  border: .5px solid var(--dsh-border-l1);
  overflow-wrap: break-word;
}

.task-box {
  display: inline-block;
  width: 12px;
  height: 12px;
  margin-right: 7px;
  vertical-align: -1px;
  border: 1.5px solid var(--dsh-label-caption);
  border-radius: 3px;
}

.task-box.task-done {
  background: var(--dsh-label-secondary);
  border-color: var(--dsh-label-secondary);
}

/* 代码块：与 DSH 一致——radius-lg，顶部 banner 条，11px/19px */
.code-block {
  margin: 16px 0;
  border-radius: var(--dsh-radius-lg);
  background: var(--dsh-markdown-code-block);
  color: var(--dsh-label-primary);
  overflow: hidden;
}

.code-banner {
  padding: 9px 14px;
  background: var(--dsh-markdown-code-block-banner);
  border-bottom: .5px solid var(--dsh-border-l1);
  font-size: 11px;
  line-height: 18px;
  color: var(--dsh-label-tertiary);
}

.code-lang { font-family: var(--dsh-font-text); letter-spacing: .02em; }

.code-block pre {
  margin: 0;
  padding: 16px;
  overflow-x: auto;
  font-family: var(--dsh-font-code);
  font-size: 11px;
  line-height: 19px;
  tab-size: 2;
}

.code-block pre code {
  font: inherit;
  background: none;
  padding: 0;
  border: 0;
  white-space: pre;
}

/* 表格：与 DSH 一致——无外框，仅行底细线 */
.table-wrap { max-width: 100%; overflow-x: auto; margin: 16px 0; }
.table-wrap table { border-collapse: collapse; width: 100%; min-width: max-content; }
.table-wrap th {
  text-align: start;
  padding: 10px 16px;
  font-size: 13px;
  line-height: 22px;
  font-weight: 500;
  color: var(--dsh-label-primary);
  border-bottom: .5px solid var(--dsh-border-l3);
  min-width: 100px;
  max-width: min(30vw, 320px);
}
.table-wrap td {
  padding: 10px 16px;
  font-size: 13px;
  line-height: 22px;
  color: var(--dsh-label-secondary);
  border-bottom: .5px solid var(--dsh-border-l2);
  min-width: 100px;
  max-width: min(30vw, 320px);
}
.table-wrap th:first-child, .table-wrap td:first-child { padding-left: 0; }
.table-wrap td:last-child { padding-right: 0; }
.table-wrap table code { font-size: 11px; }

/* ---------- 语法高亮 ----------
 * 取值来自 tokens.generated.ts 的 SYNTAX 表：DSH 同族色阶里小字对比度达标的值。
 * 不复用 state-* 语义色——那组在浅色下做代码着色对比度不足（见该表注释）。 */
.tok-comment { color: var(--dsh-code-comment); font-style: italic; }
.tok-string { color: var(--dsh-code-string); }
.tok-number { color: var(--dsh-code-number); }
.tok-keyword { color: var(--dsh-code-keyword); font-weight: 500; }
.tok-key { color: var(--dsh-code-string); }
.tok-fn { color: var(--dsh-code-fn); }
.tok-tag { color: var(--dsh-code-tag); }
.tok-attr { color: var(--dsh-code-attr); }
.tok-punct { color: var(--dsh-code-punct); }
.tok-meta { color: var(--dsh-code-meta); }
.tok-diff-add { color: var(--dsh-code-add); }
.tok-diff-del { color: var(--dsh-code-del); }
.tok-diff-hunk { color: var(--dsh-code-hunk); }
.tok-diff-meta { color: var(--dsh-code-punct); }

/* ---------- 页脚 ---------- */

.doc-footer {
  margin-top: 56px;
  padding-top: 20px;
  border-top: .5px solid var(--dsh-border-l2);
  color: var(--dsh-label-tertiary);
  font-size: 12px;
  line-height: 20px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.doc-footer p { margin: 0; }
.doc-footer ul { margin: 0; padding-left: 18px; }
.doc-footer code { font-family: var(--dsh-font-code); font-size: 11px; }

/* ---------- 打印 ---------- */
@media print {
  .doc { max-width: none; padding: 0; }
  details.process { break-inside: avoid; }
  details.process > summary { cursor: default; }
  .code-block pre { overflow: visible; white-space: pre-wrap; }
}

/* ---------- 窄屏 ---------- */
@media (max-width: 640px) {
  .doc { padding: 24px 16px 64px; }
  .bubble { max-width: 92%; }
  .md h1 { font-size: 19px; line-height: 28px; margin: 24px 0 12px; }
  .md h2 { font-size: 18px; line-height: 26px; margin: 24px 0 12px; }
  .md h3 { font-size: 16px; line-height: 24px; margin: 24px 0 12px; }
  .table-wrap th, .table-wrap td { max-width: 60vw; }
}
`.trim()
}

/** 完整样式表。 */
export function themeCss(): string {
  return `/* DSH 设计令牌快照 ${THEME_VERSION} —— 字面值内联，导出后独立可用 */\n${tokenCss()}\n\n${componentCss()}\n`
}
