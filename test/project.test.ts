/** M1 + M2：模型定义与投影器。 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { project } from '../src/host/project.ts'
import { iterBlocks, iterMessages } from '../src/host/model.ts'
import { sampleEvents, twoTurnEvents, T0 } from './fixtures.ts'

test('M2 投影出基本结构：标题、轮次、消息角色', () => {
  const model = project(sampleEvents(), { exportedAt: T0 })
  assert.equal(model.title, '导出插件设计讨论')
  assert.equal(model.turns.length, 1)
  assert.equal(model.turns[0]?.index, 1)
  assert.equal(model.turns[0]?.user?.role, 'user')
  assert.ok((model.turns[0]?.assistants.length ?? 0) >= 1)
  assert.equal(model.exportedAt, T0)
})

test('M2 硬约束：system 消息与注入上下文都不进模型', () => {
  const model = project(sampleEvents(), {})
  const allText = [...iterBlocks(model)]
    .map((b) => ('md' in b ? b.md : 'text' in b ? b.text : 'result' in b ? (b.result ?? '') : ''))
    .join('\n')

  assert.ok(!allText.includes('SYSTEM SECRET PROMPT'), 'system 消息泄漏')
  assert.ok(!allText.includes('INJECTED RUNTIME CONTEXT'), '注入上下文泄漏')
  // 全模型不应出现 system / developer 角色
  for (const msg of iterMessages(model)) {
    assert.ok(msg.role === 'user' || msg.role === 'assistant', `意外角色 ${msg.role}`)
  }
  assert.equal(model.dropped.systemMessages, 1)
  assert.equal(model.dropped.injectedUserContext, 1)
})

test('M2 一律拒绝非 user 来源的 user 角色消息', () => {
  const kinds = [
    'runtime-context', 'skill-catalog', 'agent-instructions', 'tool-jobs',
    'time-context', 'working-directory', 'liangshen-tool-catalog', 'subagent-settled',
  ]
  const events = kinds.map((kind, i) => ({
    type: 'user/message',
    seq: i + 1,
    time: T0,
    data: { role: 'user', id: `x${i}`, content: [{ type: 'text', text: `LEAK-${kind}` }], source: { kind } },
  }))
  const model = project(events, {})
  assert.equal(model.turns.length, 0, '注入上下文不应产生轮次')
  assert.equal(model.dropped.injectedUserContext, kinds.length)
})

test('M2 没有 source.kind 的 user 消息也按注入处理', () => {
  const model = project(
    [{ type: 'user/message', seq: 1, time: T0, data: { role: 'user', content: [{ type: 'text', text: 'no kind' }] } }],
    {},
  )
  assert.equal(model.turns.length, 0)
  assert.equal(model.dropped.injectedUserContext, 1)
})

test('M2 思考过程与工具调用分别投影成块', () => {
  const model = project(sampleEvents(), {})
  const blocks = [...iterBlocks(model)]
  const reasoning = blocks.filter((b) => b.kind === 'reasoning')
  const tools = blocks.filter((b) => b.kind === 'tool')
  assert.equal(reasoning.length, 1)
  assert.ok(reasoning[0]?.kind === 'reasoning' && reasoning[0].text.startsWith('THINKING'))
  assert.equal(tools.length, 1)
  const tool = tools[0]
  assert.ok(tool?.kind === 'tool')
  assert.equal(tool.name, 'read')
  assert.equal(tool.status, 'ok')
  assert.ok(tool.result?.includes('apiKey'), '工具结果应回填')
  assert.deepEqual(tool.argsFields, [{ key: 'file_path', value: '/home/alice/proj/config.yaml' }])
})

test('M2 工具结果按 callId 配对，孤立结果被丢弃', () => {
  const events = [
    ...twoTurnEvents(),
    {
      type: 'tool/result', seq: 99, time: T0 + 99,
      data: { turn: 2, step: 1, message: { role: 'tool', toolCallId: 'orphan', content: [{ type: 'text', text: 'ORPHAN RESULT' }] } },
    },
  ]
  const model = project(events, {})
  const text = [...iterBlocks(model)]
    .map((b) => ('result' in b ? (b.result ?? '') : ''))
    .join('\n')
  assert.ok(!text.includes('ORPHAN RESULT'))
})

test('M2 工具失败状态被记录', () => {
  const events = [
    { type: 'user/message', seq: 1, time: T0, data: { role: 'user', id: 'u1', content: [{ type: 'text', text: 'q' }], source: { kind: 'user' } } },
    { type: 'tool/call', seq: 2, time: T0 + 1, data: { turn: 1, step: 1, callId: 'c1', name: 'bash', arguments: '{"command":"false"}' } },
    {
      type: 'tool/result', seq: 3, time: T0 + 2,
      data: { turn: 1, step: 1, message: { role: 'tool', toolCallId: 'c1', isError: true, content: [{ type: 'text', text: 'boom' }] } },
    },
  ]
  const model = project(events, {})
  const tool = [...iterBlocks(model)].find((b) => b.kind === 'tool')
  assert.ok(tool?.kind === 'tool')
  assert.equal(tool.status, 'error')
})

test('M2 附件只留元信息，不含字节', () => {
  const model = project(sampleEvents(), {})
  const files = [...iterBlocks(model)].find((b) => b.kind === 'files')
  assert.ok(files?.kind === 'files')
  assert.equal(files.files.length, 1)
  const f = files.files[0]
  assert.equal(f?.name, '/home/alice/proj/config.yaml')
  assert.equal(f?.bytes, 2048)
  assert.equal(f?.type, 'YAML')
  // 硬约束：模型里不允许出现任何字节字段
  const shape = JSON.stringify(model)
  assert.ok(!shape.includes('"data":"'), '不应内嵌文件字节')
})

test('M2 图片附件计入 attachmentBytes 且不内嵌', () => {
  const events = [
    {
      type: 'user/message', seq: 1, time: T0,
      data: {
        role: 'user', id: 'u1',
        content: [{ type: 'text', text: '看图' }, { type: 'image', name: 'shot.png', data: 'BASE64DATA' }],
        source: { kind: 'user' },
      },
    },
  ]
  const model = project(events, {})
  assert.equal(model.dropped.attachmentBytes, 1)
  assert.ok(!JSON.stringify(model).includes('BASE64DATA'))
})

// 真实 DSH 会话里 name/bytes 嵌在 `attachment` 里，不在 part 顶层。
// 旧代码只读 p.name，把所有用户上传文件都判成「无文件名」而静默丢弃卡片。
test('M2 用户文件附件用真实嵌套结构也能出卡片', () => {
  const events = [
    {
      type: 'user/message', seq: 1, time: T0,
      data: {
        role: 'user', id: 'u1',
        content: [
          { type: 'text', text: '看下这份文档' },
          {
            type: 'file',
            attachment: {
              attachmentId: 'att-abc123',
              name: '/home/alice/季度复盘.xlsx',
              bytes: 48192,
            },
          },
        ],
        source: { kind: 'user' },
      },
    },
  ]
  const model = project(events, {})
  const files = [...iterBlocks(model)].find((b) => b.kind === 'files')
  assert.ok(files?.kind === 'files', '必须产生 files 块，而不是被静默丢弃')
  assert.equal(files.files.length, 1)
  const f = files.files[0]
  assert.equal(f?.name, '/home/alice/季度复盘.xlsx')
  assert.equal(f?.bytes, 48192)
  assert.equal(f?.type, 'XLSX')
  // 硬约束：agentId / attachmentId 等内部引用不出现在产物里无妨，但字节一定不能有
  assert.ok(!JSON.stringify(model).includes('BASE64'))
})

test('M2 图片附件用真实嵌套结构也能出卡片', () => {
  const events = [
    {
      type: 'user/message', seq: 1, time: T0,
      data: {
        role: 'user', id: 'u1',
        content: [
          {
            type: 'image',
            attachment: {
              attachmentId: 'att-img1',
              mediaType: 'image/png',
              bytes: 204800,
              width: 1280,
              height: 720,
              name: '设计稿.png',
            },
          },
        ],
        source: { kind: 'user' },
      },
    },
  ]
  const model = project(events, {})
  const files = [...iterBlocks(model)].find((b) => b.kind === 'files')
  assert.ok(files?.kind === 'files')
  assert.equal(files.files.length, 1)
  assert.equal(files.files[0]?.name, '设计稿.png')
  assert.equal(files.files[0]?.type, 'IMG')
  assert.equal(files.files[0]?.bytes, 204800)
  assert.equal(model.dropped.attachmentBytes, 1)
})

test('M2 轮次切分：user → 下一 user', () => {
  const model = project(twoTurnEvents(), {})
  assert.equal(model.turns.length, 2)
  assert.equal(model.turns[0]?.index, 1)
  assert.equal(model.turns[1]?.index, 2)
  const first = model.turns[0]?.user?.blocks[0]
  assert.ok(first?.kind === 'text' && first.md === '第一轮问题')
  assert.equal(model.turns[1]?.assistants.length, 1)
})

test('M2 空输入不抛异常，给出默认标题', () => {
  const model = project([], {})
  assert.equal(model.turns.length, 0)
  assert.equal(model.title, 'Untitled session')
})

test('M2 未知事件类型被忽略而不是抛错', () => {
  const model = project(
    [
      { type: 'brand/new/event', seq: 1, time: T0, data: { whatever: 1 } },
      { type: 'user/message', seq: 2, time: T0, data: { role: 'user', id: 'u', content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } } },
    ],
    {},
  )
  assert.equal(model.turns.length, 1)
})

test('M2 结果截断由 maxToolResultChars 控制并标记', () => {
  const long = 'x'.repeat(500)
  const events = [
    { type: 'user/message', seq: 1, time: T0, data: { role: 'user', id: 'u', content: [{ type: 'text', text: 'q' }], source: { kind: 'user' } } },
    { type: 'tool/call', seq: 2, time: T0 + 1, data: { turn: 1, step: 1, callId: 'c1', name: 'bash', arguments: '{}' } },
    { type: 'tool/result', seq: 3, time: T0 + 2, data: { turn: 1, step: 1, message: { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: long }] } } },
  ]
  const model = project(events, { maxToolResultChars: 100 })
  const tool = [...iterBlocks(model)].find((b) => b.kind === 'tool')
  assert.ok(tool?.kind === 'tool')
  assert.equal(tool.result?.length, 100)
  assert.equal(tool.truncated, true)
})

test('M2 纯函数：同输入同输出，且不修改入参', () => {
  const events = sampleEvents()
  const snapshot = JSON.stringify(events)
  const a = project(events, { exportedAt: T0 })
  const b = project(events, { exportedAt: T0 })
  assert.deepEqual(a, b)
  assert.equal(JSON.stringify(events), snapshot)
})

// ---- workspace/changes：本轮文件改动摘要 ------------------------------------

test('workspace/changes 摘要挂到对应轮次的助手消息上', () => {
  const events = [
    { type: 'user/message', seq: 1, time: T0, data: { role: 'user', id: 'u1', content: [{ type: 'text', text: '改一下' }], source: { kind: 'user' } } },
    { type: 'turn/start', seq: 2, time: T0 + 1, data: { turn: 1 } },
    { type: 'assistant/message', seq: 3, time: T0 + 2, data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '改好了' }] } } },
    { type: 'workspace/changes', seq: 4, time: T0 + 3, data: { turn: 1 } },
    { type: 'turn/end', seq: 5, time: T0 + 4, data: { turn: 1 } },
  ]
  const changes = new Map([[4, {
    kind: 'changes' as const,
    files: [{ path: 'a.ts', display: 'a.ts', added: 3, deleted: 1 }],
    total: 1,
    added: 3,
    deleted: 1,
  }]])
  const model = project(events, { changes })
  const block = [...iterBlocks(model)].find((b) => b.kind === 'changes')
  assert.ok(block?.kind === 'changes', '必须产出 changes 块')
  assert.equal(block.files.length, 1)
  assert.equal(block.added, 3)
  assert.equal(block.deleted, 1)
  // 必须挂在第 1 轮的助手消息上，而不是开一个新的伪用户轮
  assert.equal(model.turns.length, 1)
  assert.ok(model.turns[0]?.assistants.some((m) => m.blocks.some((b) => b.kind === 'changes')))
})

test('没有 changes 数据时整块不渲染（不伪造「未改动」）', () => {
  const events = [
    { type: 'user/message', seq: 1, time: T0, data: { role: 'user', id: 'u1', content: [{ type: 'text', text: 'q' }], source: { kind: 'user' } } },
    { type: 'workspace/changes', seq: 2, time: T0 + 1, data: { turn: 1 } },
  ]
  // 不传 changes：模拟 Host 重启后取不到内存里的摘要
  const model = project(events, {})
  assert.equal([...iterBlocks(model)].filter((b) => b.kind === 'changes').length, 0)
})
