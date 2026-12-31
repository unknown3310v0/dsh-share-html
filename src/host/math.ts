/**
 * 数学公式渲染：只做「TeX → 静态 HTML」，不产生任何脚本或外部请求。
 *
 * 与 DSH 的 MarkdownText 保持同样的判定口径：
 * - 先用 KaTeX 试着解析（strict: 'ignore'），解析失败的公式回退成源文本；
 * - trust 保持默认关闭，`\href` / `\htmlStyle` / `\includegraphics` 等不会产生真实标签；
 * - 输出默认带 MathML（与 DSH 一致，读屏和复制更友好），由 KaTeX CSS 负责隐藏。
 */

import katex from 'katex'

/** 单个公式的 TeX 源长度上限，超过则放弃渲染并回退源文本。 */
const MAX_TEX_LENGTH = 5000

/** 把 TeX 渲染成静态 HTML；无法解析或超出限制时返回 null。 */
export function renderMath(tex: string, displayMode: boolean): string | null {
  if (!tex.trim()) return null
  if (tex.length > MAX_TEX_LENGTH) return null
  try {
    return katex.renderToString(tex, {
      displayMode,
      throwOnError: true,
      strict: 'ignore',
      trust: false,
      // 避免 \def 展开炸弹；KaTeX 默认值就是 1000，这里显式写出来。
      maxExpand: 1000,
      output: 'htmlAndMathml',
    })
  } catch {
    return null
  }
}
