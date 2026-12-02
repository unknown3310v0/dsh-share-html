/**
 * 开发热更新：改源码 → 自动重建 → 运行中的 DSH 立刻换上。
 *
 * 两条通路，各管一半：
 *
 *   src/host 下的 .ts  →  重打 lib/kernel.js  →  触碰 lib/index.js
 *                        （宿主半由 dsh-hmr 按文件变化重载 Loader 条目）
 *
 *   lib/client.js     →  触碰它自己
 *                        （浏览器半由 dsh-client-hmr 每 500ms 轮询 client.js 的
 *                          mtime/ctime/size，变了就推送 SSE 让页面重建插件）
 *
 * 为什么靠「触碰」而不是靠 dsh-hmr 监视源码目录：`dsh.hmr.root` 一开大就是
 * 把整个 profile 的插件源码都监视起来（20+ 个包），机器会卡；而且源码是 .ts，
 * 宿主要跑起来还得开类型剥离。改完再重打再碰产物，监视面只有 lib/，最稳。
 *
 * 用法：
 *   node scripts/watch.mjs            # 监视，按 Ctrl-C 停
 *   node scripts/watch.mjs --no-test  # 不进测试（默认改动后会跑一遍 typecheck）
 */

import esbuild from 'esbuild'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')

const RUN_TESTS = !process.argv.includes('--no-test')

/** 观察某个文件 mtime，超时轮询（不依赖 inotify，容器/网络盘都可靠）。 */
const POLL_MS = 250

const stamps = new Map()
function signature(file) {
  try {
    const s = fs.statSync(file)
    return `${s.mtimeMs}:${s.ctimeMs}:${s.size}`
  } catch {
    return 'missing'
  }
}
function snapshot(files) {
  const out = new Map()
  for (const f of files) out.set(f, signature(f))
  return out
}

/** 列出 dir 下所有 .ts（递归），供宿主内核监视用。 */
function listTs(dir) {
  const acc = []
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name.endsWith('.ts')) acc.push(full)
    }
  }
  walk(dir)
  return acc
}

function stamp(file) {
  const now = new Date()
  fs.utimesSync(file, now, now)
}

function log(msg) {
  const t = new Date().toTimeString().slice(0, 8)
  console.log(`\x1b[2m${t}\x1b[0m ${msg}`)
}

/**
 * 内核构建：与 build.mjs 同一份参数，只是常驻、每次改动重打一次。
 * 没有复用 build.mjs 是因为那份是一次性 CLI，没法拿到「这次构建完成」的回调。
 */
async function buildKernel() {
  await esbuild.build({
    entryPoints: [path.join(root, 'src/host/session.ts')],
    outfile: path.join(root, 'lib/kernel.js'),
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    packages: 'external',
    legalComments: 'none',
    logLevel: 'silent',
    banner: {
      // 与 scripts/build.mjs 完全一致的 banner：否则 watch 打一次产物就多一条 diff，
      // 发布前还得靠 `npm run build` 洗回来，容易忘。
      js: [
        '/* dsh-share-html 内核（由 scripts/build.mjs 从 src/host 打包，勿手改）',
        ' * 打包而非直接 import .ts：npm 包不能依赖 Node 的类型剥离实验特性。',
        ' */',
      ].join('\n'),
    },
  })

  // 与 build.mjs 同一道自检：产物里不允许残留 .ts 引用
  const text = fs.readFileSync(path.join(root, 'lib/kernel.js'), 'utf8')
  if (/from\s*['"][^'"]+\.ts['"]/.test(text)) {
    throw new Error('产物仍含 .ts 模块引用，发布后会在宿主里失败')
  }
}

function runTests() {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--test', '--experimental-strip-types', 'test/**/*.test.ts'], {
      cwd: root,
      stdio: 'ignore',
      shell: false,
    })
    child.on('exit', (code) => resolve(code === 0))
    child.on('error', () => resolve(false))
  })
}

let building = false
let dirty = false

async function rebuild(reason) {
  if (building) {
    dirty = true
    return
  }
  building = true
  try {
    log(`\x1b[36m↻ ${reason}，重建内核…\x1b[0m`)
    const t0 = Date.now()
    await buildKernel()
    const size = (fs.statSync(path.join(root, 'lib/kernel.js')).size / 1024).toFixed(1)

    // 触碰宿主入口：dsh-hmr 监视的是 lib/index.js，经它 import 的 kernel.js 一起换新。
    stamp(path.join(root, 'lib/index.js'))
    log(`\x1b[32m✓ 内核已更新\x1b[0m ${size} KB，${Date.now() - t0} ms（宿主半将热重载）`)

    if (RUN_TESTS) {
      const ok = await runTests()
      log(ok ? '\x1b[32m✓ 测试全绿\x1b[0m' : '\x1b[31m✗ 测试失败\x1b[0m —— 见上一步的重建，先别验证')
    }
  } catch (error) {
    log(`\x1b[31m✗ 重建失败\x1b[0m\n${error instanceof Error ? error.message : String(error)}`)
  } finally {
    building = false
    if (dirty) {
      dirty = false
      void rebuild('排队中的改动')
    }
  }
}

// ---- 主循环 ---------------------------------------------------------------

async function main() {
  const kernelSources = listTs(path.join(root, 'src/host'))
  let watched = new Set(kernelSources)

  log(`监视中（Ctrl-C 停止）`)
  log(`  宿主半  ${kernelSources.length} 个 .ts → lib/kernel.js → lib/index.js`)
  log(`  浏览器半 lib/client.js 自身变化即热更（dsh-client-hmr 轮询）`)
  if (RUN_TESTS) log('  每次重建后跑一遍测试，加 --no-test 可关')
  log('')

  let previous = snapshot([...watched, path.join(root, 'lib/client.js')])

  setInterval(async () => {
    // 新增/删除的 .ts 也要纳入监视（新建文件不算「改动」以外的特殊情况）
    const now = listTs(path.join(root, 'src/host'))
    if (now.length !== watched.size) {
      watched = new Set(now)
      for (const f of now) if (!previous.has(f)) previous.set(f, 'new')
      log(`文件列表变化：现在 ${now.length} 个源文件`)
    }

    const current = snapshot([...watched, path.join(root, 'lib/client.js')])
    const changed = []
    for (const [file, sig] of current) {
      if (previous.get(file) !== sig) changed.push(file)
    }
    if (!changed.length) return
    previous = current

    const hostChanges = changed.filter((f) => f.startsWith(path.join(root, 'src/host')))
    const clientChanged = changed.includes(path.join(root, 'lib/client.js'))

    if (clientChanged) {
      log('\x1b[36m↻ lib/client.js 已更新\x1b[0m —— 浏览器半会在 0.5 秒内自动换插件（React 状态会重置）')
    }
    if (hostChanges.length) {
      const names = hostChanges.map((f) => path.relative(root, f)).join(', ')
      await rebuild(`源码变化：${names}`)
    }
  }, POLL_MS)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
