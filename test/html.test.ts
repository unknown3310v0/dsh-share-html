/** M6：单文件 HTML 装配。对应 DESIGN 9 的验收标准。 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { project } from '../src/host/project.ts'
import { applySharePolicy, shareOptions } from '../src/host/policy.ts'
import { redact } from '../src/host/redact.ts'
import { exportSession } from '../src/host/index.ts'
import { formatBytes, formatDuration, formatTime, renderHtml, shareFilename, slugify } from '../src/host/html.ts'
import { TOKENS } from '../src/host/tokens.generated.ts'
import { sampleEvents, twoTurnEvents, T0 } from './fixtures.ts'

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
    events.push({ type: 'user/message', seq: ++seq, time: T0 + turn, data: { role: 'user', id: `u${turn}`, content: [{ type: 'text', text: `问题 ${turn}` }], source: { kind: 'user' } } })
    events.push({ type: 'assistant/message', seq: ++seq, time: T0 + turn, data: { turn, step: 1, message: { role: 'assistant', content: [{ type: 'reasoning', text: 'RLONG'.repeat(200) }, { type: 'text', text: '答案' }] } } })
  }
  const conv = exportSession({ events, preset: 'conversation', exportedAt: NOW }).html
  const full = exportSession({ events, preset: 'full', exportedAt: NOW }).html
  // 比值随结构微调会浮动（工具组壳也占字节），断言"显著更小"而不是钉死 3 倍
  assert.ok(conv.length * 2 < full.length, `conversation(${conv.length}) 应显著小于 full(${full.length})`)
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

test('模型名渲染在轮次头里，不在正文末尾', () => {
  const { html } = exportSession({ events: eventsWithModel(1), preset: 'full', exportedAt: NOW })
  const head = html.indexOf('<span class="msg-model">deepseek-v4.1-flash</span>')
  const body = html.indexOf('第 1 步')
  assert.ok(head > 0, '轮次头应渲染模型名')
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

test('modelMeta 关闭时轮次头里不出现模型名', () => {
  for (const preset of ['conversation', 'process'] as const) {
    const { html } = exportSession({ events: eventsWithModel(1), preset, exportedAt: NOW })
    assert.equal(html.match(/deepseek-v4\.1-flash/), null, `${preset} 档不应出现模型名`)
  }
})

// ---------------------------------------------------------------------------
// 轮次头：已完成 + 用时（对齐 DSH 原会话）
// ---------------------------------------------------------------------------

/** 造一轮带 turn/end 的事件。 */
function eventsWithTurnEnd(durationMs: number, reason = 'completed') {
  return [
    { type: 'user/message', seq: 1, time: T0, data: { role: 'user', id: 'u1', content: [{ type: 'text', text: '问题' }], source: { kind: 'user' } } },
    { type: 'assistant/message', seq: 2, time: T0 + 100, data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '回答' }] } } },
    { type: 'turn/end', seq: 3, time: T0 + durationMs, data: { turn: 1, reason: { kind: reason } } },
  ]
}

test('轮次头显示「已完成，用时 X分Y秒」', () => {
  // 9 分 52 秒 = 592000ms
  const { html } = exportSession({ events: eventsWithTurnEnd(592_000), preset: 'conversation', exportedAt: NOW })
  assert.match(html, /已完成/)
  assert.match(html, /用时 9分52秒/)
})

test('轮次头是可折叠的 details，且默认展开', () => {
  const { html } = exportSession({ events: eventsWithTurnEnd(592_000), preset: 'conversation', exportedAt: NOW })
  assert.match(html, /<details class="turn" open>/, '轮次应为 details 且默认展开')
  assert.match(html, /<summary class="turn-head">/, '头部应为 summary，才能点击折叠')
})

test('没有 turn/end 时不显示耗时，也不留空头', () => {
  const events = [
    { type: 'user/message', seq: 1, time: T0, data: { role: 'user', id: 'u1', content: [{ type: 'text', text: '问题' }], source: { kind: 'user' } } },
    { type: 'assistant/message', seq: 2, time: T0 + 100, data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '回答' }] } } },
  ]
  const { html } = exportSession({ events, preset: 'conversation', exportedAt: NOW })
  // 只看 <main> 里的真实内容：CSS 注释里也写着「用时」，不能拿整份文件做匹配
  const body = html.slice(html.indexOf('<main'), html.indexOf('</main>'))
  assert.equal(body.match(/用时/), null, '不该凭空造一个耗时')
  assert.equal(body.match(/class="turn-head"/), null, '没有可显示的头就不该渲染轮次头')
})

test('非 completed 的状态如实显示', () => {
  const { html } = exportSession({ events: eventsWithTurnEnd(1000, 'aborted'), preset: 'conversation', exportedAt: NOW })
  assert.match(html, /已中止/)
})

test('formatDuration 的边界', () => {
  assert.equal(formatDuration(0), '不足1秒')
  assert.equal(formatDuration(999), '不足1秒')
  assert.equal(formatDuration(1000), '1秒')
  assert.equal(formatDuration(59_000), '59秒')
  assert.equal(formatDuration(60_000), '1分0秒')
  assert.equal(formatDuration(592_000), '9分52秒')
  assert.equal(formatDuration(3_600_000), '1小时0分0秒')
  assert.equal(formatDuration(3_661_000), '1小时1分1秒')
})

// ---------------------------------------------------------------------------
// 一轮之内的层次：过程收进折叠，最终回答直接可见
// ---------------------------------------------------------------------------

/** 造一轮含多步（每步一段说明 + 一个工具调用）再加一条最终回答。 */
function eventsWithSteps(steps: number) {
  const events: any[] = [
    { type: 'user/message', seq: 1, time: T0, data: { role: 'user', id: 'u1', content: [{ type: 'text', text: '问题' }], source: { kind: 'user' } } },
  ]
  let seq = 2
  for (let i = 0; i < steps; i++) {
    events.push({
      type: 'assistant/message', seq: seq++, time: T0 + 10 * (i + 1),
      data: { turn: 1, step: i + 1, message: { role: 'assistant', content: [{ type: 'text', text: `中间第${i + 1}步` }] } },
    })
    events.push({
      type: 'tool/call', seq: seq++, time: T0 + 10 * (i + 1) + 1,
      data: { turn: 1, step: i + 1, callId: `c${i}`, name: 'bash', arguments: '{"command":"ls"}' },
    })
    events.push({
      type: 'tool/result', seq: seq++, time: T0 + 10 * (i + 1) + 2,
      data: { turn: 1, step: i + 1, message: { role: 'tool', source: { kind: 'tool', callId: `c${i}` }, toolCallId: `c${i}`, content: [{ type: 'text', text: `输出${i}` }] } },
    })
  }
  events.push({
    type: 'assistant/message', seq: seq++, time: T0 + 9999,
    data: { turn: 1, step: steps + 1, message: { role: 'assistant', content: [{ type: 'text', text: '这是最终回答' }] } },
  })
  events.push({ type: 'turn/end', seq: seq++, time: T0 + 10000, data: { turn: 1, reason: { kind: 'completed' } } })
  return events
}

test('助手回复永不被折叠，工具调用各自可折叠', () => {
  const { html } = exportSession({ events: eventsWithSteps(3), preset: 'process', exportedAt: NOW })
  const body = html.slice(html.indexOf('<main'), html.indexOf('</main>'))

  // 正文必须直接可见：不能出现在「收起状态」的 details 里。
  // 轮次头是 <details class="turn" open>，包着正文是对的；工具组才是收起的。
  for (const text of ['中间第1步', '中间第2步', '中间第3步', '这是最终回答']) {
    const at = body.indexOf(text)
    assert.ok(at > 0, `应包含「${text}」`)
    const before = body.slice(0, at)
    // 未闭合的 details 里，是否有一个不带 open 的（= 收起的）
    const stack: string[] = []
    for (const m of before.matchAll(/<details([^>]*)>|<\/details>/g)) {
      if (m[0] === '</details>') stack.pop()
      else stack.push(m[1]!.includes('open') ? 'open' : 'closed')
    }
    assert.equal(stack.includes('closed'), false, `「${text}」被折进了收起的 details 里`)
  }

  // 工具聚合成「调用 N 次工具」。这里每个步骤只有一次调用、
  // 且步骤之间夹着正文，所以是三个独立的组而不是一个「调用 3 次」——
  // 聚合只发生在同一段连续的工具调用上。
  const labels = [...body.matchAll(/调用 (\d+) 次工具/g)].map((m) => m[1])
  assert.deepEqual(labels, ['1', '1', '1'], '每次调用各成一组')
  assert.equal((body.match(/<details class="tool-group"/g) ?? []).length, 3)
})

test('工具组默认收起，正文默认可见', () => {
  const { html } = exportSession({ events: eventsWithSteps(2), preset: 'process', exportedAt: NOW })
  // 工具组不带 open：默认收起
  assert.match(html, /<details class="tool-group" data-kind="tool-group">/, '工具组默认应收起')
  // 轮次头带 open：默认展开，读者一进来就看到内容
  assert.match(html, /<details class="turn" open>/, '轮次头默认应展开')
})

test('一轮只有一条消息时不额外套过程块', () => {
  const events = [
    { type: 'user/message', seq: 1, time: T0, data: { role: 'user', id: 'u1', content: [{ type: 'text', text: '问题' }], source: { kind: 'user' } } },
    { type: 'assistant/message', seq: 2, time: T0 + 10, data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '唯一回答' }] } } },
    { type: 'turn/end', seq: 3, time: T0 + 1000, data: { turn: 1, reason: { kind: 'completed' } } },
  ]
  const { html } = exportSession({ events, preset: 'process', exportedAt: NOW })
  assert.equal(html.match(/data-kind="steps"/), null, '单条消息不该有过程块')
  assert.ok(html.includes('唯一回答'), '回答应可见')
})

test('多轮之间不互相折叠：每轮各自一个 turn', () => {
  const T = T0
  const events = [
    { type: 'user/message', seq: 1, time: T, data: { role: 'user', id: 'u1', content: [{ type: 'text', text: '第一问' }], source: { kind: 'user' } } },
    { type: 'assistant/message', seq: 2, time: T + 10, data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '中间1' }] } } },
    { type: 'assistant/message', seq: 3, time: T + 20, data: { turn: 1, step: 2, message: { role: 'assistant', content: [{ type: 'text', text: '第一答' }] } } },
    { type: 'turn/end', seq: 4, time: T + 1000, data: { turn: 1, reason: { kind: 'completed' } } },
    { type: 'user/message', seq: 5, time: T + 2000, data: { role: 'user', id: 'u2', content: [{ type: 'text', text: '第二问' }], source: { kind: 'user' } } },
    { type: 'assistant/message', seq: 6, time: T + 2010, data: { turn: 2, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '第二答' }] } } },
    { type: 'turn/end', seq: 7, time: T + 3000, data: { turn: 2, reason: { kind: 'completed' } } },
  ]
  const { html } = exportSession({ events, preset: 'conversation', exportedAt: NOW })
  const body = html.slice(html.indexOf('<main'), html.indexOf('</main>'))

  // 两轮各有一个 turn 折叠
  assert.equal((body.match(/<details class="turn" open>/g) ?? []).length, 2, '两轮应各有自己的 turn')

  // 关键：第一个 turn 里不能出现第二轮的内容。
  // 用 </article> 切，不能用 </details>：其中还有过程块自己的 details。
  const firstStart = body.indexOf('<details class="turn" open>')
  const firstEnd = body.indexOf('</article>', firstStart)
  const firstTurn = body.slice(firstStart, firstEnd)
  assert.ok(firstTurn.includes('第一答'), '第一轮应含自己的回答')
  assert.equal(firstTurn.includes('第二问'), false, '第一轮不该吞掉第二轮的提问')
  assert.equal(firstTurn.includes('第二答'), false, '第一轮不该吞掉第二轮的回答')
})
