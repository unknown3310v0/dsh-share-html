/**
 * 极简语法高亮 tokenizer（DESIGN 5.4：覆盖 js/ts/python/json/bash/html/css 等）。
 *
 * 实现取舍：
 * - **单遍扫描 + 输出已转义片段**：每个输出片段都经过 `esc` 或本身就是字面量，
 *   因此高亮器永远不会把代码里的 `<script>` 变成标签。
 * - **一个通用 tokenizer + 语言关键字表**：没有为每种语言写一个解析器。
 *   极简的好处是永不错位、永不抛异常；代价是某些边角语法着色不精确——可以接受。
 * - **未知语言不猜**：返回纯转义文本。
 */

import { esc } from './md.ts'

/** 语言显示名（代码块左上角横幅）。 */
export const LANG_LABEL: Record<string, string> = {
  js: 'JavaScript', javascript: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript',
  jsx: 'JSX', ts: 'TypeScript', typescript: 'TypeScript', tsx: 'TSX',
  py: 'Python', python: 'Python', json: 'JSON', jsonc: 'JSON', json5: 'JSON',
  bash: 'Bash', sh: 'Shell', shell: 'Shell', zsh: 'Shell', console: 'Console',
  html: 'HTML', xml: 'XML', svg: 'SVG', css: 'CSS', scss: 'SCSS', less: 'Less',
  go: 'Go', golang: 'Go', rust: 'Rust', rs: 'Rust', java: 'Java', kotlin: 'Kotlin', kt: 'Kotlin',
  c: 'C', h: 'C', cpp: 'C++', 'c++': 'C++', hpp: 'C++', cs: 'C#', csharp: 'C#',
  rb: 'Ruby', ruby: 'Ruby', php: 'PHP', swift: 'Swift', sql: 'SQL', yaml: 'YAML', yml: 'YAML',
  toml: 'TOML', ini: 'INI', md: 'Markdown', markdown: 'Markdown', diff: 'Diff', patch: 'Diff',
  dockerfile: 'Dockerfile', docker: 'Dockerfile', makefile: 'Makefile', make: 'Makefile',
  lua: 'Lua', perl: 'Perl', r: 'R', scala: 'Scala', dart: 'Dart', vue: 'Vue', svelte: 'Svelte',
  text: 'Text', txt: 'Text', plain: 'Text', plaintext: 'Text', log: 'Log',
  powershell: 'PowerShell', ps1: 'PowerShell', psm1: 'PowerShell', bat: 'Batch', cmd: 'Batch',
}

/** 关键字表：语言族 → 关键字集合。 */
const KEYWORDS: Record<string, string[]> = {
  c: `auto break case char const continue default do double else enum extern float for goto if inline int long register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while _Bool _Complex _Imaginary`.split(' '),
  cpp: `alignas alignof and and_eq asm auto bitand bitor bool break case catch char char16_t char32_t class compl const constexpr const_cast continue decltype default delete do double dynamic_cast else enum explicit export extern false float for friend goto if inline int long mutable namespace new noexcept not not_eq nullptr operator or or_eq private protected public register reinterpret_cast return short signed sizeof static static_assert static_cast struct switch template this throw true try typedef typeid typename union unsigned using virtual void volatile wchar_t while xor xor_eq override final`.split(' '),
  js: `async await break case catch class const continue debugger default delete do else export extends false finally for from function get if implements import in instanceof interface let new null of return set static super switch this throw true try typeof undefined var void while with yield`.split(' '),
  ts: `abstract any as asserts async await bigint boolean break case catch class const constructor continue declare default delete do else enum export extends false finally for from function get global if implements import in infer instanceof interface is keyof let namespace never new null number object of override private protected public readonly record return satisfies set static string super switch symbol this throw true try type typeof undefined unique unknown var void while yield`.split(' '),
  py: `and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return True try while with yield match case self`.split(' '),
  go: `break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var nil true false iota`.split(' '),
  rust: `as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while`.split(' '),
  java: `abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public return short static strictfp super switch synchronized this throw throws transient try void volatile while var record sealed permits yield true false null`.split(' '),
  sh: `if then else elif fi for while until do done case esac function in select return exit local export readonly declare unset shift source eval exec trap set echo cd`.split(' '),
  sql: `select from where insert into values update set delete create table alter drop index view join left right inner outer full on group by order having limit offset union all distinct as and or not null is in like between exists case when then else end primary key foreign references default constraint unique check begin commit rollback transaction`.split(' '),
  css: `important media supports keyframes font-face import charset`.split(' '),
  ruby: `alias and begin break case class def defined do else elsif end ensure false for if in module next nil not or redo rescue retry return self super then true undef unless until when while yield`.split(' '),
  php: `abstract and array as break callable case catch class clone const continue declare default do echo else elseif empty enddeclare endfor endforeach endif endswitch endwhile eval exit extends final finally fn for foreach function global goto if implements include include_once instanceof insteadof interface isset list match namespace new null or print private protected public readonly require require_once return static switch throw trait true false try unset use var while xor yield`.split(' '),
  lua: `and break do else elseif end false for function goto if in local nil not or repeat return then true until while`.split(' '),
  r: `if else repeat while function for in next break TRUE FALSE NULL Inf NaN NA`.split(' '),
  kotlin: `as break class continue do else false for fun if in interface is null object package return super this throw true try typealias typeof val var when while by catch constructor delegate dynamic field file finally get import init param property receiver set setparam where actual abstract annotation companion const crossinline data enum expect external final infix inline inner internal lateinit noinline open operator out override private protected public reified sealed suspend tailrec vararg`.split(' '),
  swift: `associatedtype class deinit enum extension fileprivate func import init inout internal let open operator private protocol public static struct subscript typealias var break case continue default defer do else fallthrough for guard if in repeat return switch where while as catch false is nil rethrows super self Self throw throws true try`.split(' '),
  dart: `abstract as assert async await break case catch class const continue covariant default deferred do dynamic else enum export extends extension external factory false final finally for Function get hide if implements import in interface is late library mixin new null on operator part required rethrow return set show static super switch sync this throw true try typedef var void while with yield`.split(' '),
  diff: [],
}

/** 语言 → 关键字族别名。 */
const FAMILY: Record<string, string> = {
  js: 'js', javascript: 'js', mjs: 'js', cjs: 'js', jsx: 'js',
  ts: 'ts', typescript: 'ts', tsx: 'ts',
  py: 'py', python: 'py',
  go: 'go', golang: 'go',
  rust: 'rust', rs: 'rust',
  java: 'java', kotlin: 'kotlin', kt: 'kotlin',
  c: 'c', h: 'c',
  cpp: 'cpp', 'c++': 'cpp', hpp: 'cpp', cc: 'cpp',
  cs: 'java', csharp: 'java',
  rb: 'ruby', ruby: 'ruby', php: 'php', swift: 'swift', dart: 'dart',
  sh: 'sh', bash: 'sh', shell: 'sh', zsh: 'sh', console: 'sh',
  sql: 'sql', css: 'css', scss: 'css', less: 'css',
  lua: 'lua', r: 'r',
}

/** 有字符串字面量的语言族。 */
const STRING_LANGS = new Set(['js', 'ts', 'py', 'go', 'rust', 'java', 'kotlin', 'c', 'cpp', 'ruby', 'php', 'swift', 'dart', 'lua', 'r', 'sh', 'css'])

class Out {
  private parts: string[] = []
  push(text: string): void {
    this.parts.push(text)
  }
  text(raw: string): void {
    this.parts.push(esc(raw))
  }
  span(cls: string, raw: string): void {
    if (!raw) return
    this.parts.push(`<span class="tok-${cls}">${esc(raw)}</span>`)
  }
  toString(): string {
    return this.parts.join('')
  }
}

/** 主入口：返回已转义的 HTML 片段。未知语言走纯转义。 */
export function highlightCode(code: string, lang: string): string {
  const key = lang.toLowerCase().replace(/^language-/, '')
  if (!key) return esc(code)

  if (key === 'diff' || key === 'patch') return highlightDiff(code)
  if (key === 'html' || key === 'xml' || key === 'svg' || key === 'vue' || key === 'svelte') return highlightMarkup(code)
  if (key === 'json' || key === 'jsonc' || key === 'json5') return highlightJson(code)
  if (key === 'yaml' || key === 'yml' || key === 'toml' || key === 'ini') return highlightKeyValue(code)
  if (key === 'md' || key === 'markdown') return esc(code)

  const family = FAMILY[key]
  if (!family) return esc(code)
  return highlightGeneric(code, family, key)
}

// ---------------------------------------------------------------------------

function highlightDiff(code: string): string {
  const out = new Out()
  for (const line of code.split('\n')) {
    const cls = line.startsWith('+++') || line.startsWith('---')
      ? 'diff-meta'
      : line.startsWith('+')
        ? 'diff-add'
        : line.startsWith('-')
          ? 'diff-del'
          : line.startsWith('@@')
            ? 'diff-hunk'
            : ''
    if (cls) out.span(cls, line)
    else out.text(line)
    out.push('\n')
  }
  const html = out.toString()
  return html.endsWith('\n') ? html.slice(0, -1) : html
}

function highlightMarkup(code: string): string {
  const out = new Out()
  const re = /(<!--[\s\S]*?-->)|(<\/?)([A-Za-z][\w:.-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)(\s*\/?>)|([^<]+)/g
  let m: RegExpExecArray | null
  let consumed = 0
  while ((m = re.exec(code)) !== null) {
    if (m.index > consumed) out.text(code.slice(consumed, m.index))
    consumed = m.index + m[0].length
    if (m[1]) {
      out.span('comment', m[1])
    } else if (m[2]) {
      out.span('punct', m[2])
      out.span('tag', m[3] ?? '')
      const attrs = m[4] ?? ''
      const attrRe = /([^\s=]+)(\s*=\s*)("[^"]*"|'[^']*'|[^\s>]+)/g
      let a: RegExpExecArray | null
      let ac = 0
      while ((a = attrRe.exec(attrs)) !== null) {
        if (a.index > ac) out.text(attrs.slice(ac, a.index))
        ac = a.index + a[0].length
        out.span('attr', a[1] ?? '')
        out.span('punct', a[2] ?? '')
        out.span('string', a[3] ?? '')
      }
      if (ac < attrs.length) out.text(attrs.slice(ac))
      out.span('punct', m[5] ?? '')
    } else if (m[6]) {
      out.text(m[6])
    }
  }
  if (consumed < code.length) out.text(code.slice(consumed))
  return out.toString()
}

function highlightJson(code: string): string {
  const out = new Out()
  const re = /("(?:[^"\\]|\\.)*")(\s*:)?|(-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)|\b(true|false|null)\b|([{}[\],:])|(\s+)|([^\s{}[\],:"]+)/g
  let m: RegExpExecArray | null
  let consumed = 0
  while ((m = re.exec(code)) !== null) {
    if (m.index > consumed) out.text(code.slice(consumed, m.index))
    consumed = m.index + m[0].length
    if (m[1]) {
      if (m[2]) {
        out.span('key', m[1])
        out.span('punct', m[2])
      } else {
        out.span('string', m[1])
      }
    } else if (m[3]) out.span('number', m[3])
    else if (m[4]) out.span('keyword', m[4])
    else if (m[5]) out.span('punct', m[5])
    else if (m[6]) out.text(m[6])
    else if (m[7]) out.span('comment', m[7])
  }
  if (consumed < code.length) out.text(code.slice(consumed))
  return out.toString()
}

function highlightKeyValue(code: string): string {
  const out = new Out()
  for (const line of code.split('\n')) {
    const hash = /^(\s*#.*)$/.exec(line)
    const kv = /^(\s*)([\w.$-]+)(\s*[:=]\s*)(.*)$/.exec(line)
    const dash = /^(\s*-\s)(.*)$/.exec(line)
    if (hash) {
      out.span('comment', hash[1] ?? '')
    } else if (dash && !line.includes(':')) {
      out.span('punct', dash[1] ?? '')
      out.text(dash[2] ?? '')
    } else if (kv) {
      out.text(kv[1] ?? '')
      out.span('key', kv[2] ?? '')
      out.span('punct', kv[3] ?? '')
      const value = kv[4] ?? ''
      if (/^["'].*["']$/.test(value)) out.span('string', value)
      else if (/^-?\d+(\.\d+)?$/.test(value)) out.span('number', value)
      else if (/^(true|false|null|yes|no)$/i.test(value)) out.span('keyword', value)
      else out.text(value)
    } else {
      out.text(line)
    }
    out.push('\n')
  }
  const html = out.toString()
  return html.endsWith('\n') ? html.slice(0, -1) : html
}

/** 通用 tokenizer：注释、字符串、数字、关键字、模板字面量。 */
function highlightGeneric(code: string, family: string, langKey: string): string {
  const keywords = new Set(KEYWORDS[family] ?? [])
  const out = new Out()
  const hasString = STRING_LANGS.has(family)
  const lineComment = family === 'py' || family === 'sh' || family === 'r' || family === 'ruby'
    ? '#'
    : family === 'sql' || family === 'lua'
      ? '--'
      : '//'
  const blockComment = family === 'sql' || family === 'lua' ? null : ['/*', '*/']
  const hashCommentOnly = family === 'py' || family === 'r' || family === 'sh' || family === 'ruby'

  // PowerShell / bash 的 $var、CSS 的 @rule 单独处理
  let i = 0
  while (i < code.length) {
    const ch = code[i] ?? ''
    const rest = code.slice(i, i + 2)

    // 行注释
    if (rest.startsWith(lineComment) && !(hashCommentOnly && ch === '#' && i > 0 && /[\w$]/.test(code[i - 1] ?? ''))) {
      const nl = code.indexOf('\n', i)
      const end = nl === -1 ? code.length : nl
      out.span('comment', code.slice(i, end))
      i = end
      continue
    }

    // 块注释
    if (blockComment && rest.startsWith(blockComment[0])) {
      const close = code.indexOf(blockComment[1], i + 2)
      const end = close === -1 ? code.length : close + 2
      out.span('comment', code.slice(i, end))
      i = end
      continue
    }

    // 字符串
    if (hasString && (ch === '"' || ch === "'" || (ch === '`' && (family === 'js' || family === 'ts')))) {
      let j = i + 1
      while (j < code.length) {
        const c = code[j]
        if (c === '\\') {
          j += 2
          continue
        }
        if (c === ch) {
          j++
          break
        }
        // 单行字符串遇到换行就断（避免一个未闭合引号把后面全吞掉）
        if (c === '\n' && ch !== '`') break
        j++
      }
      out.span('string', code.slice(i, j))
      i = j
      continue
    }

    // Python 三引号已是字符串的简化处理：交给上面的逻辑（不够精确但不会崩）
    if (family === 'py' && rest === '"""') {
      const close = code.indexOf('"""', i + 3)
      const end = close === -1 ? code.length : close + 3
      out.span('string', code.slice(i, end))
      i = end
      continue
    }

    // Rust 生命周期 / 属性
    if (ch === '#' && (family === 'rust' || family === 'c' || family === 'cpp' || family === 'ts' || family === 'css')) {
      const m = /^#[A-Za-z_][\w-]*/.exec(code.slice(i))
      if (m) {
        out.span('meta', m[0])
        i += m[0].length
        continue
      }
    }

    // 数字
    if (/[0-9]/.test(ch) && !/[\w$]/.test(code[i - 1] ?? '')) {
      const m = /^(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)n?/.exec(code.slice(i))
      if (m) {
        out.span('number', m[0])
        i += m[0].length
        continue
      }
    }

    // 标识符 / 关键字
    if (/[A-Za-z_$\u00a0-\uffff]/.test(ch)) {
      const m = /^[A-Za-z0-9_$\u00a0-\uffff]+/.exec(code.slice(i))
      if (m) {
        const word = m[0]
        const after = code.slice(i + word.length).match(/^\s*\(/)?.[0]
        if (keywords.has(word)) out.span('keyword', word)
        else if (family === 'css' && word.startsWith('@')) out.span('meta', word)
        else if (family === 'sh' && (word === 'echo' || word === 'cd' || word === 'export')) out.span('keyword', word)
        else if (after && !['if', 'for', 'while'].includes(word)) out.span('fn', word)
        else out.text(word)
        i += word.length
        continue
      }
    }

    // CSS：属性名冒号前的标识符已由上面处理；选择器里的 . # 保持原样
    out.text(ch)
    i++
  }
  void langKey
  return out.toString()
}
