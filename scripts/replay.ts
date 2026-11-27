/**
 * 真实会话回放脚本：把一份 DSH 会话日志（.jsonl.zstd）跑成 HTML。
 *
 * 用途：阶段一不依赖 DSH 运行时，但要能证明「真数据也吃得下」。
 * 只读日志、只写 .html（DESIGN 9.0：任何路径都不生成 .md / .json）。
 *
 * 用法：
 *   node --experimental-strip-types scripts/replay.ts <session.v4.jsonl.zstd> [outDir]
 */

import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

import { exportSession } from '../src/host/index.ts'
import type { RawEvent } from '../src/host/events.ts'

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])

/** 一个物理文件是多帧 zstd 首尾相接，逐帧解压再拼接。 */
export function decompressFrames(buf: Buffer): string {
  const starts: number[] = []
  let p = buf.indexOf(ZSTD_MAGIC)
  while (p !== -1) {
    starts.push(p)
    p = buf.indexOf(ZSTD_MAGIC, p + 4)
  }
  const parts: Buffer[] = []
  for (let i = 0; i < starts.length; i++) {
    const start = starts[i] ?? 0
    const end = i + 1 < starts.length ? (starts[i + 1] ?? buf.length) : buf.length
    try {
      parts.push(zlib.zstdDecompressSync(buf.subarray(start, end)))
    } catch {
      // 未写完的尾帧：跳过而不是整份失败
    }
  }
  return Buffer.concat(parts).toString('utf8')
}

export function parseEvents(text: string): RawEvent[] {
  const events: RawEvent[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const parsed = JSON.parse(line) as RawEvent
      if (typeof parsed.type === 'string' && parsed.type !== 'session') events.push(parsed)
    } catch {
      // 坏行忽略；日志里可能混有半行
    }
  }
  return events
}

/** 从 header 行取会话 id 与创建时间。 */
export function parseHeader(text: string): { id?: string; createdAt?: number } {
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const parsed = JSON.parse(line) as { type?: string; id?: string; createdAt?: number }
      if (parsed.type === 'session') return { id: parsed.id, createdAt: parsed.createdAt }
    } catch {
      /* ignore */
    }
  }
  return {}
}

function main(): void {
  const [, , input, outDirArg] = process.argv
  if (!input) {
    console.error('用法：node --experimental-strip-types scripts/replay.ts <session.v4.jsonl.zstd> [outDir]')
    process.exit(1)
  }
  const here = path.dirname(fileURLToPath(import.meta.url))
  const outDir = outDirArg ?? path.join(here, '..', '.out')
  fs.mkdirSync(outDir, { recursive: true })

  const text = decompressFrames(fs.readFileSync(input))
  const header = parseHeader(text)
  const events = parseEvents(text)
  const exportedAt = Date.now()

  console.log(`事件 ${events.length} 条，会话 ${header.id ?? '(unknown)'}`)

  for (const preset of ['conversation', 'process', 'full'] as const) {
    const started = Date.now()
    const out = exportSession({
      events,
      preset,
      exportedAt,
      meta: { timeZone: 'Asia/Shanghai' },
      projectOptions: { sessionId: header.id ?? '' },
    })
    const file = path.join(outDir, out.filename.replace(/\.html$/, `-${preset}.html`))
    fs.writeFileSync(file, out.html)

    const kb = (out.html.length / 1024).toFixed(1)
    const scripts = (out.html.match(/<script/gi) ?? []).length
    const details = (out.html.match(/<details/g) ?? []).length
    console.log(
      `${preset.padEnd(13)} ${kb.padStart(8)} KB  ` +
        `轮 ${String(out.render.turns).padStart(3)}  消息 ${String(out.render.messages).padStart(4)}  ` +
        `工具 ${String(out.render.toolCalls).padStart(4)}  折叠 ${String(details).padStart(4)}  ` +
        `脱敏 ${String(out.redaction.total).padStart(3)}  script ${scripts}  ` +
        `耗时 ${Date.now() - started}ms`,
    )
    console.log(`              → ${file}`)
  }
}

/**
 * 入口判断：只比较 pathname 会在中文路径下失配（URL 被百分号编码），
 * 所以两边都用 fileURLToPath 归一后再比。
 */
function isMain(): boolean {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return path.resolve(fileURLToPath(import.meta.url)) === path.resolve(entry)
  } catch {
    return false
  }
}

if (isMain()) main()
