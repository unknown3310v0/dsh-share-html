/**
 * KaTeX 样式与字体资产。
 *
 * 构建时由 scripts/build.mjs 把「已内联 woff2 data URI 的 CSS」写进
 * `__DSH_MATH_CSS__`，发布产物里不依赖 node_modules、不读取包外文件。
 * 源码测试 / 本地运行时走 node_modules 回退，保证 `npm test` 可以直接跑。
 *
 * 只内联 woff2：KaTeX 的 CSS 同时列了 woff2 / woff / ttf 三种格式，
 * 全量内联会让导出物多出约 1MB；现代浏览器都支持 woff2。
 */

import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

declare const __DSH_MATH_CSS__: string

/** 宽公式在窄屏可横向滚动，与 DSH 的 MarkdownText 行为一致。 */
const EXTRA_CSS =
  '\n/* dsh-share-html: 数学公式在窄屏可横向滚动 */\n' +
  '.md .katex-display{max-width:100%;overflow-x:auto;overflow-y:hidden;padding-bottom:2px}\n'

let cached: string | undefined

/** 返回可直接塞进 `<style>` 的 KaTeX CSS（含 base64 woff2 字体）。 */
export function mathCss(): string {
  if (cached !== undefined) return cached
  cached = embeddedCss() ?? readFromNodeModules()
  return cached
}

/** 发布产物：构建期注入的完整 CSS。源码环境里这个标识符不存在。 */
function embeddedCss(): string | undefined {
  try {
    return __DSH_MATH_CSS__
  } catch {
    return undefined
  }
}

/** 源码 / 测试环境：从 node_modules/katex 读取并处理。 */
function readFromNodeModules(): string {
  const dist = path.dirname(createRequire(import.meta.url).resolve('katex'))
  const css = fs.readFileSync(path.join(dist, 'katex.min.css'), 'utf8')
  const processed = inlineKatexCss(css, (name) =>
    fs.readFileSync(path.join(dist, 'fonts', `${name}.woff2`)),
  )
  return processed + EXTRA_CSS
}

/** 把每个 @font-face 的 src 收敛为单个 woff2 data URI。 */
function inlineKatexCss(css: string, readFont: (name: string) => Buffer): string {
  let replaced = 0
  const out = css.replace(
    /url\(fonts\/([A-Za-z0-9_.-]+)\.woff2\) format\("woff2"\),url\(fonts\/\1\.woff\) format\("woff"\),url\(fonts\/\1\.ttf\) format\("truetype"\)/g,
    (_match, name: string) => {
      replaced += 1
      const base64 = readFont(name).toString('base64')
      return `url(data:font/woff2;base64,${base64}) format("woff2")`
    },
  )
  if (replaced === 0) throw new Error('katex CSS 里没有找到可内联的 woff2 字体')
  if (/url\(fonts\//.test(out)) throw new Error('katex CSS 里仍有未内联的字体引用')
  return out
}
