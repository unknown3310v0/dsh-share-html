/**
 * 构建脚本：把 src/host 的 TypeScript 内核打包成宿主可直接 import 的纯 JS。
 *
 * 为什么必须有这一步：`lib/index.js` 若直接 `import '../src/host/xxx.ts'`，
 * 只有在 Node ≥22.6 且开启类型剥离时才跑得起来（Node 24 默认开，但仍是实验特性，
 * 且用户关掉 --experimental-strip-types 就失败）。npm 包不能赌这个前提，
 * 所以发布前把内核打成单文件 ESM，产物里不含 .ts 引用。
 *
 * 用法：node scripts/build.mjs
 */

import esbuild from 'esbuild'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')

/** 内核入口：只导出宿主需要的纯函数，不把 CLI / 测试拖进来。 */
const ENTRY = path.join(root, 'src/host/session.ts')
const OUT = path.join(root, 'lib/kernel.js')

/**
 * 生成「已内联 woff2 data URI」的 KaTeX CSS。
 *
 * 构建期就把字体写进内核里的字符串：
 * - 导出物不依赖网络，也不依赖 node_modules；
 * - 只保留 woff2，woff/ttf 会让导出物多出约 1MB。
 */
function buildMathCss() {
  const dist = path.dirname(createRequire(import.meta.url).resolve('katex'))
  const raw = fs.readFileSync(path.join(dist, 'katex.min.css'), 'utf8')
  let replaced = 0
  const inlined = raw.replace(
    /url\(fonts\/([A-Za-z0-9_.-]+)\.woff2\) format\("woff2"\),url\(fonts\/\1\.woff\) format\("woff"\),url\(fonts\/\1\.ttf\) format\("truetype"\)/g,
    (_match, name) => {
      replaced += 1
      const base64 = fs.readFileSync(path.join(dist, 'fonts', `${name}.woff2`)).toString('base64')
      return `url(data:font/woff2;base64,${base64}) format("woff2")`
    },
  )
  if (replaced === 0) throw new Error('[build] katex CSS 里没有找到可内联的 woff2 字体')
  if (/url\(fonts\//.test(inlined)) throw new Error('[build] katex CSS 里仍有未内联的字体引用')
  return (
    inlined +
    '\n/* dsh-share-html: 数学公式在窄屏可横向滚动 */\n' +
    '.md .katex-display{max-width:100%;overflow-x:auto;overflow-y:hidden;padding-bottom:2px}\n'
  )
}

const mathCss = buildMathCss()
console.log(`[build] KaTeX CSS 已内联 ${(mathCss.length / 1024).toFixed(1)} KB（含 woff2 base64）`)

await esbuild.build({
  entryPoints: [ENTRY],
  outfile: OUT,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  // KaTeX 运行时代码需要打进内核：发布产物不额外装依赖，也不在运行时读 node_modules。
  define: { __DSH_MATH_CSS__: JSON.stringify(mathCss) },
  legalComments: 'none',
  banner: {
    js: [
      '/* dsh-share-html 内核（由 scripts/build.mjs 从 src/host 打包，勿手改）',
      ' * 打包而非直接 import .ts：npm 包不能依赖 Node 的类型剥离实验特性。',
      ' * 内含 KaTeX (MIT) 等第三方代码，许可证见 THIRD-PARTY-NOTICES.md。',
      ' */',
    ].join('\n'),
  },
  logLevel: 'info',
})

const size = fs.statSync(OUT).size
console.log(`[build] ${path.relative(root, OUT)} ${(size / 1024).toFixed(1)} KB`)

// 自检：产物里不允许残留 .ts 引用
const text = fs.readFileSync(OUT, 'utf8')
if (/from\s*['"][^'"]+\.ts['"]/.test(text)) {
  throw new Error('[build] 产物仍含 .ts 模块引用，发布后会在宿主里失败')
}
if (/from\s*['"]katex['"]/.test(text)) {
  throw new Error('[build] 产物仍外部引用 katex，发布后会缺少依赖')
}
if (text.includes('url(fonts/')) {
  throw new Error('[build] 产物里仍有未内联的字体路径')
}
if (!text.includes('data:font/woff2;base64,')) {
  throw new Error('[build] 产物里没有内联的 woff2 字体数据')
}
if (text.includes('__DSH_MATH_CSS__')) {
  throw new Error('[build] KaTeX CSS 占位符没有被替换')
}
console.log('[build] 自检通过：产物无 .ts 引用')
