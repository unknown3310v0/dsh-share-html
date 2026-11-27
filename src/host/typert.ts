/**
 * M8 — Typert Remote 描述符（手写版）。
 *
 * 背景：`@deepseek-ai/dsh-typert-generator` 不在发行包里，所以不能像内置插件那样
 * 生成 `lib/typert.host.js` / `lib/typert.remote-client.js`。
 * 好在 `createTypertRemoteInfo(spec, z)` 是公开 API，**手工构造同一份 spec** 即可：
 * Host 侧 `typert.remote.register(info)` + `@Remote` 标记的方法，
 * 网关在缺少 strict 定义时会退到 SRC 描述符（src-json 编码），Client 侧照常 `$mount`。
 *
 * 这里刻意用**最小的 Zod 校验**：真正的业务校验在 contract.ts 里（更严格、
 * 错误信息更可读），这层只负责"形状能过网关"。
 */

import { z } from 'zod'

export const PACKAGE_NAME = 'dsh-share-html'

/** 一个参数的描述符。 */
function param(name: string, schema: () => z.ZodType, jsonSchema: Record<string, unknown>, options: { acceptsUndefined?: boolean } = {}) {
  const make = () => schema()
  return {
    name,
    source: 'json' as const,
    ...(options.acceptsUndefined ? { acceptsUndefined: true as const } : {}),
    codec: {
      mode: 'strict' as const,
      typeSymbol: `${PACKAGE_NAME}#${name}`,
      create: make,
      jsonSchema,
    },
    strictCodec: {
      mode: 'strict' as const,
      typeSymbol: `${PACKAGE_NAME}#${name}:strict`,
      create: make,
      jsonSchema,
    },
  }
}

const JSON_VALUE = {} as Record<string, unknown> // z.json() 的 JSON Schema 由 zod 自己投影，这里给空对象

const capabilitiesParam = param('options', () => z.union([z.undefined(), z.json()]), JSON_VALUE, { acceptsUndefined: true })
const renderParam = param('request', () => z.json(), JSON_VALUE)

const includeSchema = {
  type: 'object',
  properties: {
    reasoning: { type: 'boolean' },
    retrieval: { type: 'boolean' },
    toolCalls: { type: 'boolean' },
    toolResults: { type: 'boolean' },
    toolArgumentChars: { type: 'integer', minimum: 0 },
    toolResultChars: { type: 'integer', minimum: 0 },
    files: { type: 'boolean' },
    deepResearch: { type: 'boolean' },
    modelMeta: { type: 'boolean' },
  },
  additionalProperties: false,
} as const

const requestSchema = {
  type: 'object',
  properties: {
    sessionId: { type: 'string', minLength: 1 },
    preset: { type: 'string', enum: ['conversation', 'process', 'full'] },
    turns: { type: ['array', 'null'], items: { type: 'integer', minimum: 1 } },
    include: includeSchema,
    redact: { type: 'boolean' },
    redactMode: { type: 'string', enum: ['mask', 'mask-hash'] },
    redactEmail: { type: 'boolean' },
    redactInternalIp: { type: 'boolean' },
  },
  required: ['sessionId', 'preset'],
  additionalProperties: false,
} as const

const errorSchema = {
  type: 'object',
  properties: { __error: { const: true }, code: { type: 'string' }, message: { type: 'string' } },
  required: ['__error', 'code', 'message'],
  additionalProperties: true,
} as const

/** 导出响应：HTML + 统计。故意宽松（additionalProperties:true），只锁关键字段。 */
const renderResultSchema = {
  oneOf: [
    {
      type: 'object',
      properties: {
        filename: { type: 'string' },
        html: { type: 'string' },
        stats: {
          type: 'object',
          properties: {
            turns: { type: 'integer' },
            messages: { type: 'integer' },
            toolCalls: { type: 'integer' },
            bytes: { type: 'integer' },
            elapsedMs: { type: 'number' },
          },
          required: ['turns', 'messages', 'toolCalls', 'bytes', 'elapsedMs'],
          additionalProperties: true,
        },
        warnings: { type: 'array', items: { type: 'string' } },
        redaction: {
          type: 'object',
          properties: {
            total: { type: 'integer' },
            mode: { type: 'string' },
            hits: { type: 'object', additionalProperties: { type: 'integer' } },
          },
          required: ['total', 'mode', 'hits'],
          additionalProperties: true,
        },
      },
      required: ['filename', 'html', 'stats', 'warnings', 'redaction'],
      additionalProperties: true,
    },
    errorSchema,
  ],
} as const

const capabilitiesResultSchema = {
  oneOf: [
    {
      type: 'object',
      properties: {
        version: { type: 'string' },
        presets: { type: 'array', items: { type: 'string' } },
        includeKeys: { type: 'array', items: { type: 'string' } },
        limits: {
          type: 'object',
          properties: { maxTurns: { type: 'integer' }, maxArgChars: { type: 'integer' } },
          required: ['maxTurns', 'maxArgChars'],
          additionalProperties: true,
        },
        fileBytes: { const: false },
      },
      required: ['version', 'presets', 'includeKeys', 'limits', 'fileBytes'],
      additionalProperties: true,
    },
    errorSchema,
  ],
} as const

/** 一条方法的 spec（`<namespace>/<method>` → 事实）。 */
function method(kind: 'capabilities' | 'render' | 'inspect', resultSchema: Record<string, unknown>) {
  const isCapabilities = kind === 'capabilities'
  return {
    service: 'shareHtml',
    description:
      kind === 'capabilities'
        ? 'Report the export presets, include switches and hard limits this plugin supports (no session data is read).'
        : kind === 'inspect'
          ? 'Prepare one export without returning the HTML: resolves the session, applies the share policy and reports the size. Use it to warn before a large render.'
          : 'Render one session into a single self-contained offline HTML file. The result carries the document, its stats and any warnings.',
    invocation: { kind: 'direct' as const },
    parameters: isCapabilities ? [capabilitiesParam] : [renderParam],
    result: {
      mode: 'strict' as const,
      typeSymbol: `${PACKAGE_NAME}#${kind}Result`,
      create: () => (isCapabilities ? z.json() : z.json()),
      layout: 'wire' as const,
      jsonSchema: resultSchema,
      description: kind === 'capabilities' ? 'supported capability facts.' : 'the rendered document or an error object.',
    },
    sourceLocation: { file: 'src/host/typert.ts', line: 1, column: 1 },
  }
}

/** 交给 `createTypertRemoteInfo` 的完整 spec。 */
export const REMOTE_SPEC = {
  package: PACKAGE_NAME,
  methods: {
    [`shareHtml/capabilities`]: method('capabilities', capabilitiesResultSchema as unknown as Record<string, unknown>),
    [`shareHtml/inspect`]: method('inspect', renderResultSchema as unknown as Record<string, unknown>),
    [`shareHtml/render`]: method('render', renderResultSchema as unknown as Record<string, unknown>),
  },
} as const

/** 仅用于测试：方法名清单。 */
export const REMOTE_METHODS = Object.keys(REMOTE_SPEC.methods)
