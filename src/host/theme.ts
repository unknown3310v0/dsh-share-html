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
  background: var(--dsh-input-major);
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

/*
 * 用户消息里的图片容器（html.ts 里的 div.user-media）：
 * 与气泡同侧对齐，里面再放 .images。没有它时缩略图会横跨整行，
 * 把右侧对齐的用户消息撑成左对齐的块。
 */
.user-media {
  display: flex;
  justify-content: flex-end;
  max-width: 100%;
}

.user-media .images {
  justify-content: flex-end;
  margin: 0;
}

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

/* ---------- 本轮文件改动摘要（对应 DSH 的「已编辑 N 个文件」） ---------- */

details.changes {
  margin: 8px 0 2px;
  border: .5px solid var(--dsh-border-l2);
  border-radius: var(--dsh-radius-lg);
  background: var(--dsh-input-major);
  overflow: hidden;
}

details.changes > summary {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 40px;
  padding: 8px 14px;
  cursor: pointer;
  list-style: none;
  color: var(--dsh-label-primary);
  font-size: 13px;
  line-height: 20px;
}

details.changes > summary::-webkit-details-marker { display: none; }

/* 用旋转的三角替代默认箭头，保持零脚本、纯 CSS */
details.changes > summary::before {
  content: "";
  flex: none;
  width: 0;
  height: 0;
  border-left: 5px solid var(--dsh-label-tertiary);
  border-top: 4px solid transparent;
  border-bottom: 4px solid transparent;
  transition: transform .15s ease;
}

details.changes[open] > summary::before { transform: rotate(90deg); }

.chg-title { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.chg-added { color: var(--dsh-state-success-primary); font-variant-numeric: tabular-nums; }
.chg-deleted { color: var(--dsh-state-error-primary); font-variant-numeric: tabular-nums; }

details.changes > summary .chg-added,
details.changes > summary .chg-deleted { flex: none; font-size: 12px; }

.chg-body { border-top: .5px solid var(--dsh-border-l2); padding: 6px 0; }

.chg-list { margin: 0; padding: 0; list-style: none; }

.chg-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 3px 14px;
  font-size: 12px;
  line-height: 20px;
}

.chg-path {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsh-label-secondary);
  font-family: var(--dsh-font-code);
}

.chg-stat { flex: none; display: inline-flex; gap: 8px; font-variant-numeric: tabular-nums; }

.chg-note { color: var(--dsh-label-tertiary); }

.chg-more { color: var(--dsh-label-tertiary); font-style: italic; }

/* 可点的文件行：整行是一条指向抽屉的链接 */
.chg-row .chg-link,
.chg-link {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: 1 1 auto;
  min-width: 0;
  padding: 3px 0;
  color: inherit;
  text-decoration: none;
  border-radius: var(--dsh-radius-sm);
  transition: background 100ms ease;
}

.chg-link:hover { background: var(--dsh-markdown-tag); }

.chg-link .chg-path {
  text-decoration: underline;
  text-decoration-color: transparent;
  text-underline-offset: 2px;
  transition: text-decoration-color 100ms ease;
}

.chg-link:hover .chg-path { text-decoration-color: currentColor; }

/* 没有 diff 的行不可点 */
.chg-row[data-no-diff] .chg-path { text-decoration: none; }

.chg-note-line {
  margin: 8px 14px 0;
  color: var(--dsh-label-tertiary);
  font-size: 12px;
  line-height: 18px;
}

/* ---------- diff 右侧抽屉（纯 CSS :target，零 JS） ---------- */

/*
 * 点击文件行 → 浏览器跳到 #diff-N-M → 该抽屉匹配 :target → 滑入。
 * 关闭按钮指向不存在的锚点 #diff-closed，点击后 :target 失配 → 滑出。
 * 抽屉固定在右侧、始终占据文档但默认移出屏幕，所以不影响正文排版。
 */
.dif-drawer {
  position: fixed;
  top: 0;
  right: 0;
  z-index: 40;
  display: flex;
  flex-direction: column;
  width: min(560px, 92vw);
  height: 100vh;
  border-left: .5px solid var(--dsh-border-l2);
  background: var(--dsh-bg-base);
  box-shadow: -8px 0 24px rgba(0, 0, 0, .08);
  transform: translateX(102%);
  visibility: hidden;
  transition: transform .18s ease, visibility .18s ease;
}

.dif-drawer:target {
  transform: translateX(0);
  visibility: visible;
}

.dif-head {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
  padding: 12px 16px;
  border-bottom: .5px solid var(--dsh-border-l2);
}

.dif-path {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsh-label-primary);
  font-family: var(--dsh-font-code);
  font-size: 13px;
}

.dif-stat { flex: none; display: inline-flex; gap: 8px; font-size: 12px; font-variant-numeric: tabular-nums; }

.dif-close {
  flex: none;
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: var(--dsh-radius-sm);
  color: var(--dsh-label-tertiary);
  font-size: 18px;
  line-height: 1;
  text-decoration: none;
}

.dif-close:hover { background: var(--dsh-markdown-tag); color: var(--dsh-label-primary); }

.dif-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  padding: 8px 0 24px;
}

.dif-empty {
  margin: 12px 16px;
  color: var(--dsh-label-tertiary);
  font-size: 13px;
  line-height: 20px;
}

.dif-hunk {
  border-collapse: collapse;
  width: 100%;
  font-family: var(--dsh-font-code);
  font-size: 12px;
  line-height: 18px;
}

.dif-no {
  width: 1%;
  padding: 0 8px;
  color: var(--dsh-label-caption);
  text-align: right;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  vertical-align: top;
  user-select: none;
}

.dif-text {
  padding: 0 16px 0 8px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  color: var(--dsh-label-primary);
  vertical-align: top;
}

.dif-mark { display: inline-block; width: 1ch; color: inherit; opacity: .5; }

/* 增删行的底色，深浅主题都可用 color-mix */
.dif-line[data-kind="add"] { background: color-mix(in srgb, var(--dsh-state-success-primary) 12%, transparent); }
.dif-line[data-kind="del"] { background: color-mix(in srgb, var(--dsh-state-error-primary) 12%, transparent); }
.dif-line[data-kind="ctx"] { color: var(--dsh-label-secondary); }

@media (prefers-reduced-motion: reduce) {
  .dif-drawer { transition: none; }
}

/* 打印时抽屉不占位 */
@media print {
  .dif-drawer { display: none; }
}


/* ---------- 运行中轮次的横幅 ---------- */

/*
 * 导出产物以「已完成」态为基准；会话仍在跑时这一轮没有 turn/end，
 * 不能给「已完成，用时 X」，改为明确标注这是快照。
 */
.turn-open {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 2px 0 6px;
  padding: 6px 12px;
  border: .5px solid var(--dsh-border-l2);
  border-radius: var(--dsh-radius-sm);
  background: var(--dsh-markdown-tag);
  color: var(--dsh-label-tertiary);
  font-size: 13px;
  line-height: 20px;
}

.open-dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--dsh-state-warn-primary);
}

.open-text { color: var(--dsh-label-secondary); }

.open-elapsed { font-variant-numeric: tabular-nums; }

.open-note { margin-left: auto; font-size: 12px; }

/* ---------- 提问（ask_user_question） ---------- */

/*
 * 结构对齐 DSH 的 QuestionToolRow：
 *   行：图标 16px + 「提问」13/24 + 2×2 圆点 + 摘要 13/24 截断 + 箭头
 *   体：AskQuestionCard，dt 问题 tertiary 灰 / dd 回答 primary
 * 行与其它工具行同一套视觉（小型灰色可点击文字），默认收起。
 */

.ask-row { display: flex; flex-direction: column; }

.ask-disclosure { margin: 2px 0; }

.ask-disclosure > summary {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 28px;
  padding: 2px 0;
  list-style: none;
  cursor: pointer;
  color: var(--dsh-label-tertiary);
  font-size: 13px;
  line-height: 24px;
  transition: color 100ms ease;
}

.ask-disclosure > summary::-webkit-details-marker { display: none; }
.ask-disclosure > summary:hover { color: var(--dsh-label-secondary); }

/* 问号图标：DSH 用 IconQuestionOutlineRegular，静态产物用纯 CSS 画 */
.ask-icon {
  position: relative;
  flex: none;
  width: 16px;
  height: 16px;
  border: 1px solid currentColor;
  border-radius: 50%;
  opacity: .75;
}

.ask-icon::after {
  content: "?";
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  font-size: 10px;
  line-height: 1;
}

.ask-title { flex: none; font-weight: 400; }

/* 2×2 圆点分隔符：DSH 的 .sep */
.ask-sep {
  flex: none;
  width: 2px;
  height: 2px;
  margin: 0 8px 0 -2px;
  border-radius: 1px;
  background: var(--dsh-label-caption);
}

.ask-summary {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  line-height: 24px;
}

.ask-chevron {
  flex: none;
  width: 0;
  height: 0;
  margin-left: 4px;
  border-top: 4px solid transparent;
  border-bottom: 4px solid transparent;
  border-left: 5px solid currentColor;
  opacity: .7;
  transition: transform 100ms ease;
}

.ask-disclosure[open] > summary .ask-chevron { transform: rotate(90deg); }

/* ---- AskQuestionCard ---- */

.ask-body { padding: 4px 0 2px; }

.ask-card {
  display: flex;
  flex-direction: column;
  gap: 16px;
  max-height: 360px;
  margin: 4px 0 4px 4px;
  padding: 16px 20px;
  overflow-y: auto;
  border: .5px solid var(--dsh-border-l1);
  border-radius: var(--dsh-radius-lg);
  background: var(--dsh-input-major);
}

.ask-list { margin: 0; padding: 0; display: flex; flex-direction: column; gap: 16px; }

.ask-item { display: flex; flex-direction: column; gap: 2px; min-width: 0; }

.ask-dt,
.ask-dd { margin: 0; }

.ask-header {
  display: block;
  color: var(--dsh-label-tertiary);
  font-size: 14px;
  line-height: 24px;
}

/* 问题：tertiary 灰，与回答形成层级差 */
.ask-question {
  display: block;
  margin: 0;
  color: var(--dsh-label-tertiary);
  font-size: 14px;
  line-height: 24px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

/* 回答：primary 白，一整行 */
.ask-dd {
  color: var(--dsh-label-primary);
  font-size: 14px;
  line-height: 24px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.ask-answer-line { display: block; }

.ask-skipped { color: var(--dsh-label-tertiary); }

/* 未回答态：一句结论 + 问题列表 */
.ask-verdict {
  margin: 0;
  color: var(--dsh-label-primary);
  font-size: 14px;
  line-height: 24px;
}

.ask-question-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding-left: 20px;
  color: var(--dsh-label-tertiary);
  font-size: 14px;
  line-height: 24px;
}

.ask-list-item { white-space: pre-wrap; overflow-wrap: anywhere; }

/* ---------- 一轮的过程折叠（「已完成，用时 2分26秒」） ---------- */

/*
 * 结构（对齐 DSH 的平级模型）：
 *
 *   details.turn-process     折叠头，独立块
 *   div.turn-flow            内容区，是折叠头的相邻兄弟
 *     div.turn-run           过程组 —— 受折叠头控制
 *     div.turn-reply         中间回复 —— 永远可见
 *     div.turn-run           过程组
 *     div.turn-answer        最终答案 —— 永远可见
 *
 * 不要给 details 设 display（会破坏收起时的内容隐藏）；
 * 也不要让它包裹内容区（那会把回复一起藏掉）。
 */
details.turn-process {
  margin: 2px 0 0;
}

details.turn-process > summary {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 33px;
  padding: 0 0 8px;
  list-style: none;
  cursor: pointer;
  color: var(--dsh-label-tertiary);
  font-size: 14px;
  line-height: 24px;
  border-bottom: .5px solid var(--dsh-border-l2);
  transition: color 100ms ease;
}

details.turn-process > summary::-webkit-details-marker { display: none; }
details.turn-process > summary:hover { color: var(--dsh-label-secondary); }

.tp-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.tp-num {
  font-family: var(--dsh-font-code);
  font-variant-numeric: tabular-nums;
}

.tp-chevron {
  flex: none;
  width: 0;
  height: 0;
  margin-left: 4px;
  border-top: 4px solid transparent;
  border-bottom: 4px solid transparent;
  border-left: 5px solid currentColor;
  transition: transform 100ms ease;
}

details.turn-process[open] > summary .tp-chevron { transform: rotate(90deg); }

.turn-flow {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-top: 8px;
}

.turn-run {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

/*
 * 收起时只隐藏过程组。选择器要求 details 与 .turn-flow 是相邻兄弟，
 * 与 HTML 结构一一对应；.turn-reply / .turn-answer 不在匹配范围，
 * 所以回复与最终答案永远可见 —— 这正是 DSH 的 foldedReplies: 'all'。
 */
details.turn-process:not([open]) + .turn-flow > .turn-run { display: none; }

.turn-reply,
.turn-answer,
.turn-ask {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

/* ---------- 图片缩略图与放大层 ---------- */

/* 缩略图：320px 宽上限，保持比例，多图横排换行 */
.images {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 8px 0 2px;
}

.img-thumb {
  display: block;
  max-width: 320px;
  border: .5px solid var(--dsh-border-l2);
  border-radius: var(--dsh-radius-md);
  overflow: hidden;
  line-height: 0;
  transition: border-color 120ms ease;
}

.img-thumb:hover { border-color: var(--dsh-label-tertiary); }

.img-thumb img {
  display: block;
  width: auto;
  max-width: 100%;
  height: auto;
  max-height: 320px;
  object-fit: contain;
}

/*
 * 放大层：默认不显示，:target 命中才铺满视口。
 * 用 fixed + 半透明底，把全图居中；关闭按钮指向不存在的锚点让 :target 失配。
 *
 * 层级：正文里的 details / 图片没有全局 z-index，但都可能带定位与背景色。
 * 放大层必须压在所有正文内容之上（90 > diff 抽屉的 40），
 * 否则从 diff 抽屉里点开的图片会被抽屉盖住一半。
 */
.img-lightbox {
  position: fixed;
  inset: 0;
  z-index: 90;
  display: none;
  align-items: center;
  justify-content: center;
  padding: 48px 32px;
  background: rgba(0, 0, 0, .82);
}

.img-lightbox:target { display: flex; }

.img-lightbox img {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  border-radius: var(--dsh-radius-sm);
  box-shadow: 0 8px 40px rgba(0, 0, 0, .5);
}

.lb-close {
  position: absolute;
  top: 16px;
  right: 20px;
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border-radius: 50%;
  background: rgba(255, 255, 255, .12);
  color: #fff;
  font-size: 24px;
  line-height: 1;
  text-decoration: none;
}

.lb-close:hover { background: rgba(255, 255, 255, .24); }

.lb-caption {
  position: absolute;
  bottom: 16px;
  left: 50%;
  transform: translateX(-50%);
  max-width: 80vw;
  overflow: hidden;
  color: rgba(255, 255, 255, .75);
  font-size: 12px;
  line-height: 18px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

@media print {
  .img-lightbox { display: none !important; }
}

/* ---------- 交付文件卡片（deliverables/presented） ---------- */

.deliverables {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 8px 0 2px;
}

/* 对齐 DSH 的 PresentedFileCard：60px 高、图标 40px、圆角 16px */
.dl-card {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  height: 60px;
  padding: 8px 10px;
  border: .5px solid var(--dsh-border-l1);
  border-radius: var(--dsh-radius-lg);
  background: var(--dsh-bg-base);
}

.dl-icon {
  flex: none;
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  border: .5px solid var(--dsh-border-l1);
  border-radius: 10px;
  background: var(--dsh-markdown-tag);
  color: var(--dsh-label-secondary);
  font-family: var(--dsh-font-code);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: -.02em;
}

.dl-body { display: flex; flex: 1; flex-direction: column; gap: 2px; min-width: 0; }

.dl-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsh-label-primary);
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
}

.dl-desc {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsh-label-tertiary);
  font-size: 10px;
  line-height: 16px;
}

/* 图片类交付：整张卡片可点，左侧换成缩略图 */
.dl-card-image {
  color: inherit;
  text-decoration: none;
  cursor: pointer;
  transition: border-color 120ms ease;
}

.dl-card-image:hover { border-color: var(--dsh-label-tertiary); }

.dl-thumb {
  flex: none;
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  overflow: hidden;
  border: .5px solid var(--dsh-border-l1);
  border-radius: 10px;
  background: var(--dsh-markdown-tag);
}

.dl-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

/* 图片读不到时的说明（文件已删除/过大） */
.dl-missing {
  color: var(--dsh-state-warn-primary);
  font-size: 10px;
  line-height: 16px;
}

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
