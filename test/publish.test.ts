/**
 * 发布产物自检：npm 包里的文件必须能在**普通 Node**（无类型剥离）下加载。
 *
 * 这条测试的存在原因：`lib/index.js` 曾经直接 import `../src/host/*.ts`，
 * 在 Node 24 上能跑（默认剥离），但 Node 20/22 或关掉实验特性就直接失败。
 * 用户装的是 npm 包，不是我们的开发目录，这个前提不能赌。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const kernel = path.join(root, 'lib/kernel.js')
const hostEntry = path.join(root, 'lib/index.js')

test('发布：lib/kernel.js 存在（构建产物已生成）', () => {
  assert.ok(fs.existsSync(kernel), 'lib/kernel.js 不存在，先跑 npm run build')
})

test('发布：kernel.js 里没有任何 .ts 模块引用', () => {
  const text = fs.readFileSync(kernel, 'utf8')
  assert.equal(/from\s*['"][^'"]+\.ts['"]/.test(text), false, '产物仍引用 .ts，发布后会在宿主里失败')
  assert.equal(/import\s*\(\s*['"][^'"]+\.ts['"]/.test(text), false)
})

test('发布：lib/index.js 只从 kernel.js 取内核，不直连 src/*.ts', () => {
  const text = fs.readFileSync(hostEntry, 'utf8')
  assert.equal(/from\s+['"]\.\.\/src\/[^'"]+\.ts['"]/.test(text), false, 'Host 入口不应直接 import .ts')
  assert.match(text, /from\s+['"]\.\/kernel\.js['"]/)
})

test('发布：关闭类型剥离后仍能加载 Host 半', () => {
  const { stdout } = runNode(['--no-experimental-strip-types', '-e', `import(${JSON.stringify(hostEntry)}).then(m => process.stdout.write(m.name + '|' + m.inject.join(',')))`])
  assert.equal(stdout.trim(), 'dsh-share-html|sessionQuery,connection')
})

test('发布：关闭类型剥离后 kernel 能真正产出 HTML', () => {
  const script = `
    const { createHandlers } = await import(${JSON.stringify(kernel.replace(/\\/g, '/'))})
    const events = [
      { type: 'user/message', seq: 1, time: 1, data: { role: 'user', id: 'u', content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } } },
      { type: 'assistant/message', seq: 2, time: 2, data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '**ok**' }] } } }
    ]
    const ctx = { sessionQuery: { async readSession() { return { events } } } }
    const h = createHandlers(ctx)
    const r = await h['share-html/render']({ sessionId: 'session-abcdef1234', preset: 'conversation' })
    process.stdout.write(JSON.stringify({ err: Boolean(r.__error), script: (r.html.match(/<script/gi) || []).length, name: r.filename }))
  `
  const { stdout } = runNode(['--no-experimental-strip-types', '--input-type=module', '-e', script])
  const result = JSON.parse(stdout)
  assert.equal(result.err, false)
  assert.equal(result.script, 0)
  assert.ok(result.name.endsWith('.html'))
})

test('发布：关闭类型剥离后 kernel 能渲染数学公式并自带 woff2 字体', () => {
  const script = `
    const { createHandlers } = await import(${JSON.stringify(kernel.replace(/\\/g, '/'))})
    const events = [
      { type: 'user/message', seq: 1, time: 1, data: { role: 'user', id: 'u', content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } } },
      { type: 'assistant/message', seq: 2, time: 2, data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '公式 $E = mc^2$' }] } } }
    ]
    const ctx = { sessionQuery: { async readSession() { return { events } } } }
    const h = createHandlers(ctx)
    const r = await h['share-html/render']({ sessionId: 'session-abcdef1234', preset: 'full' })
    const html = r.html
    process.stdout.write(JSON.stringify({
      err: Boolean(r.__error),
      katex: (html.match(/class="katex"/g) || []).length,
      fonts: (html.match(/data:font\\/woff2;base64,/g) || []).length,
      scripts: (html.match(/<script/gi) || []).length,
      externalFont: /url\\(fonts\\//.test(html)
    }))
  `
  const { stdout } = runNode(['--no-experimental-strip-types', '--input-type=module', '-e', script])
  const result = JSON.parse(stdout)
  assert.equal(result.err, false)
  assert.ok(result.katex > 0, 'kernel 没有渲染出 KaTeX 公式')
  assert.equal(result.fonts, 20, 'kernel 没有内联全部 woff2 字体')
  assert.equal(result.scripts, 0, '产物出现了 script')
  assert.equal(result.externalFont, false, '产物仍引用外部字体路径')
})

test('发布：package.json 具备发布必需字段', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  assert.equal(pkg.private, undefined, 'private:true 会让 npm publish 失败')
  assert.ok(pkg.repository?.url, '缺 repository：必需，市场靠它把 npm 包与仓库关联')
  assert.ok(pkg.license, 'license 不应为空')
  assert.ok(pkg.description && pkg.description.length > 20, 'description 是市场卡片文案')
  assert.deepEqual(pkg.dsh?.bundle?.patch, './cordis.patch.yml', 'dsh.bundle 是「可安装」的唯一凭据')
  assert.ok(pkg.files.includes('lib/kernel.js'), '构建产物必须进 files')
})

test('发布：cordis.patch.yml 的 name 是裸包名', () => {
  const text = fs.readFileSync(path.join(root, 'cordis.patch.yml'), 'utf8')
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  assert.ok(text.includes(`name: '${pkg.name}'`), 'patch 里的 name 必须与包名一致')
  assert.equal(/^\s*#.*空壳/m.test(text), false, '注释不应再描述已过时的实现状态')
})

test('发布：VERSION 常量与 package.json 同步', () => {
  // VERSION 会写进每份产物的 <meta name="generator">，两边不一致就等于对外报错版本号。
  // 它是手写常量（内核要能被打成独立 bundle，读不到 package.json），只能靠这条测试盯着。
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  const source = fs.readFileSync(path.join(root, 'src/host/index.ts'), 'utf8')
  const match = source.match(/export const VERSION = '([^']+)'/)
  assert.ok(match, 'src/host/index.ts 里应有 VERSION 常量')
  assert.equal(match![1], pkg.version, `VERSION (${match![1]}) 与 package.json (${pkg.version}) 不一致`)
})

test('发布：构建产物里的版本号与 package.json 一致', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  const built = fs.readFileSync(kernel, 'utf8')
  assert.ok(
    built.includes(`"${pkg.version}"`) || built.includes(`'${pkg.version}'`),
    `kernel.js 里找不到 ${pkg.version}，可能改了 VERSION 却没 npm run build`,
  )
})

test('发布：package.json 不带导致装到旧版的字段', () => {
  // 这条测试守着一次真实的翻车：一天内连发 7 个版本后，同事按文档装第一个版本时
  // 拿到的是 0.1.2 而不是当时的最新版。根因不是 latest 标签（它一直对），
  // 而是下面这些字段会让安装器解析出别的东西。
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))

  // dist-tag 只留在 registry 上。写进 package.json 的 publishConfig.tag 会让
  // `npm publish` 发到别的 tag 上，latest 就停在旧版本了。
  assert.equal(pkg.publishConfig?.tag, undefined, 'publishConfig.tag 会让新版本不发到 latest')

  // 没装依赖却声明依赖，pnpm 会把它当普通依赖解析，装上的是别的东西。
  assert.deepEqual(pkg.peerDependencies, {}, 'peerDependencies 应为空')
  assert.equal(pkg.dependencies, undefined, '不应有 dependencies')

  // files 少列一个，用户装到的就是缺文件的包（客户端半加载不出来 = 没有分享按钮）。
  for (const file of ['lib/client.js', 'lib/index.js', 'lib/kernel.js', 'cordis.patch.yml']) {
    assert.ok(pkg.files.includes(file), `files 缺 ${file}`)
  }
})

function runNode(args: string[]): { stdout: string } {
  const stdout = execFileSync(process.execPath, args, { cwd: root, encoding: 'utf8' })
  return { stdout }
}
