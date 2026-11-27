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
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')

/** 内核入口：只导出宿主需要的纯函数，不把 CLI / 测试拖进来。 */
const ENTRY = path.join(root, 'src/host/session.ts')
const OUT = path.join(root, 'lib/kernel.js')

await esbuild.build({
  entryPoints: [ENTRY],
  outfile: OUT,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  // 内核不依赖任何第三方包，逐文件打包即可
  packages: 'external',
  legalComments: 'none',
  banner: {
    js: [
      '/* dsh-share-html 内核（由 scripts/build.mjs 从 src/host 打包，勿手改）',
      ' * 打包而非直接 import .ts：npm 包不能依赖 Node 的类型剥离实验特性。',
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
console.log('[build] 自检通过：产物无 .ts 引用')
