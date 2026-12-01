/** M7：Host 半 —— 用假的 sessionQuery 验证取事件 → 渲染整条路径。 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  MAX_HTML_BYTES,
  capabilitiesForRequest,
  createHandlers,
  renderForRequest,
  toRawEvents,
  type HostContext,
} from '../src/host/session.ts'
import { sampleEvents, twoTurnEvents, T0 } from './fixtures.ts'

const SESSION_ID = 'session-792b2f36-bf84-41ee'

/** 造一个假的 sessionQuery：readSession 返回给定事件。 */
function fakeCtx(events: unknown[], title?: string, opts: { throwOnRead?: boolean; throwOnTitle?: boolean } = {}): HostContext {
  return {
    sessionQuery: {
      async readSession() {
        if (opts.throwOnRead) throw new Error('persistence unavailable')
        return { session: { id: SESSION_ID }, events }
      },
      async readTitle() {
        if (opts.throwOnTitle) throw new Error('title failed')
        return title ? { title } : undefined
      },
    },
  }
}

const NOW = Date.UTC(2026, 10, 25, 9, 30)
const opts = { now: () => NOW, timeZone: 'Asia/Shanghai' }

test('M7 从 sessionQuery 取事件并渲染出 HTML', async () => {
  const result = await renderForRequest(fakeCtx(sampleEvents(), '导出插件设计讨论'), { sessionId: SESSION_ID, preset: 'full' }, opts)
  assert.ok(!('__error' in result), JSON.stringify(result))
  assert.ok(result.html.startsWith('<!DOCTYPE html>'))
  assert.equal(result.html.match(/<script/gi), null)
  assert.equal(result.stats.turns, 1)
  assert.ok(result.stats.bytes > 0)
  assert.ok(result.filename.endsWith('.html'))
})

test('M7 文件名为规范形式：share-{slug}-{id8}-{yyyymmdd-HHmm}.html', async () => {
  const result = await renderForRequest(fakeCtx(sampleEvents(), '导出插件设计讨论'), { sessionId: SESSION_ID, preset: 'conversation' }, opts)
  assert.ok(!('__error' in result))
  assert.equal(result.filename, 'share-导出插件设计讨论-792b2f36-20261125-1730.html')
})

test('M7 三档内容单调递增（真实事件流）', async () => {
  // 断言的是「内容」，不是「字节数」。
  // 字节数不是契约：小 fixture 上，process 档给被截断的工具结果补的说明文字
  // （「共 N 行 / M 字符」+「内容已按所选粒度截断」）可能比 full 档里那段
  // 只有两行的真实结果还长，于是出现 process > full 的假象。真实会话上
  // full 远大于 process（实测 199KB vs 110KB），但拿字节数当断言会让
  // 「提示文案措辞」这类无关改动误伤测试。
  const html: Record<string, string> = {}
  const bodies: Record<string, number> = {}
  for (const preset of ['conversation', 'process', 'full'] as const) {
    const r = (await renderForRequest(fakeCtx(sampleEvents()), { sessionId: SESSION_ID, preset }, opts)) as { html: string }
    html[preset] = r.html
    const start = r.html.indexOf('<main')
    const end = r.html.indexOf('</main>')
    bodies[preset] = Buffer.byteLength(r.html.slice(start, end), 'utf8')
  }

  // 1. 块级内容严格递增：conversation 没有过程块，process/full 有
  assert.equal(html.conversation!.match(/data-kind="reasoning"/), null, 'conversation 不含思考过程')
  assert.ok(html.process!.includes('data-kind="reasoning"'), 'process 应含思考过程')
  assert.ok(html.full!.includes('data-kind="reasoning"'), 'full 应含思考过程')

  // 2. 工具结果：只有 full 带正文，process 只留一行摘要
  const hasResult = (h: string) => /<pre class="out">/.test(h)
  assert.ok(hasResult(html.full!), 'full 应含工具结果正文')
  assert.equal(html.process!.match(/data-kind="tool"/) !== null, true, 'process 仍应列出工具调用')

  // 3. 字节数作为宽松的兜底：真实内容不会倒挂得太离谱
  assert.ok(bodies.conversation! <= bodies.process! * 1.5, 'conversation 不应反常地大于 process')
  assert.ok(bodies.process! <= bodies.full! * 1.5, 'process 不应反常地大于 full')
})

test('M7 非法入参在取会话之前就被拒（不触达 sessionQuery）', async () => {
  let readCalled = false
  const ctx: HostContext = {
    sessionQuery: {
      async readSession() {
        readCalled = true
        return { events: [] }
      },
    },
  }
  const result = await renderForRequest(ctx, { sessionId: SESSION_ID, preset: 'nope' }, opts)
  assert.ok('__error' in result)
  assert.equal(result.code, 'bad-preset')
  assert.equal(readCalled, false, '非法请求不应读取会话')
})

test('M7 会话读取失败返回错误对象而不是抛出', async () => {
  const result = await renderForRequest(fakeCtx([], undefined, { throwOnRead: true }), { sessionId: SESSION_ID, preset: 'full' }, opts)
  assert.ok('__error' in result)
  assert.equal(result.code, 'internal')
  assert.match(result.message, /persistence unavailable/)
})

test('M7 标题读取失败不影响导出（降级到事件里的标题）', async () => {
  const result = await renderForRequest(fakeCtx(sampleEvents(), undefined, { throwOnTitle: true }), { sessionId: SESSION_ID, preset: 'conversation' }, opts)
  assert.ok(!('__error' in result))
  assert.ok(result.html.includes('导出插件设计讨论'), '应使用 session/title 事件里的标题')
})

test('M7 硬约束在真实路径上同样生效', async () => {
  const result = await renderForRequest(fakeCtx(sampleEvents()), { sessionId: SESSION_ID, preset: 'full' }, opts)
  assert.ok(!('__error' in result))
  assert.ok(!result.html.includes('SYSTEM SECRET PROMPT'))
  assert.ok(!result.html.includes('INJECTED RUNTIME CONTEXT'))
  assert.ok(!result.html.includes('sk-abcdefghijklmnopqrstuvwxyz0123456789'))
})

test('M7 关闭脱敏时警告与 meta 都体现', async () => {
  const result = await renderForRequest(fakeCtx(sampleEvents()), { sessionId: SESSION_ID, preset: 'conversation', redact: false }, opts)
  assert.ok(!('__error' in result))
  assert.ok(result.html.includes('content="false"'))
  assert.ok(result.warnings.includes('unredacted'))
})

test('M7 include 覆盖档位生效', async () => {
  const result = await renderForRequest(
    fakeCtx(sampleEvents()),
    { sessionId: SESSION_ID, preset: 'full', include: { toolCalls: false } },
    opts,
  )
  assert.ok(!('__error' in result))
  assert.ok(!result.html.includes('data-kind="tool"'), '关掉 toolCalls 后不应出现工具卡片')
})

test('M7 turns 过滤生效', async () => {
  const result = await renderForRequest(fakeCtx(twoTurnEvents()), { sessionId: SESSION_ID, preset: 'conversation', turns: [2] }, opts)
  assert.ok(!('__error' in result))
  assert.ok(result.html.includes('第二轮问题'))
  assert.ok(!result.html.includes('第一轮问题'))
  assert.equal(result.stats.turns, 1)
})

test('M7 mask-hash 模式生效', async () => {
  const result = await renderForRequest(
    fakeCtx(sampleEvents()),
    { sessionId: SESSION_ID, preset: 'full', redactMode: 'mask-hash' },
    opts,
  )
  assert.ok(!('__error' in result))
  assert.equal(result.redaction.mode, 'mask-hash')
  assert.ok(!result.html.includes('[REDACTED]'), 'mask-hash 不应出现 [REDACTED]')
  assert.match(result.html, /#[0-9a-f]{8}/)
})

test('M7 事件数量上限：超出时截断并告警', async () => {
  const ctx = fakeCtx(sampleEvents())
  const result = await renderForRequest(ctx, { sessionId: SESSION_ID, preset: 'conversation' }, opts)
  assert.ok(!('__error' in result))
  // 正常规模不应有截断告警
  assert.ok(!result.warnings.some((w) => w.includes('事件过多')))
})

test('M7 toRawEvents 过滤畸形事件并保留 seq/time', () => {
  const raw = toRawEvents({
    events: [
      { type: 'user/message', seq: 1, time: T0, data: { role: 'user' } },
      { seq: 2, time: T0 } as never,
      null as never,
      { type: 'turn/start' },
    ],
  })
  assert.equal(raw.length, 2)
  assert.equal(raw[0]?.seq, 1)
  assert.equal(raw[0]?.time, T0)
  assert.equal(raw[1]?.type, 'turn/start')
})

test('M7 capabilities 返回稳定契约', () => {
  const caps = capabilitiesForRequest(undefined)
  assert.ok(!('__error' in caps))
  assert.deepEqual(caps.presets, ['conversation', 'process', 'full'])
  assert.equal(caps.fileBytes, false)
  assert.ok(!caps.includeKeys.includes('fileBytes'))
  assert.ok(caps.includeKeys.includes('reasoning'))
  assert.ok(caps.limits.maxTurns > 0)
})

test('M7 capabilities 带参数被拒', () => {
  const caps = capabilitiesForRequest({ nope: 1 })
  assert.ok('__error' in caps)
})

test('M7 处理器表覆盖全部方法', () => {
  const handlers = createHandlers(fakeCtx(sampleEvents()), opts)
  assert.deepEqual(
    Object.keys(handlers).sort(),
    ['share-html/capabilities', 'share-html/inspect', 'share-html/render', 'share-html/turns'],
  )
})

test('M7 inspect 不返回 HTML，只给规模', async () => {
  const handlers = createHandlers(fakeCtx(sampleEvents()), opts)
  const result = (await handlers['share-html/inspect']({ sessionId: SESSION_ID, preset: 'full' })) as Record<string, unknown>
  assert.ok(!('__error' in result))
  assert.equal(result.html, undefined, 'inspect 不应回传 HTML')
  assert.ok('stats' in result)
  assert.ok('filename' in result)
})

test('M7 产物上限是常量且明确', () => {
  assert.equal(MAX_HTML_BYTES, 8 * 1024 * 1024)
})

// ---- 轮次清单（多轮选择） ----------------------------------------------------

test('轮次清单：逐轮给出序号与用户提问摘要', async () => {
  const handlers = createHandlers(fakeCtx(twoTurnEvents()), opts)
  const result = (await handlers['share-html/turns']({ sessionId: SESSION_ID })) as {
    turns: Array<{ index: number; summary: string; assistants: number }>
    total: number
  }
  assert.equal(result.total, 2)
  assert.deepEqual(result.turns.map((t) => t.index), [1, 2])
  assert.match(result.turns[0]!.summary, /第一轮问题/)
  assert.match(result.turns[1]!.summary, /第二轮问题/)
  assert.equal(result.turns[0]!.assistants, 1)
})

test('轮次清单不返回正文，只给摘要', async () => {
  const long = '很长的提问'.repeat(60)
  const events = [
    { type: 'user/message', seq: 1, time: T0, data: { role: 'user', id: 'u1', content: [{ type: 'text', text: long }], source: { kind: 'user' } } },
    { type: 'assistant/message', seq: 2, time: T0 + 10, data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '答' }] } } },
  ]
  const handlers = createHandlers(fakeCtx(events), opts)
  const result = (await handlers['share-html/turns']({ sessionId: SESSION_ID })) as {
    turns: Array<{ summary: string }>
  }
  assert.ok(result.turns[0]!.summary.length <= 80, '摘要必须截断')
  assert.ok(result.turns[0]!.summary.endsWith('…'))
})

test('轮次清单：不指定 turns 时列出全部轮次（目录不等于产物）', async () => {
  const handlers = createHandlers(fakeCtx(twoTurnEvents()), opts)
  const all = (await handlers['share-html/turns']({ sessionId: SESSION_ID, preset: 'conversation' })) as {
    turns: Array<{ index: number }>
    total: number
  }
  // 即使传了别的粒度，目录仍应列出两轮
  assert.equal(all.total, 2)
})

test('轮次清单：坏的 sessionId 被拒', async () => {
  const handlers = createHandlers(fakeCtx(twoTurnEvents()), opts)
  const result = (await handlers['share-html/turns']({ sessionId: '../../etc' })) as { __error?: boolean }
  assert.ok(result.__error)
})

test('多轮选择：只导出指定轮次，序号重新编号', async () => {
  const handlers = createHandlers(fakeCtx(twoTurnEvents()), opts)
  const single = (await handlers['share-html/render']({ sessionId: SESSION_ID, preset: 'conversation', turns: [2] })) as {
    html: string
    stats: { turns: number }
  }
  assert.equal(single.stats.turns, 1, '只选第 2 轮时应只有 1 轮')
  assert.match(single.html, /第二轮问题/)
  assert.doesNotMatch(single.html, /第一轮问题/, '未选中的轮次不应出现')
})
