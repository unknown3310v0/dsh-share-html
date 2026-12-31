/** 单测共用的事件样例。所有断言都基于这些固定输入，保证可复现。 */

import type { RawEvent } from '../src/host/events.ts'

export const T0 = 1_700_000_000_000

/** 一个最小但「什么都有」的事件流：1 轮，含思考、工具、检索、文件、注入上下文、system。 */
export function sampleEvents(): RawEvent[] {
  return [
    // 硬约束：system 必须被丢弃
    { type: 'system/message', seq: 1, time: T0, data: { turn: 1, step: 1, message: { role: 'system', content: [{ type: 'text', text: 'SYSTEM SECRET PROMPT' }] } } },
    { type: 'session/title', seq: 2, time: T0, data: { title: '导出插件设计讨论' } },
    { type: 'request/context', seq: 3, time: T0, data: { provider: 'p', model: 'deepseek-v4.1-flash' } },

    // 硬约束：注入上下文（source.kind !== user）必须被丢弃
    {
      type: 'user/message', seq: 4, time: T0,
      data: {
        role: 'user', id: 'inj1',
        content: [{ type: 'text', text: 'INJECTED RUNTIME CONTEXT' }],
        source: { kind: 'runtime-context' },
      },
    },

    // 真实用户消息 + 附件元信息
    {
      type: 'user/message', seq: 5, time: T0 + 10,
      data: {
        role: 'user', id: 'u1',
        content: [
          { type: 'text', text: '看一下这份配置，key 是 sk-abcdefghijklmnopqrstuvwxyz0123456789，联系人 dev@example.com' },
          { type: 'file', name: '/home/alice/proj/config.yaml', bytes: 2048 },
        ],
        source: { kind: 'user' },
      },
    },

    { type: 'turn/start', seq: 6, time: T0 + 10, data: { turn: 1 } },

    // 第 1 步：思考 + 正文 + 工具调用
    {
      type: 'assistant/message', seq: 7, time: T0 + 100,
      data: {
        turn: 1, step: 1,
        message: {
          role: 'assistant',
          content: [
            { type: 'reasoning', text: 'THINKING: 先读文件，注意 db 连接 postgres://admin:hunter2@10.0.0.5:5432/app' },
            { type: 'text', text: '我先读一下这个文件。' },
            { type: 'tool-call', id: 'call_1', name: 'read', arguments: '{"file_path":"/home/alice/proj/config.yaml"}' },
          ],
        },
      },
    },
    { type: 'tool/call', seq: 8, time: T0 + 110, data: { turn: 1, step: 1, callId: 'call_1', name: 'read', arguments: '{"file_path":"/home/alice/proj/config.yaml"}' } },
    {
      type: 'tool/result', seq: 9, time: T0 + 120,
      data: {
        turn: 1, step: 1,
        message: {
          role: 'tool', toolCallId: 'call_1',
          content: [{ type: 'text', text: 'apiKey: sk-prodABCDEFGHIJKLMNOPQRSTUVWX\ndebug: true\n' }],
        },
      },
    },

    // 第 2 步：结论正文（Markdown）
    {
      type: 'assistant/message', seq: 10, time: T0 + 200,
      data: {
        turn: 1, step: 2,
        message: {
          role: 'assistant',
          content: [
            { type: 'text', text: '## 结论\n\n这是一个 **YAML** 配置，键值如下：\n\n- `apiKey`\n- `debug`\n\n| key | value |\n|---|---|\n| debug | true |\n\n```yaml\ndebug: true\n```' },
          ],
        },
      },
    },
    { type: 'step/end', seq: 11, time: T0 + 210, data: { turn: 1, step: 2 } },
    { type: 'turn/end', seq: 12, time: T0 + 300, data: { turn: 1, reason: { kind: 'completed' } } },
  ]
}

/** 两轮会话，用于轮次过滤测试。 */
export function twoTurnEvents(): RawEvent[] {
  return [
    { type: 'user/message', seq: 1, time: T0, data: { role: 'user', id: 'u1', content: [{ type: 'text', text: '第一轮问题' }], source: { kind: 'user' } } },
    { type: 'assistant/message', seq: 2, time: T0 + 10, data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '第一轮回答' }] } } },
    { type: 'turn/end', seq: 3, time: T0 + 20, data: { turn: 1 } },
    { type: 'user/message', seq: 4, time: T0 + 30, data: { role: 'user', id: 'u2', content: [{ type: 'text', text: '第二轮问题' }], source: { kind: 'user' } } },
    { type: 'assistant/message', seq: 5, time: T0 + 40, data: { turn: 2, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '第二轮回答' }] } } },
    { type: 'turn/end', seq: 6, time: T0 + 50, data: { turn: 2 } },
  ]
}

/** 含数学公式的会话：行内、块级、math 围栏，以及不应被识别成公式的金额与代码。 */
export function mathEvents(): RawEvent[] {
  return [
    {
      type: 'user/message', seq: 1, time: T0,
      data: {
        role: 'user', id: 'u1',
        content: [{ type: 'text', text: '推导一下 $E = mc^2$' }],
        source: { kind: 'user' },
      },
    },
    {
      type: 'assistant/message', seq: 2, time: T0 + 10,
      data: {
        turn: 1, step: 1,
        message: {
          role: 'assistant',
          content: [{
            type: 'text',
            text: '结论：\n\n$$\n\\int_0^1 x^2 dx = \\frac{1}{3}\n$$\n\n' +
              '行内 $a_1 + a_2$，金额 $5 and $10，代码 `$x$`，定界 \\(\\sqrt{x}\\)。\n\n' +
              '```math\n\\alpha + \\beta\n```',
          }],
        },
      },
    },
    { type: 'turn/end', seq: 3, time: T0 + 20, data: { turn: 1 } },
  ]
}
