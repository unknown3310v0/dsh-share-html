/**
 * 阶段一统一出口：事件 → HTML。
 *
 * 这条链就是 DESIGN 3.1 的数据流，只是把 IO（读事件、写文件）留在外面：
 *   project → applySharePolicy → redact → renderHtml
 *
 * 四个环节都是纯函数，因此在任何环境都能跑单测（DESIGN 阶段一验收）。
 */

import type { SessionModel } from './model.ts'
import { project, type ProjectOptions } from './project.ts'
import { applySharePolicy, shareOptions, type Preset, type ShareOptions, type PolicyStats } from './policy.ts'
import { redact as redactModel, type RedactOptions, type RedactStats } from './redact.ts'
import { renderHtml, shareFilename, type RenderMeta, type RenderResult } from './html.ts'
import type { RawEvent } from './events.ts'

export const VERSION = '0.7.0'

export interface ExportInput {
  events: readonly RawEvent[]
  preset?: Preset
  options?: Partial<ShareOptions>
  redactOptions?: RedactOptions
  projectOptions?: Omit<ProjectOptions, 'exportedAt'>
  meta?: Omit<RenderMeta, 'exportedAt' | 'redactions' | 'redacted' | 'preset' | 'version'>
  /** 导出时刻（由调用方注入，保持纯函数） */
  exportedAt: number
}

export interface ExportOutput {
  html: string
  filename: string
  /** 裁剪前的完整模型（调试用，不参与产物） */
  model: SessionModel
  policy: PolicyStats
  redaction: RedactStats
  render: RenderResult['stats']
  warnings: string[]
}

/** 端到端：事件数组 → 单文件 HTML + 规范文件名。 */
export function exportSession(input: ExportInput): ExportOutput {
  const preset = input.preset ?? 'conversation'
  const opts = shareOptions(preset, input.options ?? {})
  const exportedAt = input.exportedAt

  const model = project(input.events, {
    ...(input.projectOptions ?? {}),
    exportedAt,
    ...(input.projectOptions?.title ? { title: input.projectOptions.title } : {}),
  })

  const { model: pruned, stats: policy } = applySharePolicy(model, opts)

  const redacted = opts.redact
    ? redactModel(pruned, input.redactOptions ?? {})
    : { model: pruned, stats: { hits: {}, total: 0, mode: (input.redactOptions?.mode ?? 'mask') as RedactStats['mode'] } }

  const warnings: string[] = []
  if (policy.truncated > 0) warnings.push(`${policy.truncated} block(s) truncated by share policy`)
  if (!opts.redact) warnings.push('unredacted')

  const render = renderHtml(redacted.model, {
    ...(input.meta ?? {}),
    version: VERSION,
    preset,
    redactions: redacted.stats.total,
    redacted: opts.redact,
    exportedAt,
    warnings,
    // 三个「形态」开关由 include 决定，**放在 meta 之后**：调用方不该通过
    // meta 绕过策略层直接改形态，否则界面开关与产物又会对不上。
    finalAnswerOnly: opts.include.finalAnswerOnly,
    foldProcess: opts.include.foldProcess,
    // 耗时归「模型信息」：modelDuration 已由 normalizeInclude 收敛成 modelMeta。
    modelDuration: opts.include.modelDuration,
    // 对话档的「只留最终答案」要能被用户的显式选择覆盖，
    // 所以把这两个开关一并交给渲染层判定（见 html.ts 的 visibleRows）。
    reasoning: opts.include.reasoning,
    toolCalls: opts.include.toolCalls,
  })
  return {
    html: render.html,
    filename: shareFilename(redacted.model, exportedAt, input.meta?.timeZone),
    model,
    policy,
    redaction: redacted.stats,
    render: render.stats,
    warnings: render.warnings,
  }
}

export { project } from './project.ts'
export { applySharePolicy, shareOptions, presetInclude } from './policy.ts'
export { redact, redactText } from './redact.ts'
export { renderHtml, shareFilename } from './html.ts'
export { renderMarkdown } from './md.ts'
export { themeCss } from './theme.ts'
export type { SessionModel, Block, Message, Turn, FileMeta } from './model.ts'
export type { RawEvent } from './events.ts'
