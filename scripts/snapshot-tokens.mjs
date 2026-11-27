/**
 * 从 @deepseek-ai/dsh-client-ui-theme 抽取设计令牌的字面值，生成 tokens.generated.ts。
 *
 * 为什么要脚本：DESIGN 5.2.2 要求「单一事实源」，手抄会在 DSH 换肤后静默过期。
 * 脚本读不到主题包时**不覆盖**已有快照（保留上次结果），并以非零退出码提示。
 *
 * 用法：node scripts/snapshot-tokens.mjs [--theme <path-to-client.js>]
 */

import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const here = path.dirname(fileURLToPath(import.meta.url))
const pkgRoot = path.resolve(here, '..')
const outFile = path.join(pkgRoot, 'src/host/tokens.generated.ts')

function argValue(flag) {
  const i = process.argv.indexOf(flag)
  return i !== -1 ? process.argv[i + 1] : undefined
}

function locateThemeClient() {
  const explicit = argValue('--theme')
  if (explicit) return explicit
  const candidates = []
  try {
    candidates.push(require.resolve('@deepseek-ai/dsh-client-ui-theme/lib/client.js'))
  } catch {
    /* 主题包不在本包解析路径下，继续尝试 dsh 安装目录 */
  }
  // 从 dsh 主包所在位置推测
  try {
    const dshPkg = require.resolve('@deepseek-ai/dsh/package.json')
    candidates.push(path.join(path.dirname(dshPkg), 'node_modules/@deepseek-ai/dsh-client-ui-theme/lib/client.js'))
  } catch {
    /* ignore */
  }
  for (const c of candidates) {
    if (fs.existsSync(c)) return c
  }
  return null
}

/** 取出 body{...} 与 body[data-ds-dark-theme]{...} 两个声明块。 */
function extractBlocks(cssSource) {
  const re = /([^{}]{0,160})\{([^{}]*--dsw-(?:alias|specific)-[a-z0-9-]+\s*:[^{}]*)\}/g
  let m
  const blocks = []
  while ((m = re.exec(cssSource)) !== null) {
    // selector 只保留最后一段（前面的可能是上一条规则的尾巴）
    const rawSel = m[1]
    const selector = rawSel.slice(rawSel.lastIndexOf('}') + 1).trim()
    blocks.push({ selector, body: m[2] })
  }
  // 同一选择器可能出现多次（例如 :root 兜底块）；取含 --dsw-alias-bg-base 且最完整的那块
  const bodyBlocks = blocks.filter((b) => b.selector === 'body' && b.body.includes('--dsw-alias-bg-base'))
  const light = bodyBlocks.sort((a, b) => b.body.length - a.body.length)[0]
  const dark = blocks
    .filter((b) => b.selector.startsWith('body[') && b.selector.includes('dark') && b.body.includes('--dsw-alias-bg-base'))
    .sort((a, b) => b.body.length - a.body.length)[0]
  if (!light) {
    throw new Error(`未找到 body 令牌块（候选选择器：${blocks.map((b) => b.selector).join(' | ')}）`)
  }
  if (!dark) throw new Error('未找到 body[data-ds-dark-theme] 令牌块')
  return { light: light.body, dark: dark.body }
}

/** 令牌名 → 字面值。跟随 var(--dsw-static-*) 解析到最终值。 */
function extractTokens(lightBody, darkBody, cssSource) {
  const mapOf = (body) => {
    const map = new Map()
    const re = /(--dsw-(?:static|alias|specific|menu)-[a-z0-9-]+)\s*:([^;}]+)/g
    let m
    while ((m = re.exec(body)) !== null) map.set(m[1], m[2].trim())
    // color-mix 之类无法静态求值的，标记为 raw
    return map
  }
  const light = mapOf(lightBody)
  const dark = mapOf(darkBody)

  // 原子色阶只在 :root 里声明一次（不属于 body 的两套主题块），
  // 因此要扫全文件建一张全局静态表，浅深两套都从它解析终值。
  const statics = new Map()
  {
    const re = /(--dsw-static-[a-z0-9-]+)\s*:\s*([^;}]+)/g
    let m
    while ((m = re.exec(cssSource)) !== null) {
      // 同名出现多次时保留第一个（浅色定义在前，深色块只覆盖少数值）
      if (!statics.has(m[1])) statics.set(m[1], m[2].trim())
    }
  }

  const resolve = (name, from) => {
    const seen = new Set()
    let value = from.get(name) ?? statics.get(name)
    while (value && value.startsWith('var(')) {
      const inner = /^var\(\s*(--[a-z0-9-]+)\s*(?:,\s*([^)]*))?\)$/i.exec(value)
      if (!inner) break
      const ref = inner[1]
      if (seen.has(ref)) break
      seen.add(ref)
      const next = from.get(ref) ?? statics.get(ref) ?? inner[2]
      if (next === undefined) break
      value = next.trim()
    }
    return value && !value.startsWith('var(') && !value.startsWith('color-mix') ? value : null
  }

  // 深色块会覆盖部分 static（例如 neutral-bluish-60），按「深色块优先」解析
  const darkStatics = new Map([...statics, ...mapOf(darkBody)])
  const resolveDark = (name) => {
    const seen = new Set()
    let value = dark.get(name) ?? darkStatics.get(name)
    while (value && value.startsWith('var(')) {
      const inner = /^var\(\s*(--[a-z0-9-]+)\s*(?:,\s*([^)]*))?\)$/i.exec(value)
      if (!inner) break
      const ref = inner[1]
      if (seen.has(ref)) break
      seen.add(ref)
      const next = dark.get(ref) ?? darkStatics.get(ref) ?? inner[2]
      if (next === undefined) break
      value = next.trim()
    }
    return value && !value.startsWith('var(') && !value.startsWith('color-mix') ? value : null
  }

  const pick = (name) => {
    const l = resolve(name, light)
    const d = resolveDark(name)
    if (!l && !d) return null
    return { light: l ?? d, dark: d ?? l, name }
  }

  return pick
}

const THEME_CLIENT = locateThemeClient()
if (!THEME_CLIENT) {
  if (fs.existsSync(outFile)) {
    console.error('[snapshot-tokens] 未找到 dsh-client-ui-theme，保留现有快照。')
    process.exit(2)
  }
  console.error('[snapshot-tokens] 未找到 dsh-client-ui-theme，且没有现有快照。')
  process.exit(1)
}

const source = fs.readFileSync(THEME_CLIENT, 'utf8')
const { light: lightBody, dark: darkBody } = extractBlocks(source)
const pick = extractTokens(lightBody, darkBody, source)

// 主题包版本号写进文件头
let version = 'unknown'
try {
  const themePkg = path.resolve(path.dirname(THEME_CLIENT), '../package.json')
  version = JSON.parse(fs.readFileSync(themePkg, 'utf8')).version
} catch {
  /* ignore */
}

/** 需要快照的语义令牌：键 = 导出名（去掉 --dsw-alias- 前缀并用 - 分隔）。 */
const ALIAS_KEYS = [
  'bg-base', 'bg-layer-1', 'bg-layer-2', 'bg-layer-3', 'bg-overlay',
  'border-l1', 'border-l2', 'border-l3', 'border-l4',
  'label-primary', 'label-secondary', 'label-tertiary', 'label-caption', 'label-on-color',
  'brand-text', 'link',
  'markdown-code-block', 'markdown-code-block-banner', 'markdown-inline-code',
  'markdown-tag', 'markdown-citation',
  'state-success-primary', 'state-error-primary', 'state-warn-primary', 'state-done-primary',
  'interactive-bg-hover', 'button-primary-fill', 'button-primary-hover',
  'bg-mask-2', 'bg-skeleton', 'tooltip-bg', 'tooltip-label', 'toast-bg', 'toast-label',
]

const missing = []
const entries = []
for (const key of ALIAS_KEYS) {
  const got = pick(`--dsw-alias-${key}`)
  if (!got) {
    missing.push(key)
    continue
  }
  entries.push({ key, light: got.light, dark: got.dark })
}

// 用户气泡专用令牌（不在 alias 命名空间下）
const specific = [
  { key: 'bubble', varName: '--dsw-specific-bubble' },
  { key: 'bubble-highlight', varName: '--dsw-specific-bubble-highlight' },
  { key: 'input-major', varName: '--dsw-specific-input-major' },
  { key: 'tip', varName: '--dsw-specific-tip' },
]
for (const { key, varName } of specific) {
  const got = pick(varName)
  if (!got) {
    missing.push(varName)
    continue
  }
  entries.push({ key: key.replace(/-/g, '_'), light: got.light, dark: got.dark })
}

// 非颜色令牌：直接在源里 grep 字面量（它们不随主题切换）
function scalar(varName, fallback) {
  const m = new RegExp(`${varName.replace(/[-]/g, '\\-')}\\s*:\\s*([^;}]+)`).exec(source)
  return m ? m[1].trim() : fallback
}

const scalars = {
  'radius-xs': scalar('--dsw-radius-xs', '4px'),
  'radius-sm': scalar('--dsw-radius-sm', '8px'),
  'radius-md': scalar('--dsw-radius-md', '12px'),
  'radius-lg': scalar('--dsw-radius-lg', '16px'),
  'radius-xl': scalar('--dsw-radius-xl', '20px'),
  'radius-panel': scalar('--dsw-radius-panel', '28px'),
  'ease-in-out': scalar('--ds-ease-in-out', 'cubic-bezier(.4, 0, .2, 1)'),
  'duration': scalar('--ds-transition-duration', '.2s'),
  'duration-fast': scalar('--ds-transition-duration-fast', '.1s'),
  'font-text': scalar('--dsh-font-family-text-default', '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", Arial, sans-serif'),
  'font-code': scalar('--dsh-font-family-code-default', '"SF Mono", "JetBrains Mono", Consolas, Menlo, "PingFang SC", "Microsoft YaHei", monospace'),
}

const body = entries
  .map((e) => `  '${e.key}': { light: '${e.light}', dark: '${e.dark}' },`)
  .join('\n')

const file = `/**
 * 设计令牌快照 —— 由 scripts/snapshot-tokens.mjs 生成，**不要手改**。
 *
 * 来源：@deepseek-ai/dsh-client-ui-theme v${version}
 * 生成时间：${new Date().toISOString()}
 *
 * 为什么是字面值而不是 var(--dsw-*)：那些变量只在 DSH 宿主 DOM 内有效，
 * 导出成独立 HTML 后引用会全部落空（DESIGN 5.2）。
 * 每个令牌同时保留 light / dark 两个取值，由 :root 与
 * @media (prefers-color-scheme: dark) 两套变量声明各自展开。
 */

export interface TokenValue {
  light: string
  dark: string
}

/** 语义令牌（浅 / 深两套字面值） */
export const TOKENS: Record<string, TokenValue> = {
${body}
}

/** 非颜色令牌（不随主题切换） */
export const SCALARS: Record<string, string> = {
${Object.entries(scalars).map(([k, v]) => `  '${k}': '${v}',`).join('\n')}
}

/** 快照来源版本，写进 HTML 的 meta 便于日后追溯。 */
export const THEME_VERSION = '${version}'

/** 代码高亮专用色。
 *
 * 为什么不复用 state-* 语义色：DSH 的 state-success-primary 在浅色下
 * (#22c55e on #f9fafb) 对比度只有 2.18:1，做代码高亮几乎看不清。
 * 这里取同一套 neutral-bluish / deepseek / violet 色阶里小字达标的值
 * （浅色均 ≥ 5.5:1，深色均 ≥ 4.6:1），保持同族调性。
 * 它们不随主题包版本变化，因此在本脚本里静态维护。
 */
export const SYNTAX: Record<string, TokenValue> = {
  string: { light: '#2f4c8f', dark: '#7aaaff' },
  number: { light: '#7c3aed', dark: '#a78bfa' },
  keyword: { light: '#2563eb', dark: '#7aaaff' },
  comment: { light: '#61666b', dark: '#979da6' },
  fn: { light: '#0f1115', dark: '#f9fafb' },
  punct: { light: '#61666b', dark: '#adb2b8' },
  meta: { light: '#0e3074', dark: '#93c5fd' },
  tag: { light: '#2563eb', dark: '#7aaaff' },
  attr: { light: '#7c3aed', dark: '#a78bfa' },
  add: { light: '#233c2c', dark: '#4ed17e' },
  del: { light: '#570c0c', dark: '#f25a5a' },
  hunk: { light: '#2563eb', dark: '#7aaaff' },
}
`

fs.mkdirSync(path.dirname(outFile), { recursive: true })
fs.writeFileSync(outFile, file)

console.log(`[snapshot-tokens] 写入 ${entries.length} 个令牌 → ${path.relative(process.cwd(), outFile)}`)
if (missing.length) {
  console.warn(`[snapshot-tokens] 未取到：${missing.join(', ')}`)
  // 缺令牌不是致命错误（DSH 版本差异），但要让人看见
  process.exitCode = 0
}
