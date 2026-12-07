/** M8：RPC 契约校验 —— DESIGN 验收要求「严格 schema，非法入参被拒」。 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  ContractError,
  MAX_ARG_CHARS,
  MAX_TURNS,
  errorResponse,
  parseCapabilitiesRequest,
  parseRenderRequest,
} from '../src/host/contract.ts'

const OK = { sessionId: 'session-792b2f36-bf84-41ee', preset: 'conversation' }

test('M8 合法请求被接受', () => {
  const req = parseRenderRequest(OK)
  assert.equal(req.sessionId, OK.sessionId)
  assert.equal(req.preset, 'conversation')
})

test('M8 三档预设都被接受', () => {
  for (const preset of ['conversation', 'process', 'full'] as const) {
    assert.equal(parseRenderRequest({ ...OK, preset }).preset, preset)
  }
})

test('M8 拒绝未知预设', () => {
  assert.throws(() => parseRenderRequest({ ...OK, preset: 'everything' }), ContractError)
  assert.throws(() => parseRenderRequest({ ...OK, preset: 'FULL' }), ContractError)
  assert.throws(() => parseRenderRequest({ ...OK, preset: 42 }), ContractError)
})

test('M8 拒绝缺失 sessionId', () => {
  assert.throws(() => parseRenderRequest({ preset: 'full' }), /sessionId/)
  assert.throws(() => parseRenderRequest({ ...OK, sessionId: '' }), /sessionId/)
  assert.throws(() => parseRenderRequest({ ...OK, sessionId: '   ' }), /sessionId/)
})

test('M8 拒绝路径穿越与畸形 sessionId', () => {
  for (const bad of ['../../etc/passwd', 'session-abc/../../x', 'a b', 'a\u0000b', 'x'.repeat(200)]) {
    assert.throws(() => parseRenderRequest({ ...OK, sessionId: bad }), ContractError, `应拒绝 ${JSON.stringify(bad)}`)
  }
})

test('M8 拒绝未知字段（含 fileBytes 这类硬约束）', () => {
  assert.throws(() => parseRenderRequest({ ...OK, secret: 1 }), /不接受字段/)
  assert.throws(() => parseRenderRequest({ ...OK, include: { fileBytes: true } }), /fileBytes/)
})

test('M8 include 接受 foldProcess / finalAnswerOnly（与策略层的键一致）', () => {
  const req = parseRenderRequest({ ...OK, include: { foldProcess: true, finalAnswerOnly: true } })
  assert.deepEqual(req.include, { foldProcess: true, finalAnswerOnly: true })
  assert.throws(() => parseRenderRequest({ ...OK, include: { foldProcess: 'yes' } }), /布尔值/)
})

test('M8 「关附件开图片」这种自相矛盾的组合被收敛成 False', () => {
  const req = parseRenderRequest({ ...OK, include: { files: false, images: true } })
  assert.equal(req.include?.images, false, '图片是附件的一种，不能脱离附件单独存在')
  // 附件开着时照常接受
  const ok = parseRenderRequest({ ...OK, include: { files: true, images: true } })
  assert.equal(ok.include?.images, true)
})

test('M8 include 逐项类型校验', () => {
  const req = parseRenderRequest({ ...OK, include: { reasoning: true, toolResults: false } })
  assert.deepEqual(req.include, { reasoning: true, toolResults: false })
  assert.throws(() => parseRenderRequest({ ...OK, include: { reasoning: 'yes' } }), /布尔值/)
  assert.throws(() => parseRenderRequest({ ...OK, include: { toolArgumentChars: -1 } }), /0\.\./)
  assert.throws(() => parseRenderRequest({ ...OK, include: { toolArgumentChars: 1.5 } }), /整数/)
  assert.throws(() => parseRenderRequest({ ...OK, include: { toolResultChars: MAX_ARG_CHARS + 1 } }), /整数/)
})

test('M8 turns 校验：整数、去重、升序', () => {
  assert.deepEqual(parseRenderRequest({ ...OK, turns: [3, 1, 3, 2] }).turns, [1, 2, 3])
  assert.equal(parseRenderRequest({ ...OK, turns: null }).turns, null)
  assert.throws(() => parseRenderRequest({ ...OK, turns: [0] }), />= 1/)
  assert.throws(() => parseRenderRequest({ ...OK, turns: [-2] }), />= 1/)
  assert.throws(() => parseRenderRequest({ ...OK, turns: [1.5] }), /整数/)
  assert.throws(() => parseRenderRequest({ ...OK, turns: 'all' }), /整数数组/)
  assert.throws(() => parseRenderRequest({ ...OK, turns: Array.from({ length: MAX_TURNS + 1 }, (_, i) => i + 1) }), /最多/)
})

test('M8 redactMode 只接受两个档', () => {
  assert.equal(parseRenderRequest({ ...OK, redactMode: 'mask' }).redactMode, 'mask')
  assert.equal(parseRenderRequest({ ...OK, redactMode: 'mask-hash' }).redactMode, 'mask-hash')
  assert.throws(() => parseRenderRequest({ ...OK, redactMode: 'none' }), /mask/)
})

test('M8 非对象请求被拒', () => {
  for (const bad of [null, undefined, 42, 'x', []]) {
    assert.throws(() => parseRenderRequest(bad), ContractError)
  }
})

test('M8 capabilities 不接受任何参数', () => {
  assert.deepEqual(parseCapabilitiesRequest(undefined), {})
  assert.deepEqual(parseCapabilitiesRequest(null), {})
  assert.throws(() => parseCapabilitiesRequest({ anything: 1 }), /不接受参数/)
  assert.throws(() => parseCapabilitiesRequest('x'), ContractError)
})

test('M8 错误响应形状统一且可读', () => {
  let error: unknown
  try {
    parseRenderRequest({ ...OK, preset: 'nope' })
  } catch (e) {
    error = e
  }
  const response = errorResponse(error)
  assert.equal(response.__error, true)
  assert.equal(response.code, 'bad-preset')
  assert.ok(response.message.length > 0)

  const internal = errorResponse(new Error('boom'))
  assert.equal(internal.code, 'internal')
  assert.equal(internal.message, 'boom')
})

test('M8 非法请求不会进入业务逻辑（错误码可区分）', () => {
  const cases: Array<[unknown, string]> = [
    [{ ...OK, preset: 'x' }, 'bad-preset'],
    [{ ...OK, sessionId: '../x' }, 'bad-session'],
    [{ ...OK, extra: 1 }, 'unknown-field'],
    [{ ...OK, include: { x: 1 } }, 'unknown-field'],
    [{ ...OK, turns: [0] }, 'bad-turns'],
  ]
  for (const [input, code] of cases) {
    try {
      parseRenderRequest(input)
      assert.fail(`应拒绝 ${JSON.stringify(input)}`)
    } catch (e) {
      assert.equal((e as ContractError).code, code)
    }
  }
})
