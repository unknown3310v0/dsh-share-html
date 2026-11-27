/**
 * 设计令牌快照 —— 由 scripts/snapshot-tokens.mjs 生成，**不要手改**。
 *
 * 来源：@deepseek-ai/dsh-client-ui-theme v0.2.2-rc.5
 * 生成时间：2026-11-25T09:29:28.973Z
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
  'bg-base': { light: '#fff', dark: '#151517' },
  'bg-layer-1': { light: '#fff', dark: '#232324' },
  'bg-layer-2': { light: '#fff', dark: '#2c2c2e' },
  'bg-layer-3': { light: '#fff', dark: '#353638' },
  'bg-overlay': { light: '#e9ecf2', dark: '#61666b' },
  'border-l1': { light: '#0000000a', dark: '#ffffff0f' },
  'border-l2': { light: '#0000001a', dark: '#ffffff1f' },
  'border-l3': { light: '#0000001f', dark: '#ffffff29' },
  'border-l4': { light: '#00000029', dark: '#fff3' },
  'label-primary': { light: '#0f1115', dark: '#f9fafb' },
  'label-secondary': { light: '#61666b', dark: '#cfd3d6' },
  'label-tertiary': { light: '#81858c', dark: '#adb2b8' },
  'label-caption': { light: '#adb2b8', dark: '#81858c' },
  'label-on-color': { light: '#fff', dark: '#fff' },
  'brand-text': { light: '#0f1115', dark: '#f9fafb' },
  'link': { light: '#4176e6', dark: '#7aaaff' },
  'markdown-code-block': { light: '#f9fafb', dark: '#1b1b1c' },
  'markdown-code-block-banner': { light: '#f9fafb', dark: '#2c2c2e' },
  'markdown-inline-code': { light: '#fafafa', dark: '#292929' },
  'markdown-tag': { light: '#f1f3f5', dark: '#2c2c2e' },
  'markdown-citation': { light: '#ebeef2', dark: '#353638' },
  'state-success-primary': { light: '#22c55e', dark: '#22c55e' },
  'state-error-primary': { light: '#ec1313', dark: '#f25a5a' },
  'state-warn-primary': { light: '#f59e0b', dark: '#f59e0b' },
  'state-done-primary': { light: '#7c3aed', dark: '#a78bfa' },
  'interactive-bg-hover': { light: '#2631480f', dark: '#ffffff14' },
  'button-primary-fill': { light: '#0f1115', dark: '#f9fafb' },
  'button-primary-hover': { light: '#43454a', dark: '#ebeef2' },
  'bg-mask-2': { light: '#0000001f', dark: '#0003' },
  'bg-skeleton': { light: '#0000000a', dark: '#ffffff14' },
  'tooltip-bg': { light: '#2c2c2e', dark: '#43454a' },
  'tooltip-label': { light: '#fff', dark: '#fff' },
  'toast-bg': { light: '#353638', dark: '#43454a' },
  'toast-label': { light: '#fff', dark: '#fff' },
  'bubble': { light: '#edf3fe', dark: '#2c2c2e' },
  'bubble_highlight': { light: '#d3e2ff', dark: '#43454a' },
  'input_major': { light: '#fff', dark: '#2c2c2e' },
  'tip': { light: '#f5f6f7', dark: '#353638' },
}

/** 非颜色令牌（不随主题切换） */
export const SCALARS: Record<string, string> = {
  'radius-xs': '4px',
  'radius-sm': '8px',
  'radius-md': '12px',
  'radius-lg': '16px',
  'radius-xl': '20px',
  'radius-panel': '28px',
  'ease-in-out': 'cubic-bezier(.4, 0, .2, 1)',
  'duration': '.2s',
  'duration-fast': '.1s',
  'font-text': '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Helvetica Neue", Helvetica, Arial, sans-serif',
  'font-code': '"SF Mono", "JetBrains Mono", "Fira Code", Consolas, "Liberation Mono", Menlo, Courier, "PingFang SC", "Microsoft YaHei"',
}

/** 快照来源版本，写进 HTML 的 meta 便于日后追溯。 */
export const THEME_VERSION = '0.2.2-rc.5'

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
