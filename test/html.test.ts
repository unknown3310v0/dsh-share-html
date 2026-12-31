/** M6：单文件 HTML 装配。对应 DESIGN 9 的验收标准。 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { project } from '../src/host/project.ts'
import { applySharePolicy, presetInclude, shareOptions } from '../src/host/policy.ts'
import { redact } from '../src/host/redact.ts'
import { exportSession } from '../src/host/index.ts'
import { formatBytes, formatTime, renderHtml, shareFilename, slugify } from '../src/host/html.ts'
import { TOKENS } from '../src/host/tokens.generated.ts'
import { iterBlocks } from '../src/host/model.ts'
import type { RawEvent } from '../src/host/events.ts'
import { mathEvents, sampleEvents, twoTurnEvents, T0 } from './fixtures.ts'

const TZ = 'Asia/Shanghai'
const NOW = Date.UTC(2026, 10, 25, 9, 30) // 2026-11-25 17:30 +08:00

function build(preset: 'conversation' | 'process' | 'full' = 'full', events = sampleEvents()) {
  return exportSession({ events, preset, exportedAt: NOW, meta: { timeZone: TZ } })
}

// ---------------------------------------------------------------------------
// 硬性要求
// ---------------------------------------------------------------------------

test('M6 零 script：产物里不存在 <script', () => {
  for (const preset of ['conversation', 'process', 'full'] as const) {
    const { html } = build(preset)
    assert.equal(html.match(/<script/gi), null, `${preset} 档出现了 script`)
    assert.equal(html.match(/<\/script/gi), null)
    assert.equal(html.match(/\son[a-z]+\s*=/gi), null, '出现了行内事件属性')
  }
})

test('M6 零外链：不引 CDN / 字体 / 图片 / 样式表', () => {
  const { html } = build('full')
  assert.equal(html.match(/<link\b/gi), null, '出现了 <link>')
  assert.equal(html.match(/<img\b/gi), null, '出现了 <img>')
  assert.equal(html.match(/@import/gi), null, 'CSS 里出现了 @import')
  assert.equal(html.match(/url\(\s*['"]?https?:/gi), null, 'CSS 里出现了远程 url()')
  assert.equal(html.match(/<iframe\b/gi), null)
  assert.equal(html.match(/<object\b/gi), null)
  // 唯一的 http 出现处只允许是正文里的链接（href 属性）
  const httpCount = (html.match(/https?:\/\//g) ?? []).length
  const hrefCount = (html.match(/href="https?:\/\//g) ?? []).length
  assert.equal(httpCount, hrefCount, '存在非链接形式的 http 引用')
})

test('M6 数学：公式预渲染并内联字体，仍是零脚本零外链', () => {
  const { html } = build('full', mathEvents())
  assert.ok(html.includes('<span class="katex"'))
  assert.ok(html.includes('class="katex-display"'))
  assert.equal(html.match(/<script/gi), null, '出现了 script')
  assert.equal(html.match(/<link\b/gi), null, '出现了 <link>')
  assert.equal(html.match(/<img\b/gi), null, '出现了 <img>')
  assert.equal(html.match(/@import/gi), null, 'CSS 里出现了 @import')
  assert.equal(html.match(/url\(\s*['"]?https?:/gi), null, 'CSS 里出现了远程 url()')
  assert.equal(html.match(/url\(fonts\//gi), null, '字体仍是外链路径')
  assert.equal((html.match(/@font-face/g) ?? []).length, 20, 'KaTeX 字体应有 20 个 face')
  assert.equal((html.match(/data:font\/woff2;base64,/g) ?? []).length, 20, 'woff2 应全部内联')
  // 唯一的 http 只允许是 MathML / SVG 的 XML 命名空间，不是资源加载
  for (const url of html.match(/https?:\/\/[^\s"'<>]+/g) ?? []) {
    assert.match(url, /^http:\/\/www\.w3\.org\/(?:1998\/Math\/MathML|2000\/svg)$/)
  }
  // 金额与行内代码保持原样，不触发公式渲染
  assert.ok(html.includes('$5 and $10'))
  assert.ok(html.includes('<code>$x$</code>'))
})

test('M6 数学：不含公式时不注入 KaTeX 资产', () => {
  const { html } = build('full')
  assert.ok(!html.includes('class="katex"'))
  assert.ok(!html.includes('@font-face'))
  assert.ok(!html.includes('data:font/woff2'))
})

test('M6 数学：公式里的危险命令不产生真实链接、图片或远程请求', () => {
  const events: RawEvent[] = [
    {
      type: 'user/message', seq: 1, time: T0,
      data: {
        role: 'user', id: 'u1',
        content: [{ type: 'text', text: '$\\href{javascript:alert(1)}{x}$ 与 $\\includegraphics{https://evil.example/x.png}$' }],
        source: { kind: 'user' },
      },
    },
    {
      type: 'assistant/message', seq: 2, time: T0 + 10,
      data: {
        turn: 1, step: 1,
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: '$\\href{javascript:alert(1)}{x}$ 与 $\\includegraphics{https://evil.example/x.png}$' }],
        },
      },
    },
    { type: 'turn/end', seq: 3, time: T0 + 20, data: { turn: 1 } },
  ]
  const { html } = build('full', events)
  assert.ok(html.includes('class="katex"'))
  assert.equal(html.match(/<a\s/gi), null, '出现了真实链接')
  assert.equal(html.match(/<img\b/gi), null, '出现了真实图片')
  assert.equal(html.match(/href="javascript:/gi), null, '出现了 javascript: 链接')
  assert.equal(html.match(/src="https?:/gi), null, '出现了远程图片')
  assert.equal(html.match(/url\(\s*['"]?https?:/gi), null, 'CSS 里出现了远程 url()')
})

test('M6 零 DSH 变量引用：不出现 var(--dsw-', () => {
  const { html } = build('full')
  assert.equal(html.match(/var\(--dsw-/g), null, '导出的自定义属性引用会在离线环境落空')
  assert.equal(html.match(/var\(--dsh-font-family/g), null)
})

test('M6 令牌以字面值内联，且浅深两套都在', () => {
  const { html } = build()
  // 浅色
  assert.ok(html.includes('--dsh-bg-base: #fff;'))
  assert.ok(html.includes('--dsh-label-primary: #0f1115;'))
  // 深色（媒体查询块内）
  assert.ok(html.includes('@media (prefers-color-scheme: dark)'))
  assert.ok(html.includes('--dsh-bg-base: #151517;'))
  assert.ok(html.includes('--dsh-label-primary: #f9fafb;'))
  // 气泡专用色（用户消息视觉对齐的关键）
  assert.ok(html.includes('--dsh-bubble:'))
})

test('M6 令牌快照与主题包取值一致（抽样核对）', () => {
  // 这些值来自 dsh-client-ui-theme v0.2.2-rc.5 的 body / body[data-ds-dark-theme] 块
  assert.deepEqual(TOKENS['bg-base'], { light: '#fff', dark: '#151517' })
  assert.deepEqual(TOKENS['bg-layer-1'], { light: '#fff', dark: '#232324' })
  assert.deepEqual(TOKENS['label-primary'], { light: '#0f1115', dark: '#f9fafb' })
  assert.deepEqual(TOKENS['border-l2'], { light: '#0000001a', dark: '#ffffff1f' })
  assert.deepEqual(TOKENS['link'], { light: '#4176e6', dark: '#7aaaff' })
  assert.deepEqual(TOKENS['bubble'], { light: '#edf3fe', dark: '#2c2c2e' })
})

test('M6 文档骨架完整（doctype / lang / charset / viewport / title）', () => {
  const { html } = build()
  assert.ok(html.startsWith('<!DOCTYPE html>'))
  assert.ok(html.includes('<html lang="zh-CN">'))
  assert.ok(html.includes('<meta charset="utf-8">'))
  assert.ok(html.includes('name="viewport"'))
  assert.ok(html.includes('<title>导出插件设计讨论</title>'))
  assert.ok(html.trimEnd().endsWith('</html>'))
})

test('M6 meta 记录生成器、档位、脱敏状态', () => {
  const { html } = build('process')
  assert.ok(html.includes('name="generator" content="dsh-share-html'))
  assert.ok(html.includes('name="dsh-share-preset" content="process"'))
  assert.ok(html.includes('name="dsh-share-redacted" content="true"'))
  assert.ok(html.includes('name="dsh-share-warnings"'))
  assert.ok(html.includes('name="dsh-share-theme"'))
})

test('M6 关闭脱敏时 meta 标记 unredacted 且页脚告警', () => {
  const { html } = exportSession({
    events: sampleEvents(),
    preset: 'conversation',
    options: { redact: false },
    exportedAt: NOW,
    meta: { timeZone: TZ },
  })
  const metaTag = /<meta name="dsh-share-warnings" content="([^"]*)">/.exec(html)?.[1] ?? ''
  const flags = metaTag.split(';').map((x) => x.trim())
  assert.ok(flags.includes('unredacted'), `meta 未标记 unredacted：${metaTag}`)
  assert.equal(flags.filter((f) => f === 'unredacted').length, 1, '警告不应重复')
  assert.ok(html.includes('name="dsh-share-redacted" content="false"'))
  assert.ok(html.includes('未经脱敏'))
})

test('M6 三档产物体积与信息量严格递增', () => {
  const conv = build('conversation')
  const proc = build('process')
  const full = build('full')
  assert.ok(conv.html.length < proc.html.length, 'conversation 应短于 process')
  assert.ok(proc.html.length < full.html.length, 'process 应短于 full')

  const details = (html: string) => (html.match(/<details/g) ?? []).length
  assert.ok(details(conv.html) < details(proc.html))
  assert.ok(details(proc.html) <= details(full.html))

  // 低档不含高档内容：conversation 不出现工具卡片与思考
  assert.ok(!conv.html.includes('data-kind="tool"'))
  assert.ok(!conv.html.includes('data-kind="reasoning"'))
  assert.ok(proc.html.includes('data-kind="tool"'))
})

test('M6 用户消息渲染为气泡且右对齐', () => {
  const { html } = build('conversation')
  assert.ok(html.includes('class="msg" data-role="user"'))
  assert.ok(html.includes('class="bubble"'))
  assert.ok(html.includes('align-items: flex-end'))
})

test('M6 用户输入的尖括号不被当成 HTML', () => {
  const events = [
    {
      type: 'user/message', seq: 1, time: T0,
      data: { role: 'user', id: 'u', content: [{ type: 'text', text: '<script>alert(1)</script> 请帮我看看' }], source: { kind: 'user' } },
    },
  ]
  const { html } = exportSession({ events, preset: 'conversation', exportedAt: NOW })
  assert.equal(html.match(/<script/gi), null)
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'))
})

test('M6 模型输出里的恶意 Markdown 在最终产物中被转义', () => {
  const events = [
    { type: 'user/message', seq: 1, time: T0, data: { role: 'user', id: 'u', content: [{ type: 'text', text: 'q' }], source: { kind: 'user' } } },
    {
      type: 'assistant/message', seq: 2, time: T0 + 1, data: {
        turn: 1, step: 1,
        message: {
          role: 'assistant',
          content: [{
            type: 'text',
            text: '# <img src=x onerror=alert(1)>\n\n<script>alert(2)</script>\n\n[坏](javascript:alert(3))\n\n```\n<svg onload=alert(4)>\n```',
          }],
        },
      },
    },
  ]
  const { html } = exportSession({ events, preset: 'conversation', exportedAt: NOW })
  assert.equal(html.match(/<script/gi), null)
  assert.equal(html.match(/<img/gi), null)
  assert.equal(html.match(/<svg/gi), null)
  assert.equal(html.match(/javascript:/gi), null)
})

test('M6 文件区只显示名称与类型，不出现字节或链接', () => {
  const { html } = build('process')
  assert.ok(html.includes('file-card'))
  assert.ok(html.includes('config.yaml'), '应显示文件名（脱敏后为 basename）')
  assert.ok(html.includes('YAML'))
  assert.ok(html.includes('2.0 KB'))
  assert.ok(!html.includes('data:application'), '不应内嵌文件字节')
})

test('M6 处理前的模型带 system/注入内容，产物里一点不剩', () => {
  const { html } = build('full')
  assert.ok(!html.includes('SYSTEM SECRET PROMPT'))
  assert.ok(!html.includes('INJECTED RUNTIME CONTEXT'))
})

test('M6 脱敏生效：产物里不含原始密钥', () => {
  const { html } = build('full')
  assert.ok(!html.includes('sk-abcdefghijklmnopqrstuvwxyz0123456789'))
  assert.ok(!html.includes('dev@example.com'))
  assert.ok(!html.includes('admin:hunter2'))
  assert.ok(html.includes('[REDACTED]'))
  assert.ok(html.includes('已脱敏'))
})

test('M6 工具卡片可展开，用 details 而非脚本', () => {
  const { html } = build('process')
  assert.ok(html.includes('<details class="process"'))
  assert.ok(html.includes('<summary>'))
  assert.ok(html.includes('tool-result-nothing') === false)
})

test('M6 代码块带语言横幅与高亮类', () => {
  const { html } = build('full')
  assert.ok(html.includes('class="code-block"'))
  assert.ok(html.includes('class="code-banner"'))
  assert.ok(html.includes('tok-'))
})

test('M6 表格渲染成 table 并允许横向滚动', () => {
  const { html } = build('full')
  assert.ok(html.includes('class="table-wrap"'))
  assert.ok(html.includes('<thead>'))
})

test('M6 深色主题靠媒体查询，不依赖脚本', () => {
  const { html } = build()
  const styleStart = html.indexOf('<style>')
  const styleEnd = html.indexOf('</style>')
  const css = html.slice(styleStart, styleEnd)
  assert.ok(css.includes('@media (prefers-color-scheme: dark)'))
  assert.ok(css.includes('color-scheme: light dark'))
})

test('M6 页面语义完整：header / main / footer', () => {
  const { html } = build()
  assert.ok(html.includes('<header class="doc-header">'))
  assert.ok(html.includes('<main>'))
  assert.ok(html.includes('<footer class="doc-footer">'))
})

test('M6 空会话给出可读提示而不是空白页', () => {
  const { html } = exportSession({ events: [], preset: 'conversation', exportedAt: NOW })
  assert.ok(html.includes('没有可导出的内容'))
  assert.ok(html.includes('<title>Untitled session</title>'))
})

test('M6 渲染是纯函数：同输入同输出', () => {
  const a = build('full').html
  const b = build('full').html
  assert.equal(a, b)
})

test('M6 渲染不修改入参模型', () => {
  const model = project(sampleEvents(), {})
  const before = JSON.stringify(model)
  renderHtml(model, { exportedAt: NOW, timeZone: TZ })
  assert.equal(JSON.stringify(model), before)
})

// ---------------------------------------------------------------------------
// 文件名与格式化
// ---------------------------------------------------------------------------

test('M6 文件名规范：share-{slug}-{id8}-{yyyymmdd-HHmm}.html', () => {
  const model = project(sampleEvents(), { sessionId: 'session-abcdef123456789', title: '导出插件设计讨论' })
  const name = shareFilename(model, NOW, TZ)
  // 2026-11-25 17:30 上海时间
  assert.equal(name, 'share-导出插件设计讨论-abcdef12-20261125-1730.html')
  assert.ok(name.endsWith('.html'))
  assert.ok(!name.includes('/'), '文件名不能含路径分隔符')
  assert.ok(!/[\\:*?"<>|]/.test(name), '文件名不能含非法字符')
})

test('M6 slug 处理：去掉路径符号与空白，保留中文', () => {
  assert.equal(slugify('  Hello / World  '), 'hello-world')
  // 冒号/星号/问号是文件系统非法字符，先折叠成 -，再收敛连续 - 
  assert.equal(slugify('a:b*c?'), 'a-b-c')
  assert.equal(slugify('中文 标题'), '中文-标题')
  assert.equal(slugify('///'), '')
})

test('M6 只产出 .html，任何路径都不生成 .md 或 .json', () => {
  const out = build('full')
  assert.ok(out.filename.endsWith('.html'))
  assert.ok(!out.filename.endsWith('.md'))
  assert.ok(!out.filename.endsWith('.json'))
  // 产物内容就是 HTML，不是 Markdown 也不是 JSON
  assert.ok(out.html.startsWith('<!DOCTYPE html>'))
  assert.ok(!out.html.startsWith('{'))
})

test('M6 formatBytes', () => {
  assert.equal(formatBytes(512), '512 B')
  assert.equal(formatBytes(2048), '2.0 KB')
  assert.equal(formatBytes(1024 * 1024 * 3), '3.0 MB')
})

test('M6 formatTime 带时区', () => {
  const text = formatTime(NOW, TZ)
  assert.ok(text.includes('2026-11-25'))
  assert.ok(text.includes('Asia/Shanghai'))
})

test('M6 长会话仍在体积目标内（模拟 120 轮）', () => {
  const events: Array<Record<string, unknown>> = []
  let seq = 0
  const body = '这是一段结论说明。\n\n- 要点一\n- 要点二\n\n```js\nconst x = 1\n```\n'
  for (let turn = 1; turn <= 120; turn++) {
    events.push({ type: 'user/message', seq: ++seq, time: T0 + turn * 1000, data: { role: 'user', id: `u${turn}`, content: [{ type: 'text', text: `第 ${turn} 轮问题：${'补充说明'.repeat(10)}` }], source: { kind: 'user' } } })
    events.push({ type: 'assistant/message', seq: ++seq, time: T0 + turn * 1000 + 1, data: { turn, step: 1, message: { role: 'assistant', content: [{ type: 'reasoning', text: '思考'.repeat(50) }, { type: 'text', text: body }] } } })
    events.push({ type: 'tool/call', seq: ++seq, time: T0 + turn * 1000 + 2, data: { turn, step: 1, callId: `c${turn}`, name: 'bash', arguments: '{"command":"ls"}' } })
    events.push({ type: 'tool/result', seq: ++seq, time: T0 + turn * 1000 + 3, data: { turn, step: 1, message: { role: 'tool', toolCallId: `c${turn}`, content: [{ type: 'text', text: 'file1\nfile2\nfile3' }] } } })
  }
  const { html, render } = exportSession({ events, preset: 'full', exportedAt: NOW, meta: { timeZone: TZ } })
  assert.equal(render.turns, 120)
  assert.ok(html.length < 2 * 1024 * 1024, `长会话产物 ${(html.length / 1024).toFixed(0)}KB 超 2MB 目标`)
  assert.equal(html.match(/<script/gi), null)
})

test('M6 conversation 档在长会话里明显更小', () => {
  const events = []
  let seq = 0
  for (let turn = 1; turn <= 60; turn++) {
    // 补上 turn/start 与 turn/end：真实会话里每轮都会闭合，
    // 否则会被判成「仍然运行中」而多出快照横幅，影响体积对比
    events.push({ type: 'turn/start', seq: ++seq, time: T0 + turn, data: { turn } })
    events.push({ type: 'user/message', seq: ++seq, time: T0 + turn, data: { role: 'user', id: `u${turn}`, content: [{ type: 'text', text: `问题 ${turn}` }], source: { kind: 'user' } } })
    events.push({ type: 'assistant/message', seq: ++seq, time: T0 + turn, data: { turn, step: 1, message: { role: 'assistant', content: [{ type: 'reasoning', text: 'RLONG'.repeat(200) }, { type: 'text', text: '答案' }] } } })
    events.push({ type: 'turn/end', seq: ++seq, time: T0 + turn + 1000, data: { turn } })
  }
  const conv = exportSession({ events, preset: 'conversation', exportedAt: NOW }).html
  const full = exportSession({ events, preset: 'full', exportedAt: NOW }).html
  // 核心承诺：conversation 档不含思考正文。
  // 不用体积比值断言 —— CSS 是两档共享的固定开销，比值会随样式增长而失去意义。
  assert.equal(conv.includes('RLONG'), false, 'conversation 档不该包含思考正文')
  assert.equal(full.includes('RLONG'), true, 'full 档应包含思考正文')
  assert.ok(conv.length < full.length, 'conversation 仍应小于 full')
})

test('两轮样例在产物里按顺序出现', () => {
  const { html } = exportSession({ events: twoTurnEvents(), preset: 'conversation', exportedAt: NOW })
  const i1 = html.indexOf('第一轮问题')
  const i2 = html.indexOf('第一轮回答')
  const i3 = html.indexOf('第二轮问题')
  const i4 = html.indexOf('第二轮回答')
  assert.ok(i1 > 0 && i1 < i2 && i2 < i3 && i3 < i4, '消息顺序错乱')
})

// ---------------------------------------------------------------------------
// 模型署名的位置（对齐 DSH 原会话：消息头部，不是正文末尾）
// ---------------------------------------------------------------------------

/** 造一段带模型信息的事件：request/context 决定 model。 */
function eventsWithModel(steps: number) {
  const events = [
    { type: 'request/context', seq: 1, time: T0, data: { provider: 'deepseek', model: 'deepseek-v4.1-flash' } },
    { type: 'user/message', seq: 2, time: T0, data: { role: 'user', id: 'u1', content: [{ type: 'text', text: '问题' }], source: { kind: 'user' } } },
  ]
  for (let i = 0; i < steps; i++) {
    events.push({
      type: 'assistant/message', seq: 3 + i, time: T0 + 10 * (i + 1),
      data: { turn: 1, step: i + 1, message: { role: 'assistant', content: [{ type: 'text', text: `第 ${i + 1} 步` }] } },
    })
  }
  return events
}

test('模型名渲染在消息头部，不在正文末尾', () => {
  const { html } = exportSession({ events: eventsWithModel(1), preset: 'full', exportedAt: NOW })
  const head = html.indexOf('<header class="msg-head"><span class="msg-model">deepseek-v4.1-flash</span></header>')
  const body = html.indexOf('<p>问题</p>') >= 0 ? html.indexOf('问题') : html.indexOf('第 1 步')
  assert.ok(head > 0, '头部应渲染模型名')
  assert.ok(head < body, '模型名必须在正文之前')
  // 旧实现会在 article 末尾追加一个 div，这里确认它没了
  assert.equal(html.match(/<div class="msg-model">/), null, '正文末尾不应再有模型署名')
})

test('一轮多个 step 只署名一次', () => {
  const { html } = exportSession({ events: eventsWithModel(4), preset: 'full', exportedAt: NOW })
  assert.equal((html.match(/class="msg-model"/g) ?? []).length, 1, '多个 step 不应重复署名')
  for (const s of ['第 1 步', '第 2 步', '第 3 步', '第 4 步']) {
    assert.ok(html.includes(s), `缺第 ${s} 步`)
  }
})

test('modelMeta 关闭时连头部都不渲染，不留空行', () => {
  for (const preset of ['conversation', 'process'] as const) {
    const { html } = exportSession({ events: eventsWithModel(1), preset, exportedAt: NOW })
    assert.equal(html.match(/class="msg-head"/), null, `${preset} 档不应有消息头`)
    assert.equal(html.match(/deepseek-v4\.1-flash/), null, `${preset} 档不应出现模型名`)
  }
})

test('ask_user_question 渲染成问答卡片，而不是原始 JSON', () => {
  const events: Array<Record<string, unknown>> = [
    { type: 'turn/start', seq: 1, time: T0, data: { turn: 1 } },
    { type: 'user/message', seq: 2, time: T0, data: { role: 'user', id: 'u1', content: [{ type: 'text', text: '接着做' }], source: { kind: 'user' } } },
    {
      type: 'tool/call', seq: 3, time: T0 + 1,
      data: {
        turn: 1, step: 1, callId: 'q1', name: 'ask_user_question',
        arguments: JSON.stringify({
          questions: [{ id: 'mode', header: '模式', question: '选哪种？', options: [{ label: '激进方案' }, { label: '保守方案' }] }],
        }),
      },
    },
    {
      type: 'tool/result', seq: 4, time: T0 + 2,
      data: { turn: 1, step: 1, message: { role: 'tool', toolCallId: 'q1', content: [{ type: 'text', text: JSON.stringify({ answers: [{ id: 'mode', selected: ['保守方案'] }] }) }] } },
    },
    { type: 'turn/end', seq: 5, time: T0 + 60000, data: { turn: 1 } },
  ]
  for (const preset of ['process', 'full'] as const) {
    const { html } = exportSession({ events, preset, exportedAt: NOW })
    const main = html.slice(html.indexOf('<main>'), html.indexOf('</main>'))
    // 结构对齐 DSH QuestionToolRow：一条可折叠的「提问」行 + 展开后的卡片
    assert.ok(main.includes('class="ask-disclosure"'), `${preset}: 应是可折叠的提问行`)
    assert.ok(main.includes('class="ask-card"'), `${preset}: 应渲染问答卡片`)
    assert.ok(main.includes('选哪种？'), `${preset}: 应显示问题原文`)
    assert.ok(main.includes('保守方案'), `${preset}: 应显示用户选择的答案`)
    // 问题走 dt（灰），回答走 dd（白）—— 这是视觉层级的关键
    assert.ok(/<dt class="ask-dt">/.test(main), `${preset}: 问题应在 dt 里`)
    assert.ok(/<dd class="ask-dd">/.test(main), `${preset}: 回答应在 dd 里`)
    // 不能再退回原始 JSON
    assert.equal(main.includes('&quot;questions&quot;'), false, `${preset}: 不应显示原始 JSON`)
  }
})

test('ask_user_question 未回答时显示「等待回答」', () => {
  const events: Array<Record<string, unknown>> = [
    { type: 'turn/start', seq: 1, time: T0, data: { turn: 1 } },
    { type: 'user/message', seq: 2, time: T0, data: { role: 'user', id: 'u1', content: [{ type: 'text', text: 'q' }], source: { kind: 'user' } } },
    {
      type: 'tool/call', seq: 3, time: T0 + 1,
      data: { turn: 1, step: 1, callId: 'q1', name: 'ask_user_question', arguments: JSON.stringify({ questions: [{ id: 'a', question: '要加吗？' }] }) },
    },
    { type: 'turn/end', seq: 4, time: T0 + 60000, data: { turn: 1, reason: { kind: 'interrupted' } } },
  ]
  const { html } = exportSession({ events, preset: 'full', exportedAt: NOW })
  const main = html.slice(html.indexOf('<main>'), html.indexOf('</main>'))
  assert.ok(main.includes('class="ask-card"'), '未回答也要出卡片')
  assert.ok(main.includes('要加吗？'), '显示问题原文')
  assert.ok(main.includes('未提交') || main.includes('等待'), '标注未回答状态')
})

test('ask_user_question 在对话档也保留（它是对话内容，不是过程）', () => {
  const events: Array<Record<string, unknown>> = [
    { type: 'turn/start', seq: 1, time: T0, data: { turn: 1 } },
    { type: 'user/message', seq: 2, time: T0, data: { role: 'user', id: 'u1', content: [{ type: 'text', text: 'q' }], source: { kind: 'user' } } },
    {
      type: 'tool/call', seq: 3, time: T0 + 1,
      data: { turn: 1, step: 1, callId: 'q1', name: 'ask_user_question', arguments: JSON.stringify({ questions: [{ id: 'a', question: '要加吗？' }] }) },
    },
    {
      type: 'tool/result', seq: 4, time: T0 + 2,
      data: { turn: 1, step: 1, message: { role: 'tool', toolCallId: 'q1', content: [{ type: 'text', text: JSON.stringify({ answers: [{ id: 'a', selected: ['要'] }] }) }] } },
    },
    { type: 'assistant/message', seq: 5, time: T0 + 3, data: { turn: 1, step: 2, message: { role: 'assistant', content: [{ type: 'text', text: '好' }] } } },
    { type: 'turn/end', seq: 6, time: T0 + 60000, data: { turn: 1 } },
  ]
  // 对话档关掉了所有工具开关，但提问卡片必须还在
  const { html } = exportSession({ events, preset: 'conversation', exportedAt: NOW })
  const main = html.slice(html.indexOf('<main>'), html.indexOf('</main>'))
  assert.ok(main.includes('class="ask-disclosure"'), '对话档应保留提问行')
  assert.ok(main.includes('class="ask-card"'), '对话档应保留问答卡片')
  assert.ok(main.includes('要加吗？'), '应显示问题原文')
  assert.ok(main.includes('>要<') || main.includes('>要</span>'), '应显示用户的选择')
  // 不能退回「普通工具行」的渲染（data-kind="tool"）
  assert.equal(main.includes('data-kind="tool"'), false, '不应退回普通工具行样式')
})

// ---- 文件改动摘要的 diff 抽屉 -------------------------------------------

function changesEvents() {
  return [
    { type: 'turn/start', seq: 1, time: T0, data: { turn: 1 } },
    { type: 'user/message', seq: 2, time: T0, data: { role: 'user', id: 'u1', content: [{ type: 'text', text: '改' }], source: { kind: 'user' } } },
    { type: 'assistant/message', seq: 3, time: T0 + 1, data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '好了' }] } } },
    { type: 'workspace/changes', seq: 4, time: T0 + 2, data: { turn: 1 } },
    { type: 'turn/end', seq: 5, time: T0 + 60000, data: { turn: 1 } },
  ]
}

test('改动摘要：有 diff 时文件行可点，并渲染右侧抽屉', () => {
  const changes = new Map([[4, {
    kind: 'changes' as const,
    total: 1, added: 3, deleted: 2,
    files: [{ path: 'a.ts', display: 'a.ts', added: 3, deleted: 2 }],
    diffs: new Map([[0, {
      kind: 'text' as const, before: true, after: true,
      hunks: [{ oldStart: 5, oldLines: 2, newStart: 5, newLines: 3, lines: [' ctx', '-old', '+new1', '+new2'] }],
    }]]),
  }]])
  const model = project(changesEvents(), { changes })
  const out = renderHtml(model, { version: '0.5.1' })
  const main = out.html.slice(out.html.indexOf('<main>'), out.html.indexOf('</main>'))
  assert.ok(main.includes('class="chg-link"'), '文件行应是可点链接')
  assert.ok(/href="#diff-0-0"/.test(main), '链接应指向抽屉锚点')
  assert.ok(main.includes('class="dif-drawer"'), '应渲染抽屉')
  // diff 行带增删标记
  assert.ok(/dif-line" data-kind="add"/.test(out.html), '应有新增行')
  assert.ok(/dif-line" data-kind="del"/.test(out.html), '应有删除行')
  // 行号：上下文行两侧都有
  assert.ok(out.html.includes('>ctx<') || out.html.includes('ctx'), '应显示行内容')
  // 关闭按钮指向不存在的锚点，让 :target 失配
  assert.ok(out.html.includes('href="#diff-closed"'), '关闭链接应指向 #diff-closed')
})

test('改动摘要：没有 diff 时文件行不可点，并说明原因', () => {
  const changes = new Map([[4, {
    kind: 'changes' as const,
    total: 1, added: 3, deleted: 2,
    files: [{ path: 'a.ts', display: 'a.ts', added: 3, deleted: 2 }],
  }]])
  const model = project(changesEvents(), { changes })
  const out = renderHtml(model, { version: '0.5.1' })
  const main = out.html.slice(out.html.indexOf('<main>'), out.html.indexOf('</main>'))
  assert.equal(main.includes('class="chg-link"'), false, '没有 diff 就不该可点')
  assert.ok(main.includes('data-no-diff'), '应标记该行无 diff')
  assert.equal(main.includes('class="dif-drawer"'), false, '不该渲染空抽屉')
  assert.ok(/diff 明细未随会话保留|没有 diff/.test(main), '应说明为什么看不到 diff')
})

// ---- 折叠头：已完成，用时 ----------------------------------------------

function foldEvents(reason?: string) {
  return [
    { type: 'turn/start', seq: 1, time: T0, data: { turn: 1 } },
    { type: 'user/message', seq: 2, time: T0, data: { role: 'user', id: 'u1', content: [{ type: 'text', text: '改' }], source: { kind: 'user' } } },
    // step1：工具（过程）
    { type: 'tool/call', seq: 3, time: T0 + 1000, data: { turn: 1, step: 1, callId: 'c1', name: 'bash', arguments: '{"command":"ls"}' } },
    { type: 'tool/result', seq: 4, time: T0 + 2000, data: { turn: 1, step: 1, message: { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: 'OK' }] } } },
    // step2：中间回复（切段）
    { type: 'assistant/message', seq: 5, time: T0 + 3000, data: { turn: 1, step: 2, message: { role: 'assistant', content: [{ type: 'text', text: 'MIDDLE' }] } } },
    // step3：最终答案
    { type: 'assistant/message', seq: 6, time: T0 + 4000, data: { turn: 1, step: 3, message: { role: 'assistant', content: [{ type: 'text', text: 'FINAL' }] } } },
    { type: 'turn/end', seq: 7, time: T0 + 146000, data: { turn: 1, ...(reason ? { reason: { kind: reason } } : {}) } },
  ]
}

test('折叠：完整档有折叠头，结构与 DSH 平级一致', () => {
  const { html } = exportSession({ events: foldEvents(), preset: 'full', exportedAt: NOW })
  const main = html.slice(html.indexOf('<main>'), html.indexOf('</main>'))
  // 折叠头与内容区是兄弟
  const d = main.indexOf('<details class="turn-process"')
  const flow = main.indexOf('<div class="turn-flow">', d)
  assert.ok(d > 0 && flow > d, '折叠头之后应是平级的 turn-flow')
  // 顺序：过程组 → 中间回复 → 最终答案
  const order = [...main.matchAll(/class="(turn-run|turn-reply|turn-answer)"/g)].map((m) => m[1])
  assert.deepEqual(order, ['turn-run', 'turn-reply', 'turn-answer'], '结构顺序应为 过程 → 回复 → 答案')
  // 用时：146 秒 = 2 分 26 秒
  assert.ok(/已完成，用时 <span class="tp-num">2<\/span>分<span class="tp-num">26<\/span>秒/.test(main), '应显示 2分26秒')
})

test('折叠：「已完成，用时」归模型信息管 —— 关掉就不出时间，但状态还在', () => {
  const on = exportSession({ events: foldEvents(), preset: 'full', exportedAt: NOW })
  assert.ok(on.html.includes('用时 '), '打开时应有耗时')

  const off = exportSession({
    events: foldEvents(), preset: 'full', exportedAt: NOW,
    options: { include: { modelMeta: false } },
  })
  const main = off.html.slice(off.html.indexOf('<main>'), off.html.indexOf('</main>'))
  const summary = /<summary>([\s\S]*?)<\/summary>/.exec(main)?.[1] ?? ''
  assert.equal(summary.includes('用时'), false, '关掉模型信息后折叠头不该带用时')
  assert.equal(main.includes('class="tp-num"'), false, '不该残留时间数字')
  assert.ok(summary.includes('已完成'), '状态本身要留着')
})

test('折叠：运行中轮次的「已用 X」也受模型信息控制，且不能打断折叠结构', () => {
  // 没有 turn/end 的轮次：status=open，渲染「进行中 · 已用 X」横幅
  const openTurn = foldEvents().filter((e) => e.type !== 'turn/end')
  const on = exportSession({ events: openTurn, preset: 'full', exportedAt: T0 + 65000 })
  const onMain = on.html.slice(on.html.indexOf('<main>'), on.html.indexOf('</main>'))
  assert.ok(onMain.includes('已用'), '打开时运行横幅给已用时间')
  // 结构：折叠头必须紧挨 turn-flow，否则收起选择器会失配
  assert.match(onMain, /<\/details>\s*<div class="turn-flow">/, '横幅不能插在折叠头与内容区之间')

  const off = exportSession({
    events: openTurn, preset: 'full', exportedAt: T0 + 65000,
    options: { include: { modelMeta: false } },
  })
  const offMain = off.html.slice(off.html.indexOf('<main>'), off.html.indexOf('</main>'))
  assert.equal(offMain.includes('已用'), false, '关掉模型信息后不该显示已用时间')
  assert.ok(offMain.includes('进行中'), '但「进行中」本身还在')
  assert.match(offMain, /<\/details>\s*<div class="turn-flow">/)
})

test('对话档里打开过程开关后，过程行不能被「只留最终答案」吃掉', () => {
  // 回归：对话档的 finalAnswerOnly 原本在渲染阶段无条件过滤过程行，
  // 用户在对话档里打开「思考过程 / 工具调用」后预览毫无变化（开关像失灵）。
  const base = { preset: 'conversation' as const, exportedAt: NOW, events: foldEvents() }
  const read = (include: Record<string, boolean>) => {
    const { html } = exportSession({ ...base, options: { include: { ...presetInclude('conversation'), ...include } } })
    const main = html.slice(html.indexOf('<main>'), html.indexOf('</main>'))
    return { main, hasTool: main.includes('data-kind="tool"'), hasReply: main.includes('MIDDLE') }
  }

  const off = read({})
  assert.equal(off.hasTool, false, '全程关掉时不应有工具卡')
  assert.equal(off.hasReply, false, '对话档默认丢掉中间回复')

  const tools = read({ toolCalls: true })
  assert.equal(tools.hasTool, true, '打开工具调用后必须看得到工具卡')
  assert.equal(tools.hasReply, true, '既然要看过程，中间回复也按时间线保留')

  const thinking = read({ reasoning: true })
  assert.equal(thinking.hasReply, true, '打开思考过程后同样按时间线整段导出')
})

test('对话档里打开模型信息：轮次头出现模型名', () => {
  const events = [
    { type: 'request/context', seq: 1, time: T0, data: { model: 'deepseek-v4.1-flash' } },
    ...foldEvents(),
  ]
  const { html } = exportSession({
    events: events.map((e, i) => ({ ...e, seq: i + 2 })),
    preset: 'conversation',
    exportedAt: NOW,
    options: { include: { ...presetInclude('conversation'), modelMeta: true } },
  })
  const main = html.slice(html.indexOf('<main>'), html.indexOf('</main>'))
  assert.ok(main.includes('class="msg-model"'), '打开模型信息后应显示模型名')
})

test('折叠：收起规则只隐藏过程组', () => {
  const { html } = exportSession({ events: foldEvents(), preset: 'full', exportedAt: NOW })
  assert.ok(html.includes('details.turn-process:not([open]) + .turn-flow > .turn-run'), '收起规则必须是相邻兄弟选择器')
})

test('折叠：中断与出错强制展开且不给用时', () => {
  for (const [reason, label] of [['aborted', '已中断'], ['interrupted', '已中断'], ['error', '出错']] as const) {
    const { html } = exportSession({ events: foldEvents(reason), preset: 'full', exportedAt: NOW })
    const main = html.slice(html.indexOf('<main>'), html.indexOf('</main>'))
    const tag = /<details class="turn-process"[^>]*>/.exec(main)?.[0] ?? ''
    assert.ok(tag.includes('open'), `${reason}: 必须默认展开`)
    const summary = /<summary>([\s\S]*?)<\/summary>/.exec(main)?.[1] ?? ''
    assert.ok(summary.includes(label), `${reason}: summary 应含「${label}」`)
    assert.equal(summary.includes('用时'), false, `${reason}: 不显示用时`)
  }
})

test('折叠：过程档没有折叠头，内容平铺', () => {
  const { html } = exportSession({ events: foldEvents(), preset: 'process', exportedAt: NOW })
  const main = html.slice(html.indexOf('<main>'), html.indexOf('</main>'))
  assert.equal(main.includes('class="turn-process"'), false, '过程档不该有折叠头')
  assert.ok(main.includes('class="turn-run"'), '但过程内容要平铺出来')
  assert.ok(main.includes('MIDDLE') && main.includes('FINAL'))
})

test('折叠：对话档只留最终答案', () => {
  const { html } = exportSession({ events: foldEvents(), preset: 'conversation', exportedAt: NOW })
  const main = html.slice(html.indexOf('<main>'), html.indexOf('</main>'))
  assert.equal(main.includes('class="turn-process"'), false)
  assert.equal(main.includes('MIDDLE'), false, '对话档不该有中间回复')
  assert.ok(main.includes('FINAL'), '必须保留最终答案')
})

test('折叠：还在用工具的最后一轮没有最终答案', () => {
  const events = [
    { type: 'turn/start', seq: 1, time: T0, data: { turn: 1 } },
    { type: 'user/message', seq: 2, time: T0, data: { role: 'user', id: 'u1', content: [{ type: 'text', text: 'q' }], source: { kind: 'user' } } },
    { type: 'assistant/message', seq: 3, time: T0 + 1, data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '我看一下' }] } } },
    // 最后一个 step 仍在调工具（有结果）→ 不构成最终答案
    { type: 'tool/call', seq: 4, time: T0 + 2, data: { turn: 1, step: 2, callId: 'c1', name: 'bash', arguments: '{"command":"ls"}' } },
    { type: 'tool/result', seq: 5, time: T0 + 3, data: { turn: 1, step: 2, message: { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: 'a.ts' }] } } },
    { type: 'assistant/message', seq: 6, time: T0 + 4, data: { turn: 1, step: 3, message: { role: 'assistant', content: [{ type: 'text', text: '还得再看' }] } } },
    { type: 'tool/call', seq: 7, time: T0 + 5, data: { turn: 1, step: 3, callId: 'c2', name: 'read', arguments: '{"file_path":"/a.ts"}' } },
    { type: 'tool/result', seq: 8, time: T0 + 6, data: { turn: 1, step: 3, message: { role: 'tool', toolCallId: 'c2', content: [{ type: 'text', text: 'x' }] } } },
    { type: 'turn/end', seq: 9, time: T0 + 60000, data: { turn: 1 } },
  ]
  const model = project(events)
  assert.equal(model.turns[0]?.answerStep, null, '最后一个 step 含工具调用时没有最终答案')

  // 这种情况下整轮助手输出都是「过程」：只有过程组，没有答案行
  const { html } = exportSession({ events, preset: 'full', exportedAt: NOW })
  const main = html.slice(html.indexOf('<main>'), html.indexOf('</main>'))
  assert.equal(main.includes('class="turn-answer"'), false, '不该有答案行')
  assert.ok(main.includes('class="turn-run"'), '整轮都在过程组里')
  // 中间回复仍单独成行（它不算答案，但也不进过程组）
  assert.ok(main.includes('class="turn-reply"'), '中间回复应单独成行')
})

// ---- 交付文件卡片（deliverables/presented）-------------------------------

function deliverableEvents(extraTurn = false) {
  const events: Array<Record<string, unknown>> = [
    { type: 'turn/start', seq: 1, time: T0, data: { turn: 1 } },
    { type: 'user/message', seq: 2, time: T0, data: { role: 'user', id: 'u1', content: [{ type: 'text', text: '做个指引' }], source: { kind: 'user' } } },
    { type: 'assistant/message', seq: 3, time: T0 + 1, data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '做好了' }] } } },
    { type: 'deliverables/presented', seq: 4, time: T0 + 2, data: {
      turn: 1,
      files: [
        { path: '/home/x/docs/INSTALL.md', description: '同事/领导安装指引' },
        { path: '/home/x/assets/preview.png' },
      ],
    } },
    { type: 'workspace/changes', seq: 5, time: T0 + 3, data: { turn: 1 } },
    { type: 'turn/end', seq: 6, time: T0 + 60000, data: { turn: 1 } },
  ]
  return events
}

test('交付卡片：渲染文件名与说明，且不进折叠区', () => {
  const model = project(deliverableEvents())
  const blocks = [...iterBlocks(model)].filter((b) => b.kind === 'deliverables')
  assert.equal(blocks.length, 1, '应解析出交付块')
  assert.equal(blocks[0]?.kind === 'deliverables' ? blocks[0].files.length : 0, 2)

  for (const preset of ['conversation', 'process', 'full'] as const) {
    const { html } = exportSession({ events: deliverableEvents(), preset, exportedAt: NOW })
    const main = html.slice(html.indexOf('<main>'), html.indexOf('</main>'))
    assert.equal((main.match(/class="dl-card"/g) ?? []).length, 2, `${preset}: 应渲染两张交付卡片`)
    assert.ok(main.includes('INSTALL.md'), `${preset}: 应显示文件名`)
    assert.ok(main.includes('同事/领导安装指引'), `${preset}: 应显示说明`)
    // 交付卡片不能再被折进过程组
    const runHtml = [...main.matchAll(/<div class="turn-run">([\s\S]*?)<\/div>\s*(?=<div|<\/article)/g)]
      .map((m) => m[1] ?? '').join('')
    assert.equal(runHtml.includes('class="dl-card"'), false, `${preset}: 交付卡片不能在过程组里`)
  }
})

test('改动摘要：所有档位都保留（它是产出，不是过程）', () => {
  const changes = new Map([[5, {
    kind: 'changes' as const,
    total: 1, added: 12, deleted: 3,
    files: [{ path: 'src/x.ts', display: 'src/x.ts', added: 12, deleted: 3 }],
    diffs: new Map([[0, { kind: 'text' as const, hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 2, lines: ['-a', '+b', '+c'] }] }]]),
  }]])
  for (const preset of ['conversation', 'process', 'full'] as const) {
    const model = project(deliverableEvents(), { changes })
    const { html } = exportSession({ events: deliverableEvents(), preset, exportedAt: NOW, projectOptions: { changes } })
    const main = html.slice(html.indexOf('<main>'), html.indexOf('</main>'))
    assert.ok(main.includes('class="changes"'), `${preset}: 应有改动摘要`)
    assert.ok(main.includes('src/x.ts'), `${preset}: 应显示改动的文件`)
    // 有 diff 时行可点
    assert.ok(main.includes('class="chg-link"'), `${preset}: 文件行应可点（有 diff）`)
    void model
  }
})

test('交付卡片与改动摘要排在文末（正文之后），不在折叠头与正文之间', () => {
  const events: Array<Record<string, unknown>> = [
    { type: 'turn/start', seq: 1, time: T0, data: { turn: 1 } },
    { type: 'user/message', seq: 2, time: T0, data: { role: 'user', id: 'u1', content: [{ type: 'text', text: '做个文件' }], source: { kind: 'user' } } },
    // 工具 → 正文 → 交付卡片 → 改动摘要
    { type: 'tool/call', seq: 3, time: T0 + 1, data: { turn: 1, step: 1, callId: 'c1', name: 'bash', arguments: '{"command":"ls"}' } },
    { type: 'tool/result', seq: 4, time: T0 + 2, data: { turn: 1, step: 1, message: { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: 'ok' }] } } },
    { type: 'assistant/message', seq: 5, time: T0 + 3, data: { turn: 1, step: 2, message: { role: 'assistant', content: [{ type: 'text', text: 'BODY-TEXT' }] } } },
    { type: 'deliverables/presented', seq: 6, time: T0 + 4, data: { turn: 1, files: [{ path: '/a/INSTALL.md', description: '安装指引' }] } },
    { type: 'workspace/changes', seq: 7, time: T0 + 5, data: { turn: 1 } },
    { type: 'turn/end', seq: 8, time: T0 + 60000, data: { turn: 1 } },
  ]
  const changes = new Map([[7, {
    kind: 'changes' as const,
    total: 1, added: 1, deleted: 0,
    files: [{ path: 'a.ts', display: 'a.ts', added: 1, deleted: 0 }],
  }]])
  const { html } = exportSession({ events, preset: 'full', exportedAt: NOW, projectOptions: { changes } })
  const main = html.slice(html.indexOf('<main>'), html.indexOf('</main>'))

  const bodyAt = main.indexOf('BODY-TEXT')
  const cardAt = main.indexOf('class="dl-card"')
  const changesAt = main.indexOf('class="changes"')
  assert.ok(bodyAt > 0, '应有正文')
  assert.ok(cardAt > bodyAt, '交付卡片必须在正文之后')
  assert.ok(changesAt > bodyAt, '改动摘要必须在正文之后')

  // 都必须在 turn-flow 内部（而不是跑到折叠头前面）
  const flowAt = main.indexOf('<div class="turn-flow">')
  assert.ok(flowAt > 0, '应渲染 turn-flow')
  assert.ok(flowAt < bodyAt && flowAt < cardAt && flowAt < changesAt, '全部内容都该在 turn-flow 内')
})

// ---- 图片缩略图与放大 ---------------------------------------------------

const TINY_URI = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

function imageEvents() {
  return [
    { type: 'turn/start', seq: 1, time: T0, data: { turn: 1 } },
    { type: 'user/message', seq: 2, time: T0, data: { role: 'user', id: 'u1', source: { kind: 'user' }, content: [
      { type: 'text', text: '看这张图' },
      { type: 'image', attachment: { attachmentId: 'sha256:abc', mediaType: 'image/png', bytes: 5000, width: 848, height: 708, name: 'shot.png' } },
    ] } },
    { type: 'assistant/message', seq: 3, time: T0 + 1, data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '看到了' }] } } },
    { type: 'turn/end', seq: 4, time: T0 + 2000, data: { turn: 1 } },
  ]
}

const embedded = () => new Map([['sha256:abc', {
  thumb: TINY_URI, full: TINY_URI, width: 320, height: 267, thumbBytes: 5000, fullBytes: 5000, name: 'shot.png',
}]])

test('图片：内嵌后渲染缩略图与放大层', () => {
  const model = project(imageEvents(), { images: embedded() })
  const imgs = [...iterBlocks(model)].filter((b) => b.kind === 'images')
  assert.equal(imgs.length, 1, '应产出 images 块')
  assert.equal(imgs[0]?.kind === 'images' ? imgs[0].images.length : 0, 1)

  const { html } = exportSession({ events: imageEvents(), preset: 'full', exportedAt: NOW, projectOptions: { images: embedded() } })
  const main = html.slice(html.indexOf('<main>'), html.indexOf('</main>'))
  assert.ok(main.includes('class="img-thumb"'), '应渲染缩略图')
  assert.ok(main.includes(TINY_URI), '图片必须是内嵌 data URI（不能有外链）')
  assert.equal((html.match(/class="img-lightbox"/g) ?? []).length, 1, '每张图一个放大层')
  assert.ok(html.includes('href="#img-closed"'), '关闭链接应指向 #img-closed')
})

test('图片：拿不到内嵌数据时退回元信息卡片', () => {
  // 不传 images 映射：模拟 Host 取不到附件
  const { html } = exportSession({ events: imageEvents(), preset: 'full', exportedAt: NOW })
  const main = html.slice(html.indexOf('<main>'), html.indexOf('</main>'))
  assert.equal(main.includes('class="img-thumb"'), false, '没有数据就不该出缩略图')
  assert.ok(main.includes('IMG'), '应退回 IMG 元信息卡片')
})

test('图片：关掉「附件」开关后缩略图与字节一起消失', () => {
  // 图片是附件的一种 —— 界面上没有独立的图片开关（policy 把 images 收敛成 files）
  const { html } = exportSession({
    events: imageEvents(), preset: 'full', exportedAt: NOW,
    projectOptions: { images: embedded() },
    options: { include: { ...presetInclude('full'), files: false } },
  })
  const main = html.slice(html.indexOf('<main>'), html.indexOf('</main>'))
  assert.equal(main.includes('class="img-thumb"'), false, '关掉附件后不该有缩略图')
  // data URI 也不能出现（别名无关，锁到实际字节）
  assert.equal(main.includes('iVBORw0KGgo'), false, '关掉后不该内嵌任何图片字节')
})

test('图片：就算请求里硬塞 images:true，附件关了图片也不出现', () => {
  const { html } = exportSession({
    events: imageEvents(), preset: 'full', exportedAt: NOW,
    projectOptions: { images: embedded() },
    // 自相矛盾的组合：策略层负责收敛，测试锁住这个承诺
    options: { include: { ...presetInclude('full'), files: false, images: true } as never },
  })
  const main = html.slice(html.indexOf('<main>'), html.indexOf('</main>'))
  assert.equal(main.includes('class="img-thumb"'), false)
})

test('图片：真实用户上传结构（image 在前、text 在后）能渲染缩略图', () => {
  // 取自真实会话的 content 顺序：图片在前，文字在后
  const events = [
    { type: 'turn/start', seq: 1, time: T0, data: { turn: 1 } },
    { type: 'user/message', seq: 2, time: T0, data: { role: 'user', id: 'u1', source: { kind: 'user' }, content: [
      { type: 'image', attachment: {
        attachmentId: 'sha256:8d6077bb', mediaType: 'image/png', width: 1280, height: 1100, bytes: 124722, name: 'screenshot-export.png',
      } },
      { type: 'text', text: '这个图片内容是啥' },
    ] } },
    { type: 'assistant/message', seq: 3, time: T0 + 1, data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '是截图' }] } } },
    { type: 'turn/end', seq: 4, time: T0 + 2000, data: { turn: 1 } },
  ]
  const images = new Map([['sha256:8d6077bb', {
    thumb: TINY_URI, full: TINY_URI, width: 320, height: 275, thumbBytes: 12000, fullBytes: 124722, name: 'screenshot-export.png',
  }]])
  const { html } = exportSession({ events, preset: 'full', exportedAt: NOW, projectOptions: { images } })
  const main = html.slice(html.indexOf('<main>'), html.indexOf('</main>'))
  assert.ok(main.includes('class="img-thumb"'), '真实结构的用户图片必须渲染缩略图')
  assert.ok(main.includes('这个图片内容是啥'), '文字也要保留')
  assert.ok(main.includes('screenshot-export.png'), '放大层应带文件名')
})

test('交付卡片：图片文件内嵌成缩略图且可点开', () => {
  const events: Array<Record<string, unknown>> = [
    { type: 'turn/start', seq: 1, time: T0, data: { turn: 1 } },
    { type: 'user/message', seq: 2, time: T0, data: { role: 'user', id: 'u1', content: [{ type: 'text', text: '出个报告' }], source: { kind: 'user' } } },
    { type: 'assistant/message', seq: 3, time: T0 + 1, data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '好了' }] } } },
    { type: 'deliverables/presented', seq: 4, time: T0 + 2, data: { turn: 1, files: [
      { path: '/x/reports/DeepSearch-2026增长价值报告.png', description: '2026 五看增长价值报告（3200×1800 高清图）' },
      { path: '/x/reports/report.md', description: '文字版报告' },
    ] } },
    { type: 'turn/end', seq: 5, time: T0 + 60000, data: { turn: 1 } },
  ]
  const model = project(events)
  const blocks = [...iterBlocks(model)].filter((b) => b.kind === 'deliverables')
  assert.equal(blocks.length, 1)
  // 手工注入内嵌结果（真实环境由 Host 读盘产生）
  if (blocks[0]?.kind === 'deliverables') {
    blocks[0].files[0]!.image = { key: blocks[0].files[0]!.path, thumb: TINY_URI, full: TINY_URI, width: 320, height: 180, thumbBytes: 100 }
  }
  const out = renderHtml(model, {})
  const main = out.html.slice(out.html.indexOf('<main>'), out.html.indexOf('</main>'))
  assert.ok(main.includes('dl-card-image'), '图片交付应渲染成可点卡片')
  assert.ok(main.includes('dl-thumb'), '应显示缩略图')
  assert.ok(main.includes('DeepSearch-2026增长价值报告.png'), '文件名要在')
  assert.ok(main.includes('2026 五看增长价值报告'), '说明要在')
  // 非图片交付仍是普通卡片
  assert.ok(/class="dl-card" title="[^"]*report\.md"/.test(main), '非图片走普通卡片')
  // 放大层
  assert.ok((out.html.match(/class="img-lightbox"/g) ?? []).length >= 1, '图片交付也要能点开')
})

test('交付图片：经 policy 与 redact 后 image 字段不丢', () => {
  const events: Array<Record<string, unknown>> = [
    { type: 'turn/start', seq: 1, time: T0, data: { turn: 1 } },
    { type: 'user/message', seq: 2, time: T0, data: { role: 'user', id: 'u1', content: [{ type: 'text', text: '出报告' }], source: { kind: 'user' } } },
    { type: 'deliverables/presented', seq: 3, time: T0 + 1, data: { turn: 1, files: [
      { path: '/x/报告.png', description: '增长价值报告' },
    ] } },
    { type: 'turn/end', seq: 4, time: T0 + 60000, data: { turn: 1 } },
  ]
  const img = { key: '/x/报告.png', thumb: TINY_URI, full: TINY_URI, width: 320, height: 180, thumbBytes: 100 }
  // 完整链路：project 回填 → policy 裁剪 → redact → 渲染
  const { html } = exportSession({
    events, preset: 'full', exportedAt: NOW,
    projectOptions: { deliverableImages: new Map([['/x/报告.png', img]]) },
    redactOptions: { mode: 'mask', email: true, internalIp: true },
  })
  const main = html.slice(html.indexOf('<main>'), html.indexOf('</main>'))
  // redact 曾用逐字段重建 files，把 image 丢掉了
  assert.ok(main.includes('dl-card-image'), '交付图片卡片必须在 redact 后仍存在')
  assert.ok(main.includes('dl-thumb'), '缩略图必须在')
  assert.ok(main.includes(TINY_URI), '图片数据必须在')
})
