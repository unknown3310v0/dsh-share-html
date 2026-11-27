/** M4：脱敏。核心断言是「各类密钥样例全部命中」。 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { fnv1aHex, redact, redactText } from '../src/host/redact.ts'
import { project } from '../src/host/project.ts'
import { sampleEvents } from './fixtures.ts'

/** 每类敏感样例：命中后原文必须消失。 */
const CASES: Array<{ name: string; input: string; leaked: string }> = [
  { name: 'openai sk- key', input: 'key=sk-abcdefghijklmnopqrstuvwxyz0123456789', leaked: 'sk-abcdefghijklmnopqrstuvwxyz0123456789' },
  { name: 'openai sk-proj key', input: 'export OPENAI=sk-proj-ABCDEFGHIJKLMNOPQRSTUV', leaked: 'sk-proj-ABCDEFGHIJKLMNOPQRSTUV' },
  { name: 'anthropic sk-ant', input: 'sk-ant-api03-abcdefghijklmnopqrstuv', leaked: 'sk-ant-api03-abcdefghijklmnopqrstuv' },
  { name: 'github pat', input: 'token: ghp_0123456789abcdefghijABCDEFGHIJ012345', leaked: 'ghp_0123456789abcdefghijABCDEFGHIJ012345' },
  { name: 'github oauth', input: 'gho_abcdefghijklmnopqrstuvwxyz0123', leaked: 'gho_abcdefghijklmnopqrstuvwxyz0123' },
  { name: 'aws access key', input: 'AKIAIOSFODNN7EXAMPLE', leaked: 'AKIAIOSFODNN7EXAMPLE' },
  { name: 'google api key', input: 'AIzaSyA1234567890abcdefghijklmnopqrstuv', leaked: 'AIzaSyA1234567890abcdefghijklmnopqrstuv' },
  { name: 'slack token', input: 'xoxb-1234567890-abcdefghijkl', leaked: 'xoxb-1234567890-abcdefghijkl' },
  { name: 'jwt', input: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U', leaked: 'eyJhbGciOiJIUzI1NiJ9' },
  { name: 'bearer', input: 'Authorization: Bearer abcdefghijklmnopqrstuvwxyz', leaked: 'abcdefghijklmnopqrstuvwxyz' },
  { name: 'db url credential', input: 'postgres://admin:hunter2@db.internal:5432/app', leaked: 'hunter2' },
  { name: 'mongodb srv', input: 'mongodb+srv://user:p%40ss@cluster0.example.net/db', leaked: 'p%40ss' },
  { name: 'redis url', input: 'redis://default:s3cr3tp4ss@cache:6379', leaked: 's3cr3tp4ss' },
  { name: 'long hex', input: 'sha=deadbeefdeadbeefdeadbeefdeadbeefdeadbeef', leaked: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef' },
  { name: 'email', input: '联系 alice.smith+test@example.co.uk 谢谢', leaked: 'alice.smith+test@example.co.uk' },
  { name: 'internal ip 10/8', input: '连 10.12.34.56 上的服务', leaked: '10.12.34.56' },
  { name: 'internal ip 192.168', input: 'host=192.168.1.200', leaked: '192.168.1.200' },
  { name: 'internal ip 172.16/12', input: 'upstream 172.20.0.9:8080', leaked: '172.20.0.9' },
]

for (const c of CASES) {
  test(`M4 命中：${c.name}`, () => {
    const out = redactText(c.input, {})
    assert.ok(!out.includes(c.leaked), `未脱敏：${out}`)
    assert.ok(out.includes('[REDACTED]'), `应替换为 [REDACTED]：${out}`)
  })
}

test('M4 私钥块整体脱敏', () => {
  const pem = [
    '-----BEGIN RSA PRIVATE KEY-----',
    'MIIEowIBAAKCAQEA1234567890abcdefghijklmnop',
    'qrstuvwxyzABCDEFGHIJKLMN',
    '-----END RSA PRIVATE KEY-----',
  ].join('\n')
  const out = redactText(`before\n${pem}\nafter`, {})
  assert.ok(!out.includes('MIIEowIBAAKCAQEA'))
  assert.ok(!out.includes('BEGIN RSA PRIVATE KEY'))
  assert.ok(out.includes('before') && out.includes('after'))
})

test('M4 mask-hash：同值同标记、异值异标记', () => {
  const a1 = redactText('sk-abcdefghijklmnopqrstuvwx', { mode: 'mask-hash' })
  const a2 = redactText('见 sk-abcdefghijklmnopqrstuvwx 和 sk-abcdefghijklmnopqrstuvwx', { mode: 'mask-hash' })
  const b = redactText('sk-zyxwvutsrqponmlkjihgfedc', { mode: 'mask-hash' })

  assert.match(a1, /^#[0-9a-f]{8}$/)
  const hashes = [...a2.matchAll(/#[0-9a-f]{8}/g)].map((m) => m[0])
  assert.equal(hashes.length, 2)
  assert.equal(hashes[0], hashes[1], '同值必须得到同一标记')
  assert.notEqual(a1, b, '不同值必须得到不同标记')
})

test('M4 fnv1aHex 稳定且为 8 位', () => {
  assert.equal(fnv1aHex('abc'), fnv1aHex('abc'))
  assert.equal(fnv1aHex('abc').length, 8)
  assert.notEqual(fnv1aHex('abc'), fnv1aHex('abd'))
})

test('M4 内网 IP 开关：关闭后保留', () => {
  const out = redactText('连 10.1.2.3', { internalIp: false })
  assert.ok(out.includes('10.1.2.3'))
})

test('M4 邮箱开关：关闭后保留', () => {
  const out = redactText('a@b.com', { email: false })
  assert.ok(out.includes('a@b.com'))
})

test('M4 绝对路径折叠成 basename', () => {
  const out = redactText('打开 /home/alice/secret/project/app.ts 看看', {})
  assert.ok(!out.includes('/home/alice'), `绝对路径未折叠：${out}`)
  assert.ok(out.includes('app.ts'))
})

test('M4 关闭路径折叠后保留原路径', () => {
  const out = redactText('/home/alice/project/app.ts', { stripAbsolutePaths: false })
  assert.ok(out.includes('/home/alice/project/app.ts'))
})

test('M4 普通文本不被误伤', () => {
  const text = '这是一个 2000 字的说明，包含 v1.2.3 版本号与 2024-01-01 日期，还有 example.com 域名。'
  const out = redactText(text, {})
  assert.equal(out, text, '普通文本不应被改写')
})

test('M4 代码块里的普通驼峰标识符不被误伤', () => {
  const text = 'const userProfile = getUserProfile(id); // 正常代码'
  assert.equal(redactText(text, {}), text)
})

test('M4 模型级：所有块的文本字段都被处理', () => {
  const model = project(sampleEvents(), {})
  const { model: clean, stats } = redact(model, {})
  const dump = JSON.stringify(clean)
  assert.ok(!dump.includes('sk-abcdefghijklmnopqrstuvwxyz0123456789'), '用户正文里的 key 未处理')
  assert.ok(!dump.includes('sk-prodABCDEFGHIJKLMNOPQRSTUVWX'), '工具结果里的 key 未处理')
  assert.ok(!dump.includes('admin:hunter2@'), '思考里的 db 凭据未处理')
  assert.ok(!dump.includes('dev@example.com'))
  assert.ok(stats.total >= 4, `命中数应 >= 4，实际 ${stats.total}`)
  assert.ok(stats.hits['openai-key'] ?? 0 > 0)
})

test('M4 模型级脱敏不修改入参', () => {
  const model = project(sampleEvents(), {})
  const before = JSON.stringify(model)
  redact(model, {})
  assert.equal(JSON.stringify(model), before)
})

test('M4 统计记录每类命中', () => {
  const out = redactText('sk-abcdefghijklmnopqrstuvwx 和 10.0.0.1 和 x@y.com', {})
  assert.ok(out.includes('[REDACTED]'))
  const result = redact(project(sampleEvents(), {}), {})
  assert.ok(Object.keys(result.stats.hits).length > 0)
  assert.equal(result.stats.mode, 'mask')
})
