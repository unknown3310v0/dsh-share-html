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
  // 摘要**不是**截断出来的半截正文：不带 truncated 标记，
  // 否则渲染层会打出「内容已按所选粒度截断」，读者会以为结果被意外剪断。
  assert.notEqual(tool.truncated, true, '摘要不该被标成「已截断」')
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

// ---------------------------------------------------------------------------
// 开关语义（界面五行承诺的逐条实现，见 policy.ts 顶部表格）
// ---------------------------------------------------------------------------

/** 取出所有工具块。 */
function tools(model: SessionModel) {
  return [...allBlocks(model)].filter((b): b is Extract<Block, { kind: 'tool' }> => b.kind === 'tool')
}

test('开关：工具结果关掉时是「一行摘要」，不是正文也不是截断提示', () => {
  const withBody = [...allBlocks(project(sampleEvents(), {}))]
    .filter((b) => b.kind === 'tool')
    .map((b) => (b.kind === 'tool' ? b.result ?? '' : ''))[0] ?? ''
  for (const preset of ['process', 'full'] as const) {
    const model = project(sampleEvents(), {})
    const options = shareOptions(preset)
    options.include.toolResults = false
    const prunedModel = applySharePolicy(model, options).model
    const tool = tools(prunedModel)[0]
    assert.ok(tool?.result !== undefined)
    assert.ok(tool.result.length < 120, `${preset} 档关掉工具结果后应是一行摘要`)
    assert.notEqual(tool.result, withBody, `${preset} 档不该原样保留正文`)
    assert.notEqual(tool.truncated, true, `${preset} 档摘要不该被标成截断`)
  }
})

test('开关：完整档关掉工具结果，正文必须真的消失（不再静默无效）', () => {
  const full = pruned('full')
  const withBody = tools(full)[0]?.result ?? ''
  assert.ok(withBody.length > 0)

  const model = project(sampleEvents(), {})
  const options = shareOptions('full')
  options.include.toolResults = false
  const out = applySharePolicy(model, options).model
  const tool = tools(out)[0]
  assert.ok(tool !== undefined, '工具卡片本身还在')
  assert.notEqual(tool.result, withBody, '结果正文不该原样保留')
  assert.match(tool.result ?? '', /共 \d+ 行/, '应换成一行摘要')
})

test('开关：关掉工具调用时整组工具都不进模型（不留「无卡片的结果」）', () => {
  const model = project(sampleEvents(), {})
  const options = shareOptions('full')
  options.include.toolCalls = false
  const out = applySharePolicy(model, options)
  assert.equal(tools(out.model).length, 0)
  assert.ok((out.stats.blocksDropped.tool ?? 0) > 0, '被丢掉的工具块要计入统计')
})

test('开关：关掉附件时图片一起消失（图片是附件的一种）', () => {
  const include = shareOptions('full', { include: { files: false } }).include
  assert.equal(include.images, false, 'images 必须跟着 files 归零')
  const include2 = shareOptions('full', { include: { files: true } }).include
  assert.equal(include2.images, true)
})

test('开关：images 不能单独打开 —— 请求里「关附件开图片」会被收敛成 False', () => {
  const include = shareOptions('full', { include: { files: false, images: true } }).include
  assert.equal(include.images, false, '自相矛盾的组合必须收敛，而不是原样透传')
})

test('开关：模型信息连耗时一起关（modelDuration 跟随 modelMeta）', () => {
  const off = shareOptions('full', { include: { modelMeta: false } }).include
  assert.equal(off.modelDuration, false, '关掉模型信息后不该还留着一个耗时')
  const on = shareOptions('full').include
  assert.equal(on.modelDuration, true)
  // 反向也不行：不能只关耗时而保留模型名
  assert.equal(shareOptions('full', { include: { modelDuration: false } }).include.modelDuration, true)
})

test('开关：对话档的「只留最终答案」是档位语义，覆盖不掉', () => {
  assert.equal(shareOptions('conversation', { include: { finalAnswerOnly: false } }).include.finalAnswerOnly, true)
  // 过程档 / 完整档可以自由打开
  assert.equal(shareOptions('process', { include: { finalAnswerOnly: true } }).include.finalAnswerOnly, true)
  assert.equal(shareOptions('full').include.finalAnswerOnly, false)
})

test('开关：foldProcess 可以单独覆盖，且与 modelMeta 正交', () => {
  assert.equal(shareOptions('process', { include: { foldProcess: true } }).include.foldProcess, true)
  const noMeta = shareOptions('full', { include: { modelMeta: false } }).include
  assert.equal(noMeta.foldProcess, true, '关掉模型信息不该连折叠头一起关掉')
})

test('开关：对话档里打开思考/工具，过程行必须真的出现在正文里', () => {
  const model = project(sampleEvents(), {})

  const off = applySharePolicy(model, shareOptions('conversation')).model
  assert.equal([...allBlocks(off)].some((b) => b.kind === 'reasoning'), false)
  assert.equal([...allBlocks(off)].some((b) => b.kind === 'tool'), false)

  for (const [key, kind] of [['reasoning', 'reasoning'], ['toolCalls', 'tool']] as const) {
    const on = applySharePolicy(model, shareOptions('conversation', { include: { ...presetInclude('conversation'), [key]: true } })).model
    assert.ok([...allBlocks(on)].some((b) => b.kind === kind), `对话档打开 ${key} 后模型里必须有 ${kind} 块`)
  }
})

test('开关：只开工具结果不开工具调用时，没有工具块可挂结果', () => {
  const model = project(sampleEvents(), {})
  const out = applySharePolicy(model, shareOptions('conversation', { include: { ...presetInclude('conversation'), toolResults: true } })).model
  assert.equal([...allBlocks(out)].some((b) => b.kind === 'tool'), false)
})
