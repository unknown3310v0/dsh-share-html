/** 阶段二接线：Host 半的入口契约与传输层形状。 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import * as shareHtmlHost from '../lib/index.js'
import { CHANNEL, ENDPOINT_PREFIX, inject, name } from '../lib/index.js'
import { sampleEvents } from './fixtures.ts'

/** 造一个带 connection.rpc.intercept 的假 ctx，记录注册了什么。 */
function fakeCtx(events: unknown[] = sampleEvents()) {
  const registered: Array<{ channel: string; owned: (e: string) => boolean; handler: Function }> = []
  const disposers: Array<() => Promise<void>> = []
  return {
    ctx: {
      sessionQuery: {
        async readSession() {
          return { session: { id: 'session-abcdef123456' }, events }
        },
        async readTitle() {
          return { title: '接线测试' }
        },
      },
      connection: {
        rpc: {
          intercept(channel: string, owned: (e: string) => boolean, handler: Function) {
            registered.push({ channel, owned, handler })
            const d = async () => {}
            disposers.push(d)
            return d
          },
        },
      },
      effect(fn: () => unknown) {
        fn()
      },
      get(key: string) {
        return key === 'logger' ? { info() {} } : undefined
      },
    },
    registered,
    disposers,
  }
}

test('M8 Host 导出 name 与 inject', () => {
  assert.equal(name, 'dsh-share-html')
  assert.ok(inject.includes('sessionQuery'), 'sessionQuery 是硬依赖')
  assert.ok(inject.includes('connection'), 'connection 是传输通道')
  // webServer 不能进 inject：intercept 不需要它，加了会误导（rpc.handle 才需要）
  assert.ok(!inject.includes('webServer'))
})

test('M8 通道常量：走共享 /api，前缀独立', () => {
  assert.equal(CHANNEL, '/api')
  assert.equal(ENDPOINT_PREFIX, 'share-html/')
})

test('M8 apply 注册且只注册一次 intercept', () => {
  const { ctx, registered } = fakeCtx()
  shareHtmlHost.apply(ctx)
  assert.equal(registered.length, 1, '只应注册一个拦截器')
  assert.equal(registered[0]?.channel, '/api')
})

test('M8 前缀匹配只认自己的端点', () => {
  const { ctx, registered } = fakeCtx()
  shareHtmlHost.apply(ctx)
  const owned = registered[0]!.owned
  assert.equal(owned('share-html/render'), true)
  assert.equal(owned('share-html/capabilities'), true)
  assert.equal(owned('session/list'), false)
  assert.equal(owned('goals/create'), false)
  assert.equal(owned('share-htmlx/render'), false)
})

test('M8 成功的响应形状是 { ok: true, value }', async () => {
  const { ctx, registered } = fakeCtx()
  shareHtmlHost.apply(ctx)
  const handler = registered[0]!.handler
  const result = await handler('share-html/capabilities', null, new AbortController().signal, {})
  assert.equal(result.ok, true)
  assert.deepEqual(result.value.presets, ['conversation', 'process', 'full'])
})

test('M8 业务错误以 value.__error 返回，不占传输层 error', async () => {
  const { ctx, registered } = fakeCtx()
  shareHtmlHost.apply(ctx)
  const handler = registered[0]!.handler
  const result = await handler('share-html/render', { sessionId: '../x', preset: 'full' }, new AbortController().signal, {})
  assert.equal(result.ok, true, '非法入参属于业务错误，传输层仍算成功')
  assert.equal(result.value.__error, true)
  assert.equal(result.value.code, 'bad-session')
})

test('M8 未知方法走传输层 error', async () => {
  const { ctx, registered } = fakeCtx()
  shareHtmlHost.apply(ctx)
  const handler = registered[0]!.handler
  const result = await handler('share-html/nope', {}, new AbortController().signal, {})
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'unknown-method')
})

test('M8 render 真实产出 HTML（假 sessionQuery）', async () => {
  const { ctx, registered } = fakeCtx()
  shareHtmlHost.apply(ctx)
  const handler = registered[0]!.handler
  const result = await handler('share-html/render', { sessionId: 'session-abcdef123456', preset: 'process' }, new AbortController().signal, {})
  assert.equal(result.ok, true)
  const value = result.value
  assert.equal(value.__error, undefined)
  assert.ok(value.html.startsWith('<!DOCTYPE html>'))
  assert.equal(value.html.match(/<script/gi), null)
  assert.equal(value.html.match(/var\(--dsw-/g), null)
  assert.ok(value.stats.turns >= 1)
  assert.ok(value.filename.endsWith('.html'))
})

test('M8 handler 抛异常时转成传输层 error（不崩）', async () => {
  const { ctx, registered } = fakeCtx()
  // 让 readSession 抛错
  ctx.sessionQuery.readSession = async () => {
    throw new Error('boom')
  }
  shareHtmlHost.apply(ctx)
  const handler = registered[0]!.handler
  const result = await handler('share-html/render', { sessionId: 'session-abcdef123456', preset: 'full' }, new AbortController().signal, {})
  // renderForRequest 内部已 catch，返回 __error；这里验证不会抛到传输层
  assert.equal(result.ok, true)
  assert.equal(result.value.__error, true)
  assert.match(result.value.message, /boom/)
})
