/** M3：分享策略裁剪。核心断言是「三档严格递减」。 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { project } from '../src/host/project.ts'
import { applySharePolicy, clip, presetInclude, shareOptions, summarize, type Preset } from '../src/host/policy.ts'
import type { Block, SessionModel } from '../src/host/model.ts'
import { sampleEvents, twoTurnEvents, T0 } from './fixtures.ts'

/** 收集模型里所有块，转成可比较的签名列表。 */
function signatures(model: SessionModel): string[] {
  const out: string[] = []
  for (const turn of model.turns) {
    if (turn.user) for (const b of turn.user.blocks) out.push(sig(b))
    for (const msg of turn.assistants) for (const b of msg.blocks) out.push(sig(b))
  }
  return out
}

function sig(block: Block): string {
  switch (block.kind) {
    case 'text':
      return `text:${block.md}`
    case 'reasoning':
      return `reasoning:${block.text}`
    case 'retrieval':
      return `retrieval:${block.items.length}`
    case 'tool':
      return `tool:${block.name}:${block.result?.length ?? 0}`
    case 'research':
      return `research:${block.title}`
    case 'files':
      return `files:${block.files.map((f) => f.name).join(',')}`
  }
}

function pruned(preset: Preset, events = sampleEvents()): SessionModel {
  const model = project(events, {})
  return applySharePolicy(model, shareOptions(preset)).model
}

test('M3 三档内容严格递增：conversation ⊂ process ⊂ full（按块种类）', () => {
  const conv = new Set(signatures(pruned('conversation')).map(kindOf))
  const proc = new Set(signatures(pruned('process')).map(kindOf))
  const full = new Set(signatures(pruned('full')).map(kindOf))

  for (const k of conv) assert.ok(proc.has(k), `process 缺少 conversation 的 ${k}`)
  for (const k of proc) assert.ok(full.has(k), `full 缺少 process 的 ${k}`)
  assert.ok(full.size >= proc.size)
})

function kindOf(sig: string): string {
  return sig.split(':')[0] ?? sig
}

test('M3 conversation 档不含任何过程块', () => {
  const model = pruned('conversation')
  for (const s of signatures(model)) {
    const kind = kindOf(s)
    assert.ok(kind === 'text', `conversation 档出现了 ${kind}`)
  }
})

test('M3 process 档有过程块但没有工具结果全文', () => {
  const model = pruned('process')
  const kinds = new Set(signatures(model).map(kindOf))
  assert.ok(kinds.has('tool'))
  assert.ok(kinds.has('reasoning'))

  const tool = [...allBlocks(model)].find((b) => b.kind === 'tool')
  assert.ok(tool?.kind === 'tool')
  assert.ok(tool.result !== undefined, '摘要必须存在，让人知道有结果')
  assert.ok((tool.result?.length ?? 0) < 120, '过程档结果应被压成一行摘要')
  assert.equal(tool.truncated, true)
})

test('M3 full 档保留工具结果全文与模型标识', () => {
  const model = pruned('full')
  const tool = [...allBlocks(model)].find((b) => b.kind === 'tool')
  assert.ok(tool?.kind === 'tool')
  assert.ok((tool.result?.length ?? 0) > 20)
  const hasModel = model.turns.some((t) => t.assistants.some((m) => Boolean(m.model)))
  assert.equal(hasModel, true, 'full 档应带模型名')
})

test('M3 低档确实比高档短（字符数严格递增）', () => {
  const len = (m: SessionModel) => JSON.stringify(m).length
  const conv = len(pruned('conversation'))
  const proc = len(pruned('process'))
  const full = len(pruned('full'))
  assert.ok(conv < proc, `conversation(${conv}) 应短于 process(${proc})`)
  assert.ok(proc < full, `process(${proc}) 应短于 full(${full})`)
})

test('M3 conversation 档的块集合是 process 的子集（同文本内容）', () => {
  const convTexts = new Set(pruned('conversation').turns.flatMap(textsOf))
  const procTexts = new Set(pruned('process').turns.flatMap(textsOf))
  for (const t of convTexts) assert.ok(procTexts.has(t), `process 丢了 conversation 的正文：${t.slice(0, 40)}`)
})

function textsOf(turn: SessionModel['turns'][number]): string[] {
  const out: string[] = []
  const push = (b: Block) => {
    if (b.kind === 'text') out.push(b.md)
  }
  if (turn.user) turn.user.blocks.forEach(push)
  for (const m of turn.assistants) m.blocks.forEach(push)
  return out
}

test('M3 逐项开关可覆盖档位：关掉 toolCalls 后不出现工具块', () => {
  const model = project(sampleEvents(), {})
  const options = shareOptions('full')
  options.include.toolCalls = false
  const out = applySharePolicy(model, options).model
  for (const b of allBlocks(out)) assert.notEqual(b.kind, 'tool')
})

test('M3 turns 过滤只保留指定轮次', () => {
  const model = project(twoTurnEvents(), {})
  const options = shareOptions('conversation', { turns: [2] })
  const out = applySharePolicy(model, options)
  assert.equal(out.model.turns.length, 1)
  const texts = out.model.turns[0] ? textsOf(out.model.turns[0]) : []
  assert.deepEqual(texts, ['第二轮问题', '第二轮回答'])
  // 轮次序号被重排
  assert.equal(out.model.turns[0]?.index, 1)
})

test('M3 turns 为 null 表示全部', () => {
  const model = project(twoTurnEvents(), {})
  const out = applySharePolicy(model, shareOptions('conversation', { turns: null }))
  assert.equal(out.model.turns.length, 2)
})

test('M3 档位默认值：fileBytes 恒为 false', () => {
  for (const preset of ['conversation', 'process', 'full'] as const) {
    assert.equal(presetInclude(preset).fileBytes, false)
  }
  const opts = shareOptions('full', { include: { ...presetInclude('full'), fileBytes: true as never } })
  assert.equal(opts.include.fileBytes, false, 'fileBytes 不允许被打开')
})

test('M3 工具参数按 toolArgumentChars 截断', () => {
  const model = project(sampleEvents(), {})
  const options = shareOptions('full')
  options.include.toolArgumentChars = 10
  const out = applySharePolicy(model, options)
  const tool = [...allBlocks(out.model)].find((b) => b.kind === 'tool')
  assert.ok(tool?.kind === 'tool')
  if (tool.args) assert.ok(tool.args.length <= 10)
  assert.ok(out.stats.truncated >= 1)
})

test('M3 纯函数：不修改入参模型', () => {
  const model = project(sampleEvents(), {})
  const before = JSON.stringify(model)
  applySharePolicy(model, shareOptions('conversation'))
  assert.equal(JSON.stringify(model), before)
})

test('M3 统计：消息数与丢弃计数自洽', () => {
  const model = project(sampleEvents(), {})
  const res = applySharePolicy(model, shareOptions('conversation'))
  const total = model.turns.reduce((n, t) => n + (t.user ? 1 : 0) + t.assistants.length, 0)
  assert.equal(res.stats.messages + res.stats.messagesDropped, total)
})

test('M3 clip / summarize 边界', () => {
  assert.deepEqual(clip('abcdef', 0), { text: 'abcdef', truncated: false })
  assert.deepEqual(clip('abcdef', 3), { text: 'abc', truncated: true })
  assert.deepEqual(clip('abc', 3), { text: 'abc', truncated: false })
  assert.equal(summarize('a\nb\nc'), 'a（共 3 行 / 5 字符）')
  assert.equal(summarize('only'), 'only')
})

function* allBlocks(model: SessionModel): Generator<Block> {
  for (const turn of model.turns) {
    if (turn.user) yield* turn.user.blocks
    for (const m of turn.assistants) yield* m.blocks
  }
}

test('M3 时间戳常量未被误用', () => {
  assert.equal(typeof T0, 'number')
})
