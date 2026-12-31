/** M5：Markdown 渲染器。重点是「恶意 HTML 被完全转义」与常见语法正确。 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { esc, renderMarkdown, safeHref } from '../src/host/md.ts'
import { highlightCode } from '../src/host/highlight.ts'

// ---------------------------------------------------------------------------
// 安全：这一组是硬要求（DESIGN 9.6）
// ---------------------------------------------------------------------------

const XSS_PAYLOADS = [
  '<img src=x onerror=alert(1)>',
  '<script>alert(1)</script>',
  '<script src="//evil.example.com/x.js"></script>',
  '<iframe src="javascript:alert(1)"></iframe>',
  '<svg/onload=alert(1)>',
  '<a href="javascript:alert(1)">click</a>',
  '<div style="background:url(javascript:alert(1))">x</div>',
  '<body onload=alert(1)>',
  '<object data="evil.swf"></object>',
  '<a href="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">x</a>',
]

for (const payload of XSS_PAYLOADS) {
  test(`M5 恶意 HTML 被转义：${payload.slice(0, 32)}`, () => {
    const html = renderMarkdown(payload)
    assert.ok(!/<(script|iframe|svg|img|object|div|body)\b/i.test(html), `产生了真实标签：${html}`)
    assert.ok(!/onerror\s*=/i.test(html) || html.includes('&lt;'), `出现了未转义的事件属性：${html}`)
    assert.ok(!html.includes('javascript:') || !/<a [^>]*href="javascript:/i.test(html))
    // 原文里的尖括号必须以实体形式出现
    assert.ok(html.includes('&lt;') || !payload.includes('<'))
  })
}

test('M5 链接协议白名单：javascript: 降级为纯文本', () => {
  const html = renderMarkdown('[点我](javascript:alert(1))')
  assert.ok(!html.includes('<a '), html)
  assert.ok(html.includes('点我'))
})

test('M5 链接协议白名单：data: 与 file: 不可点', () => {
  for (const href of ['data:text/html,<script>', 'file:///etc/passwd', 'vbscript:x']) {
    const html = renderMarkdown(`[x](${href})`)
    assert.ok(!html.includes('<a '), `${href} 应不可点：${html}`)
  }
})

test('M5 http/https/mailto 可点并带安全属性', () => {
  const html = renderMarkdown('[站点](https://example.com/a?b=1) 和 [信](mailto:a@b.com)')
  assert.ok(html.includes('href="https://example.com/a?b=1"'))
  assert.ok(html.includes('rel="noopener noreferrer"'))
  assert.ok(html.includes('class="ext"'))
  assert.ok(html.includes('href="mailto:a@b.com"'))
})

test('M5 safeHref 判定', () => {
  assert.equal(safeHref('https://a.b'), 'https://a.b')
  assert.equal(safeHref('http://a.b'), 'http://a.b')
  assert.equal(safeHref('mailto:a@b.c'), 'mailto:a@b.c')
  assert.equal(safeHref('#anchor'), '#anchor')
  assert.equal(safeHref('javascript:alert(1)'), null)
  assert.equal(safeHref('JavaScript:alert(1)'), null)
  assert.equal(safeHref('/relative/path'), null)
  assert.equal(safeHref(''), null)
})

test('M5 行内代码里的 HTML 也被转义', () => {
  const html = renderMarkdown('用 `<script>alert(1)</script>` 这段')
  assert.ok(!html.includes('<script'))
  assert.ok(html.includes('&lt;script&gt;'))
})

test('M5 围栏代码里的 HTML 被转义', () => {
  const html = renderMarkdown('```html\n<script>alert(1)</script>\n```')
  // 注意：高亮后尖括号被拆进 <span>，所以不能直接找 '&lt;script&gt;'；
  // 真正要断言的是「不存在真实的 script 标签」。
  assert.ok(!hasRealTag(html, 'script'), html)
  assert.ok(html.includes('&lt;'))
})

test('M5 块引用内的恶意 HTML 同样被转义', () => {
  const html = renderMarkdown('> <img src=x onerror=alert(1)>')
  assert.ok(!html.includes('<img'))
})

test('M5 表格单元格里的 HTML 被转义', () => {
  const html = renderMarkdown('| a | b |\n|---|---|\n| <script>x</script> | 2 |')
  assert.ok(!html.includes('<script'))
})

test('M5 输出中不存在事件属性', () => {
  const nasty = '# <img onerror=x>\n\n- <svg onload=x>\n\n[x](<javascript:void(0)>)'
  const html = renderMarkdown(nasty)
  // 只看真实标签内部有没有 on* 属性；转义后的文本里出现 "onerror=" 是安全的
  for (const tag of html.match(/<[a-zA-Z][^>]*>/g) ?? []) {
    assert.ok(!/\son[a-z]+\s*=/i.test(tag), `标签内出现事件属性：${tag}`)
  }
  // 尖括号必须全部以实体形式出现
  assert.ok(!html.includes('<img') && !html.includes('<svg'))
})

// ---------------------------------------------------------------------------
// 正确性：常见语法
// ---------------------------------------------------------------------------

test('M5 标题 1-6 级', () => {
  const html = renderMarkdown('# a\n\n## b\n\n### c\n\n#### d\n\n##### e\n\n###### f')
  for (let i = 1; i <= 6; i++) assert.ok(html.includes(`<h${i}>`), `缺少 h${i}`)
})

test('M5 段落与软换行', () => {
  const html = renderMarkdown('第一行\n第二行\n\n新段落')
  assert.equal(html, '<p>第一行<br>第二行</p>\n<p>新段落</p>')
})

test('M5 粗体、斜体、删除线、行内代码', () => {
  const html = renderMarkdown('**粗** *斜* ~~删~~ `code`')
  assert.ok(html.includes('<strong>粗</strong>'))
  assert.ok(html.includes('<em>斜</em>'))
  assert.ok(html.includes('<del>删</del>'))
  assert.ok(html.includes('<code>code</code>'))
})

test('M5 代码里的星号不被当成斜体', () => {
  const html = renderMarkdown('`a * b * c`')
  assert.ok(html.includes('<code>a * b * c</code>'))
  assert.ok(!html.includes('<em>'))
})

test('M5 无序列表与有序列表', () => {
  const ul = renderMarkdown('- 一\n- 二')
  assert.ok(ul.includes('<ul>') && ul.includes('<li>一</li>'))
  const ol = renderMarkdown('3. 三\n4. 四')
  assert.ok(ol.includes('<ol start="3">'))
})

test('M5 嵌套列表', () => {
  const html = renderMarkdown('- 外层\n  - 内层\n- 外层2')
  assert.ok(/<li>外层\s*<ul>/.test(html), html)
  assert.ok(html.includes('<li>内层</li>'))
})

test('M5 任务列表', () => {
  const html = renderMarkdown('- [x] 完成\n- [ ] 未完成')
  assert.ok(html.includes('task-done'))
  assert.ok(html.includes('task-box'))
})

test('M5 表格与对齐', () => {
  const html = renderMarkdown('| 左 | 中 | 右 |\n|:--|:-:|--:|\n| 1 | 2 | 3 |')
  assert.ok(html.includes('<table>'))
  assert.ok(html.includes('text-align:left'))
  assert.ok(html.includes('text-align:center'))
  assert.ok(html.includes('text-align:right'))
  assert.ok(html.includes('<td'))
})

test('M5 表格转义竖线', () => {
  const html = renderMarkdown('| a | b |\n|---|---|\n| x \\| y | 2 |')
  assert.ok(html.includes('x | y'))
})

test('M5 围栏代码带语言标签', () => {
  const html = renderMarkdown('```ts\nconst a: number = 1\n```')
  assert.ok(html.includes('class="code-block"'))
  assert.ok(html.includes('TypeScript'))
  assert.ok(html.includes('language-ts'))
})

test('M5 波浪线围栏与更长的反引号围栏', () => {
  const a = renderMarkdown('~~~py\nprint(1)\n~~~')
  assert.ok(a.includes('language-py'))
  const b = renderMarkdown('````md\n```js\nx\n```\n````')
  assert.ok(b.includes('language-md'))
})

test('M5 分隔线', () => {
  assert.ok(renderMarkdown('---').includes('<hr>'))
  assert.ok(renderMarkdown('***').includes('<hr>'))
})

test('M5 块引用', () => {
  const html = renderMarkdown('> 引用一行\n> 引用两行')
  assert.ok(html.includes('<blockquote>'))
  assert.ok(html.includes('引用一行'))
})

test('M5 自动链接 <url>', () => {
  const html = renderMarkdown('见 <https://example.com/x>')
  assert.ok(html.includes('href="https://example.com/x"'))
})

test('M5 esc 覆盖五个危险字符', () => {
  assert.equal(esc(`<>&"'`), '&lt;&gt;&amp;&quot;&#39;')
})

test('M5 空输入返回空串', () => {
  assert.equal(renderMarkdown(''), '')
  assert.equal(renderMarkdown('\n\n\n'), '')
})

test('M5 未闭合围栏不吞掉后面的内容也不崩', () => {
  const html = renderMarkdown('```js\nconst a = 1\n\n后面还有段落')
  assert.ok(html.includes('code-block'))
  assert.ok(html.includes('后面还有段落'))
})

// ---------------------------------------------------------------------------
// 数学公式
// ---------------------------------------------------------------------------

test('M5 数学：行内 $…$ 渲染为 KaTeX 静态 HTML', () => {
  const html = renderMarkdown('能量 $E = mc^2$ 守恒')
  assert.ok(html.includes('<span class="katex">'))
  assert.ok(html.includes('<annotation encoding="application/x-tex">E = mc^2</annotation>'))
  assert.ok(!html.includes('$E = mc^2$'))
})

test('M5 数学：\\(…\\) 与 $$…$$ 行内公式', () => {
  const html = renderMarkdown('行内 \\(\\frac{a}{b}\\) 与 $$x$$')
  assert.equal((html.match(/class="katex"/g) ?? []).length, 2)
  assert.ok(!html.includes('katex-display'))
})

test('M5 数学：块级 $$…$$ 与 \\[…\\]', () => {
  const a = renderMarkdown('$$\n\\int_0^1 x^2 dx = \\frac{1}{3}\n$$')
  assert.ok(a.includes('class="katex-display"'))
  assert.ok(a.includes('display="block"'))
  const b = renderMarkdown('\\[\n\\sum_{i=1}^n i\n\\]')
  assert.ok(b.includes('class="katex-display"'))
})

test('M5 数学：```math 围栏渲染为块级公式', () => {
  const html = renderMarkdown('```math\n\\alpha + \\beta\n```')
  assert.ok(html.includes('class="katex-display"'))
  assert.ok(!html.includes('code-block'))
})

test('M5 数学：`math` 围栏解析失败回退成代码块', () => {
  const html = renderMarkdown('```math\n\\badcommand\n```')
  assert.ok(html.includes('code-block'))
  assert.ok(html.includes('MATH'))
  assert.ok(!html.includes('class="katex"'))
})

test('M5 数学：金额、shell 变量、转义与行内代码里的 $ 不渲染', () => {
  const html = renderMarkdown('$5 and $10；US$18；$HOME/bin:$PATH；\\$5；`$x$`')
  assert.ok(!html.includes('class="katex"'))
  assert.ok(html.includes('$5 and $10'))
  assert.ok(html.includes('$HOME/bin:$PATH'))
  assert.ok(html.includes('；$5；'))
  assert.ok(!html.includes('\\$5'))
  assert.ok(html.includes('<code>$x$</code>'))
})

test('M5 数学：代码围栏里的 $ 不渲染', () => {
  const html = renderMarkdown('```\n$x^2$\n```')
  assert.ok(!html.includes('class="katex"'))
  assert.ok(html.includes('$x^2$'))
})

test('M5 数学：公式里的 Markdown 标记按 TeX 处理', () => {
  const html = renderMarkdown('$A ** B ** C$ 与 $x ~~ y$')
  assert.equal((html.match(/class="katex"/g) ?? []).length, 2)
  assert.ok(!html.includes('<strong>'))
  assert.ok(!html.includes('<del>'))
  // 公式里出现反引号时是 TeX，不是行内代码
  const backtick = renderMarkdown('$$`1`$$')
  assert.ok(backtick.includes('class="katex-display"'))
  assert.ok(!backtick.includes('<code>'))
})

test('M5 数学：$$$ 不是公式', () => {
  assert.ok(!renderMarkdown('$$$10$$$').includes('class="katex"'))
  assert.ok(!renderMarkdown('$$$$\nx\n$$$$').includes('class="katex"'))
})

test('M5 数学：解析失败回退源文本，后续公式仍可识别', () => {
  const bad = renderMarkdown('$\\badcommand$ 结束')
  assert.ok(!bad.includes('class="katex"'))
  assert.ok(bad.includes('\\badcommand'))

  // 与 DSH 一致：失败的 `$` 当作文本，后面的 `$ x $` 仍可成为公式
  const partial = renderMarkdown('$\\frac{$ x $')
  assert.ok(partial.includes('class="katex"'))
  assert.ok(partial.includes('$\\frac{'))
  assert.ok(partial.includes('<annotation encoding="application/x-tex"> x </annotation>'))
})

test('M5 数学：公式里的危险命令不会产生真实链接或图片', () => {
  const html = renderMarkdown('$\\href{javascript:alert(1)}{x}$ 与 $\\includegraphics{https://evil.example/x.png}$')
  assert.ok(html.includes('class="katex"'))
  assert.ok(!/<a\s/i.test(html))
  assert.ok(!/<img\b/i.test(html))
  assert.ok(!/href="javascript:/i.test(html))
  assert.ok(!/src="https?:/i.test(html))
})

test('M5 数学：表格、引用、列表里的公式', () => {
  assert.ok(renderMarkdown('| 公式 |\n|---|\n| $x^2$ |').includes('class="katex"'))
  assert.ok(renderMarkdown('> $$\n> x^2\n> $$').includes('class="katex-display"'))
  assert.ok(renderMarkdown('- 项\n  $$\n  y^2\n  $$').includes('class="katex-display"'))
  const head = renderMarkdown('- $$\n  x^2\n  $$')
  assert.ok(head.includes('class="katex-display"'))
  assert.ok(!head.includes('<li>$$'))
  assert.ok(renderMarkdown('- \\[\n  x^2\n  \\]').includes('class="katex-display"'))
})

test('M5 数学：段落中间的块级公式会结束当前段落', () => {
  const html = renderMarkdown('段落一行\n$$\nx^2\n$$\n段落二行')
  assert.ok(html.includes('<p>段落一行</p>'))
  assert.ok(html.includes('class="katex-display"'))
  assert.ok(html.includes('<p>段落二行</p>'))
})

// ---------------------------------------------------------------------------
// 高亮
// ---------------------------------------------------------------------------

test('M5 高亮：js 关键字与字符串', () => {
  const html = highlightCode('const a = "hi" // 注释', 'js')
  assert.ok(html.includes('tok-keyword">const'))
  assert.ok(html.includes('tok-string">&quot;hi&quot;</span>'))
  assert.ok(html.includes('tok-comment'))
})

test('M5 高亮：python 井号注释', () => {
  const html = highlightCode('def f():\n    return 1  # done', 'python')
  assert.ok(html.includes('tok-keyword">def'))
  assert.ok(html.includes('tok-comment'))
})

test('M5 高亮：json 键与值', () => {
  const html = highlightCode('{"a": 1, "b": true}', 'json')
  assert.ok(html.includes('tok-key">&quot;a&quot;</span>'))
  assert.ok(html.includes('tok-number">1'))
  assert.ok(html.includes('tok-keyword">true'))
})

test('M5 高亮：bash 命令', () => {
  const html = highlightCode('#!/bin/bash\necho "hi"', 'bash')
  assert.ok(html.includes('tok-comment'))
})

test('M5 高亮：diff 加减行', () => {
  const html = highlightCode('+added\n-removed\n context', 'diff')
  assert.ok(html.includes('tok-diff-add'))
  assert.ok(html.includes('tok-diff-del'))
})

test('M5 高亮：html 标签与属性', () => {
  const html = highlightCode('<div class="a">x</div>', 'html')
  assert.ok(html.includes('tok-tag'))
  assert.ok(html.includes('tok-attr'))
  assert.ok(!html.includes('<div class="a">'), '高亮器不能输出真实标签')
})

test('M5 高亮：未知语言不做猜测只转义', () => {
  assert.equal(highlightCode('<b>x</b>', 'brainfuck'), '&lt;b&gt;x&lt;/b&gt;')
})

test('M5 高亮：所有输出都不含未转义的尖括号标签', () => {
  const samples: Array<[string, string]> = [
    ['js', 'const s = "<script>alert(1)</script>"'],
    ['ts', 'type A = "<img onerror=x>"'],
    ['py', 's = "<svg onload=x>"'],
    ['json', '{"k": "<script>x</script>"}'],
    ['html', '<script>alert(1)</script>'],
    ['css', 'a { content: "<script>" }'],
    ['bash', 'echo "<script>alert(1)</script>"'],
    ['yaml', 'k: "<script>"'],
  ]
  for (const [lang, code] of samples) {
    const html = highlightCode(code, lang)
    assert.ok(!/<script|<svg|<img/i.test(html), `${lang} 高亮输出泄漏了标签：${html}`)
  }
})

test('M5 高亮：未闭合字符串不会吞掉全文导致崩溃', () => {
  const html = highlightCode('const a = "unterminated\nconst b = 2', 'js')
  assert.ok(html.includes('const'))
})

/** 判断输出里是否存在「真实」的某个标签（不是被转义/被 span 拆开的文本）。 */
function hasRealTag(html: string, name: string): boolean {
  return new RegExp(`<${name}(\\s|>|/)`, 'i').test(html)
}
