/** 视觉令牌与对比度：锁住「字面值内联」与「小字可读」两条底线。 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { SCALARS, SYNTAX, THEME_VERSION, TOKENS } from '../src/host/tokens.generated.ts'
import { componentCss, tokenCss, themeCss } from '../src/host/theme.ts'

function parseHex(hex: string): [number, number, number] {
  let h = hex.replace('#', '')
  if (h.length === 3) h = h.split('').map((c) => c + c).join('')
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]
}

function luminance(rgb: [number, number, number]): number {
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(a: string, b: string): number {
  const la = luminance(parseHex(a))
  const lb = luminance(parseHex(b))
  const [hi, lo] = la > lb ? [la, lb] : [lb, la]
  return (hi + 0.05) / (lo + 0.05)
}

test('令牌快照带来源版本号（便于 DSH 换肤后追溯）', () => {
  assert.match(THEME_VERSION, /^\d+\.\d+\.\d+/)
})

test('所有令牌都有浅深两个取值且是字面值', () => {
  for (const [key, value] of Object.entries(TOKENS)) {
    assert.ok(value.light, `${key} 缺浅色值`)
    assert.ok(value.dark, `${key} 缺深色值`)
    assert.ok(!value.light.includes('var('), `${key} 浅色值仍是变量引用`)
    assert.ok(!value.dark.includes('var('), `${key} 深色值仍是变量引用`)
    assert.match(value.light, /^(#[0-9a-f]{3,8}|\d+px|[\d.]+s)$/i, `${key} 浅色值不像字面值：${value.light}`)
  }
})

test('DESIGN 5.2.1 列出的每个令牌都在快照里', () => {
  const required = [
    'bg-base', 'bg-layer-1', 'bg-layer-2', 'bg-layer-3', 'bg-overlay',
    'border-l1', 'border-l2', 'border-l3', 'border-l4',
    'label-primary', 'brand-text',
  ]
  for (const key of required) assert.ok(TOKENS[key], `缺少 DESIGN 要求的令牌 ${key}`)
})

test('DESIGN 5.2.1 的具体取值逐条核对', () => {
  const expect: Record<string, [string, string]> = {
    'bg-base': ['#fff', '#151517'],
    'bg-layer-1': ['#fff', '#232324'],
    'bg-layer-2': ['#fff', '#2c2c2e'],
    'bg-layer-3': ['#fff', '#353638'],
    'bg-overlay': ['#e9ecf2', '#61666b'],
    'border-l1': ['#0000000a', '#ffffff0f'],
    'border-l2': ['#0000001a', '#ffffff1f'],
    'border-l3': ['#0000001f', '#ffffff29'],
    'border-l4': ['#00000029', '#fff3'],
    'label-primary': ['#0f1115', '#f9fafb'],
    'brand-text': ['#0f1115', '#f9fafb'],
  }
  for (const [key, [light, dark]] of Object.entries(expect)) {
    assert.equal(TOKENS[key]?.light, light, `${key} 浅色值不符`)
    assert.equal(TOKENS[key]?.dark, dark, `${key} 深色值不符`)
  }
})

test('圆角与字体令牌取自主题包', () => {
  assert.equal(SCALARS['radius-xs'], '4px')
  assert.equal(SCALARS['radius-sm'], '8px')
  assert.equal(SCALARS['radius-md'], '12px')
  assert.equal(SCALARS['radius-lg'], '16px')
  assert.equal(SCALARS['radius-xl'], '20px')
  assert.equal(SCALARS['radius-panel'], '28px')
  assert.ok(SCALARS['font-text']?.includes('PingFang SC'))
  assert.ok(SCALARS['font-code']?.includes('SF Mono'))
  assert.equal(SCALARS['ease-in-out'], 'cubic-bezier(.4, 0, .2, 1)')
})

test('令牌 CSS 同时给出浅色与深色两套', () => {
  const css = tokenCss()
  assert.ok(css.includes(':root {'))
  assert.ok(css.includes('@media (prefers-color-scheme: dark)'))
  assert.ok(css.includes('--dsh-bg-base: #fff;'))
  assert.ok(css.includes('--dsh-bg-base: #151517;'))
  assert.ok(css.includes(':root[data-theme="dark"]'))
})

test('组件样式不引用任何 DSH 宿主变量', () => {
  const css = componentCss()
  assert.equal(css.match(/var\(--dsw-/g), null)
  assert.equal(css.match(/var\(--dsh-font-family/g), null)
})

test('完整样式表不依赖脚本或外链', () => {
  const css = themeCss()
  assert.equal(css.match(/@import/g), null)
  assert.equal(css.match(/url\(\s*['"]?https?:/g), null)
  assert.equal(css.match(/<script/g), null)
})

test('用户气泡视觉对齐 DSH：底色 / 圆角 / 内距 / 行高', () => {
  const css = componentCss()
  const block = /\.bubble\s*\{([^}]*)\}/.exec(css)?.[1] ?? ''
  assert.ok(block.includes('background: var(--dsh-bubble)'), '气泡底色应取 specific-bubble')
  assert.ok(block.includes('border-radius: var(--dsh-radius-xl)'), '气泡圆角应为 radius-xl(20px)')
  assert.ok(block.includes('padding: 10px 16px'), '气泡内距应为 10px 16px')
  assert.ok(block.includes('line-height: 22px'), '气泡行高应为 22px')
})

test('助手正文排版对齐 DSH markdown-base：14px / 24px', () => {
  const css = componentCss()
  const block = /\.md\s*\{([^}]*)\}/.exec(css)?.[1] ?? ''
  assert.ok(block.includes('font-size: 14px'))
  assert.ok(block.includes('line-height: 24px'))
})

test('代码块排版对齐 DSH markdown-code-block：11px / 19px', () => {
  const css = componentCss()
  const block = /\.code-block pre\s*\{([^}]*)\}/.exec(css)?.[1] ?? ''
  assert.ok(block.includes('font-size: 11px'))
  assert.ok(block.includes('line-height: 19px'))
})

test('内容宽度对齐 DSH：748px 居中，气泡最宽 82%', () => {
  const css = componentCss()
  assert.ok(/\.doc\s*\{[^}]*max-width: 748px/.test(css))
  assert.ok(/\.bubble\s*\{[^}]*max-width: min\(calc\(748px \* \.702\), 82%\)/.test(css))
})

test('高亮色在深浅两套下都达到小字可读对比度（≥ 4.5:1）', () => {
  const lightBg = TOKENS['markdown-code-block']?.light
  const darkBg = TOKENS['markdown-code-block']?.dark
  assert.ok(lightBg && darkBg)
  for (const [name, value] of Object.entries(SYNTAX)) {
    const lc = contrast(value.light, lightBg!)
    const dc = contrast(value.dark, darkBg!)
    assert.ok(lc >= 4.5, `${name} 浅色对比度 ${lc.toFixed(2)}:1 低于 4.5`)
    assert.ok(dc >= 4.5, `${name} 深色对比度 ${dc.toFixed(2)}:1 低于 4.5`)
  }
})

test('正文主色在深浅两套下都有足够对比度', () => {
  const lightBg = TOKENS['bg-base']?.light
  const darkBg = TOKENS['bg-base']?.dark
  assert.ok(contrast(TOKENS['label-primary']!.light, lightBg!) >= 7)
  assert.ok(contrast(TOKENS['label-primary']!.dark, darkBg!) >= 7)
  assert.ok(contrast(TOKENS['label-secondary']!.light, lightBg!) >= 4.5)
  assert.ok(contrast(TOKENS['label-secondary']!.dark, darkBg!) >= 4.5)
})

test('用户气泡文字在气泡底色上可读', () => {
  assert.ok(contrast(TOKENS['label-primary']!.light, TOKENS['bubble']!.light) >= 7)
  assert.ok(contrast(TOKENS['label-primary']!.dark, TOKENS['bubble']!.dark) >= 7)
})
