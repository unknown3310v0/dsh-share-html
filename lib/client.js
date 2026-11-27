/**
 * M9 / M10 / M11 — 浏览器半。
 *
 * 结构（照 dsh-plugins/packages/plantuml/lib/client.js 的既有写法）：
 *   - `window.__ModuleLoader__.load({ id, factory })` 挂载，factory 内 `require("react")`
 *   - `exports.name` / `exports.inject` / `exports.apply(ctx)`
 *   - 按钮注册到 `conversation.session.header.actions`（M9）
 *   - 弹窗自己 portal 到 body：该插槽文档写明「overflow is clipped and faded before the
 *     utilities, so overlays must portal」
 *   - 下载用 Blob + `<a download>`（M11），不经过任何服务端
 *
 * 与 Host 的通信走 `ctx.remote` 不可用时的退化路径：直接用 `ctx.get('connection')`
 * 拿到的 RPC 若不存在，则回退到插件自己的 `host.call`（动态半侧）或抛可读错误。
 * 这里刻意把传输层收在 `callHost()` 一个函数里，换传输只改这一处。
 */
window.__ModuleLoader__.load({
  id: 'dsh-share-html',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    var React = require('react')
    var h = React.createElement
    var useState = React.useState
    var useEffect = React.useEffect
    var useMemo = React.useMemo
    var useRef = React.useRef

    var SLOT_ACTIONS = 'conversation.session.header.actions'

    // ---- 令牌：与导出产物同源（DSH 宿主内它们本来就有效，可直接引用变量） ------
    var RADIUS_SM = 'var(--dsw-radius-sm, 8px)'
    var RADIUS_MD = 'var(--dsw-radius-md, 12px)'
    var RADIUS_LG = 'var(--dsw-radius-lg, 16px)'
    var RADIUS_XL = 'var(--dsw-radius-xl, 20px)'
    var LABEL = 'var(--dsw-alias-label-primary, #0f1115)'
    var LABEL_2 = 'var(--dsw-alias-label-secondary, #61666b)'
    var LABEL_3 = 'var(--dsw-alias-label-tertiary, #81858c)'
    var BORDER_2 = 'var(--dsw-alias-border-l2, #0000001a)'
    var BORDER_3 = 'var(--dsw-alias-border-l3, #0000001f)'
    var BG_LAYER_2 = 'var(--dsw-alias-bg-layer-2, #fff)'
    var BG_LAYER_3 = 'var(--dsw-alias-bg-layer-3, #fff)'
    var MASK_2 = 'var(--dsw-alias-bg-mask-2, #0000001f)'
    var LINK = 'var(--dsw-alias-link, #4176e6)'
    var DANGER = 'var(--dsw-alias-state-error-primary, #ec1313)'
    var WARN = 'var(--dsw-alias-state-warn-primary, #f59e0b)'
    var FONT_TEXT = 'var(--dsw-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif)'
    var FONT_CODE = 'var(--ds-font-family-code, "SF Mono", Menlo, monospace)'

    // ---- 传输层（唯一入口） ---------------------------------------------------
    // 包形式插件经 Connection 的通用 RPC 与 Host 通信（走共享 /api 通道）：
    //   ctx.connection.rpc.call('/api', 'share-html/<method>', payload)
    // 返回值是 { ok: true, value } | { ok: false, error }。
    // 业务错误在 value 里以 { __error } 形状返回，这里统一转成抛异常，上层只管 catch。
    // Host 半用 connection.rpc.intercept 认领 'share-html/' 前缀（见 lib/index.js）。
    var RPC_CHANNEL = '/api'
    var RPC_PREFIX = 'share-html/'

    function getRpc(ctx) {
      var connection = ctx && typeof ctx.get === 'function' ? ctx.get('connection') : undefined
      var rpc = connection && connection.rpc
      if (!rpc || typeof rpc.call !== 'function') {
        var err = new Error(
          'share-html: Connection RPC 不可用（ctx.connection.rpc.call 缺失）。'
          + '请确认 dsh-client-connection 已装载且本插件的 Host 半已注入 connection。',
        )
        err.code = 'transport-unavailable'
        throw err
      }
      return rpc
    }

    // 新 core：Host 用 connection.fetch 在 /api/share-html/<method> 注册 exact Fetch route，
    // 客户端直接 POST 同一路径即可（cookie 认证，不走共享 /api 通道）。
    // 老 core：退回 connection.rpc.call("/api", "share-html/<method>")。
    function parseEnvelope(result) {
      if (!result || result.ok !== true) {
        var detail = result && result.error ? (result.error.message || result.error.code) : "传输失败"
        var transportErr = new Error(detail)
        transportErr.code = result && result.error ? result.error.code : "transport"
        throw transportErr
      }
      var value = result.value
      if (value && value.__error) {
        var err = new Error(value.message || "share-html 调用失败")
        err.code = value.code
        throw err
      }
      return value
    }

    function legacyInvoke(ctx, endpoint, payload) {
      var rpc = getRpc(ctx)
      return Promise.resolve(rpc.call(RPC_CHANNEL, endpoint, payload)).then(parseEnvelope)
    }

    function invoke(ctx, method, args) {
      var endpoint = String(method).indexOf(RPC_PREFIX) === 0 ? String(method) : RPC_PREFIX + String(method)
      var payload = args === undefined ? null : args
      var url = "/api/" + endpoint
      return fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        credentials: "same-origin",
      }).then(function (response) {
        if (response.status === 404) return legacyInvoke(ctx, endpoint, payload)
        return response.json().then(parseEnvelope)
      }, function () {
        return legacyInvoke(ctx, endpoint, payload)
      })
    }

    // ---- 小部件 ---------------------------------------------------------------

    function Button(props) {
      var style = {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        height: 28,
        padding: '0 10px',
        border: '1px solid ' + BORDER_2,
        borderRadius: RADIUS_SM,
        background: props.primary ? LABEL : 'transparent',
        color: props.primary ? 'var(--dsw-alias-label-primary-inverted, #fff)' : LABEL,
        fontFamily: FONT_TEXT,
        fontSize: 13,
        lineHeight: '20px',
        cursor: props.disabled ? 'not-allowed' : 'pointer',
        opacity: props.disabled ? 0.5 : 1,
        whiteSpace: 'nowrap',
      }
      return h('button', {
        type: 'button',
        onClick: props.disabled ? undefined : props.onClick,
        disabled: props.disabled,
        style: style,
        title: props.title,
      }, props.children)
    }

    function Segmented(props) {
      return h('div', {
        style: {
          display: 'inline-flex',
          padding: 2,
          gap: 2,
          borderRadius: RADIUS_SM,
          background: 'var(--dsw-alias-interactive-bg-hover, rgba(38,49,72,.06))',
        },
      }, props.options.map(function (option) {
        var active = option.value === props.value
        return h('button', {
          key: option.value,
          type: 'button',
          onClick: function () { props.onChange(option.value) },
          title: option.hint,
          style: {
            border: 'none',
            borderRadius: 6,
            padding: '4px 10px',
            fontFamily: FONT_TEXT,
            fontSize: 13,
            lineHeight: '18px',
            cursor: 'pointer',
            background: active ? BG_LAYER_2 : 'transparent',
            color: active ? LABEL : LABEL_2,
            boxShadow: active ? '0 1px 2px rgba(0,0,0,.06)' : 'none',
          },
        }, option.label)
      }))
    }

    function Switch(props) {
      var on = Boolean(props.checked)
      return h('label', {
        style: {
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          padding: '6px 0',
          cursor: props.disabled ? 'not-allowed' : 'pointer',
          opacity: props.disabled ? 0.55 : 1,
          fontSize: 13,
          lineHeight: '20px',
          color: LABEL,
          fontFamily: FONT_TEXT,
        },
      }, [
        h('span', { key: 'label', style: { display: 'flex', flexDirection: 'column', gap: 1 } }, [
          h('span', { key: 't' }, props.label),
          props.hint ? h('span', { key: 'h', style: { fontSize: 12, color: LABEL_3, lineHeight: '16px' } }, props.hint) : null,
        ]),
        h('span', {
          key: 'box',
          style: {
            flex: 'none',
            width: 32,
            height: 18,
            borderRadius: 9,
            background: on ? LABEL : 'var(--dsw-alias-border-l4, rgba(0,0,0,.16))',
            position: 'relative',
            transition: 'background 120ms',
          },
        }, h('span', {
          style: {
            position: 'absolute',
            top: 2,
            left: on ? 16 : 2,
            width: 14,
            height: 14,
            borderRadius: 7,
            background: 'var(--dsw-alias-switch-thumb, #fff)',
            transition: 'left 120ms',
          },
        })),
      ])
    }

    // ---- 弹窗（M10） ----------------------------------------------------------

    var PRESETS = [
      { value: 'conversation', label: '对话', hint: '提问 + 最终回复' },
      { value: 'process', label: '过程', hint: '加上思考、工具调用与检索' },
      { value: 'full', label: '完整', hint: '加上工具结果全文、文件与模型信息' },
    ]

    var INCLUDE_LABELS = {
      reasoning: { label: '思考过程', hint: '模型的推理内容' },
      retrieval: { label: '检索结果', hint: '搜索结果条目' },
      toolCalls: { label: '工具调用', hint: '工具名与参数' },
      toolResults: { label: '工具结果', hint: '结果正文（关掉只留一行摘要）' },
      files: { label: '附件', hint: '只显示文件名与类型，不含内容' },
      deepResearch: { label: '深度研究', hint: '深研过程折叠展示' },
      modelMeta: { label: '模型信息', hint: '模型名与耗时' },
    }

    function presetInclude(preset) {
      if (preset === 'conversation') {
        return { reasoning: false, retrieval: false, toolCalls: false, toolResults: false, files: false, deepResearch: false, modelMeta: false }
      }
      if (preset === 'process') {
        return { reasoning: true, retrieval: true, toolCalls: true, toolResults: false, files: true, deepResearch: true, modelMeta: false }
      }
      return { reasoning: true, retrieval: true, toolCalls: true, toolResults: true, files: true, deepResearch: true, modelMeta: true }
    }

    function formatBytes(n) {
      if (!n && n !== 0) return '—'
      if (n < 1024) return n + ' B'
      if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB'
      return (n / 1024 / 1024).toFixed(2) + ' MB'
    }

    /** 预览栏左侧状态文字：把三种互斥状态收敛成一处，避免嵌套三元。 */
    function statusText(busy, error, result) {
      if (busy) return '渲染中…'
      if (error) return '渲染失败'
      if (!result) return '—'
      return result.stats.turns + ' 轮 · ' + result.stats.messages + ' 条消息 · ' + formatBytes(result.stats.bytes)
    }

    function Dialog(props) {
      var ctx = props.ctx
      var sessionId = props.sessionId
      var onClose = props.onClose

      var presetState = useState('conversation')
      var preset = presetState[0]
      var setPreset = presetState[1]

      var includeState = useState(presetInclude('conversation'))
      var include = includeState[0]
      var setInclude = includeState[1]

      var redactState = useState(true)
      var redact = redactState[0]
      var setRedact = redactState[1]

      var modeState = useState('mask')
      var redactMode = modeState[0]
      var setRedactMode = modeState[1]

      var confirmState = useState(false)
      var needConfirm = confirmState[0]
      var setNeedConfirm = confirmState[1]

      var resultState = useState(null)
      var result = resultState[0]
      var setResult = resultState[1]

      var errorState = useState(null)
      var error = errorState[0]
      var setError = errorState[1]

      var busyState = useState(false)
      var busy = busyState[0]
      var setBusy = busyState[1]

      var seq = useRef(0)

      // 档位切换：把开关重置成该档默认（逐项开关仍可再改）
      useEffect(function () {
        setInclude(presetInclude(preset))
      }, [preset])

      // 预览实时更新：任一选项变化就重渲染，用序号丢弃过期结果
      useEffect(function () {
        if (!sessionId) return
        if (!redact && !needConfirm) {
          setNeedConfirm(true)
          return
        }
        if (!redact && needConfirm) return
        var mine = ++seq.current
        setBusy(true)
        var request = {
          sessionId: sessionId,
          preset: preset,
          include: include,
          redact: redact,
          redactMode: redactMode,
        }
        var timer = setTimeout(function () {
          invoke(ctx, 'share-html/render', request).then(function (value) {
            if (mine !== seq.current) return
            setResult(value)
            setError(null)
          }).catch(function (err) {
            if (mine !== seq.current) return
            setResult(null)
            setError(err)
          }).then(function () {
            if (mine !== seq.current) return
            setBusy(false)
          })
        }, 180)
        return function () { clearTimeout(timer) }
      }, [sessionId, preset, JSON.stringify(include), redact, redactMode])

      var download = function () {
        if (!result || !result.html) return
        var blob = new Blob([result.html], { type: 'text/html;charset=utf-8' })
        var url = URL.createObjectURL(blob)
        var a = document.createElement('a')
        a.href = url
        a.download = result.filename
        document.body.appendChild(a)
        a.click()
        document.body.removeChild(a)
        setTimeout(function () { URL.revokeObjectURL(url) }, 1000)
      }

      var overlay = h('div', {
        onClick: function (e) { if (e.target === e.currentTarget) onClose() },
        style: {
          position: 'fixed',
          inset: 0,
          zIndex: 2147483000,
          background: MASK_2,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 24,
          fontFamily: FONT_TEXT,
        },
      }, h('div', {
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': '分享会话',
        style: {
          display: 'flex',
          flexDirection: 'column',
          width: 'min(980px, 100%)',
          height: 'min(720px, 100%)',
          background: BG_LAYER_2,
          borderRadius: RADIUS_XL,
          boxShadow: '0 12px 32px rgba(0,0,0,.16)',
          overflow: 'hidden',
        },
      }, [
        // 头部
        h('div', {
          key: 'head',
          style: {
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            gap: 12, padding: '14px 18px', borderBottom: '1px solid ' + BORDER_2,
          },
        }, [
          h('div', { key: 't', style: { display: 'flex', flexDirection: 'column' } }, [
            h('div', { key: 'a', style: { fontSize: 15, fontWeight: 600, color: LABEL } }, '分享会话'),
            h('div', { key: 'b', style: { fontSize: 12, color: LABEL_3, lineHeight: '16px' } },
              '导出为单个离线 HTML 文件；不含脚本、不加载任何外部资源'),
          ]),
          h('button', {
            key: 'x', type: 'button', onClick: onClose, 'aria-label': '关闭',
            style: {
              border: 'none', background: 'transparent', cursor: 'pointer',
              fontSize: 18, lineHeight: '20px', color: LABEL_3, padding: 4,
            },
          }, '×'),
        ]),

        // 主体：左选项 / 右预览
        h('div', {
          key: 'body',
          style: { display: 'flex', flex: 1, minHeight: 0 },
        }, [
          h('div', {
            key: 'left',
            style: {
              width: 300, flex: 'none', padding: '14px 18px', overflowY: 'auto',
              borderRight: '1px solid ' + BORDER_2, display: 'flex', flexDirection: 'column', gap: 14,
            },
          }, [
            h('div', { key: 'p', style: { display: 'flex', flexDirection: 'column', gap: 8 } }, [
              h('div', { key: 'l', style: { fontSize: 12, color: LABEL_3 } }, '分享粒度'),
              h(Segmented, {
                key: 's', value: preset, options: PRESETS,
                onChange: function (v) { setPreset(v) },
              }),
              h('div', { key: 'h', style: { fontSize: 12, color: LABEL_3, lineHeight: '16px' } },
                (PRESETS.filter(function (p) { return p.value === preset })[0] || {}).hint || ''),
            ]),

            h('div', { key: 'i', style: { display: 'flex', flexDirection: 'column', gap: 2 } },
              Object.keys(INCLUDE_LABELS).map(function (key) {
                return h(Switch, {
                  key: key,
                  label: INCLUDE_LABELS[key].label,
                  hint: INCLUDE_LABELS[key].hint,
                  checked: Boolean(include[key]),
                  onChange: function () {
                    var next = Object.assign({}, include)
                    next[key] = !next[key]
                    setInclude(next)
                  },
                })
              })),

            h('div', { key: 'r', style: { borderTop: '1px solid ' + BORDER_2, paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 6 } }, [
              h(Switch, {
                key: 'sw', label: '脱敏', hint: 'API Key / 令牌 / 邮箱 / 内网 IP / 绝对路径',
                checked: redact,
                onChange: function () {
                  setRedact(!redact)
                  if (redact) setNeedConfirm(false)
                },
              }),
              redact ? h(Segmented, {
                key: 'm', value: redactMode,
                options: [
                  { value: 'mask', label: '遮蔽', hint: '替换为 [REDACTED]' },
                  { value: 'mask-hash', label: '哈希', hint: '同值同标记，保留相等性' },
                ],
                onChange: function (v) { setRedactMode(v) },
              }) : null,
            ]),

            !redact ? h('div', {
              key: 'warn',
              style: {
                padding: '10px 12px', borderRadius: RADIUS_SM,
                background: 'color-mix(in srgb, ' + DANGER + ' 10%, transparent)',
                border: '1px solid color-mix(in srgb, ' + DANGER + ' 40%, transparent)',
                color: LABEL, fontSize: 12, lineHeight: '18px',
                display: 'flex', flexDirection: 'column', gap: 8,
              },
            }, [
              h('div', { key: 'm' }, '关闭脱敏会把原始文本写进文件：API Key、邮箱、内网地址都不会被遮蔽。'),
              needConfirm
                ? h(Button, { key: 'c', onClick: function () { setNeedConfirm(false) } }, '我已了解，继续导出')
                : h('div', { key: 'ok', style: { color: LABEL_3 } }, '已确认'),
            ]) : null,
          ]),

          h('div', {
            key: 'right',
            style: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', background: BG_LAYER_3 },
          }, [
            h('div', {
              key: 'bar',
              style: {
                display: 'flex', alignItems: 'center', gap: 10, padding: '8px 14px',
                borderBottom: '1px solid ' + BORDER_2, fontSize: 12, color: LABEL_3,
              },
            }, [
              h('span', { key: 's' }, statusText(busy, error, result)),
              h('span', { key: 'f', style: { marginLeft: 'auto', fontFamily: FONT_CODE } }, result ? result.filename : ''),
            ]),
            h('div', { key: 'preview', style: { flex: 1, minHeight: 0, position: 'relative' } }, [
              error
                ? h('div', {
                    key: 'e',
                    style: { padding: 20, color: DANGER, fontSize: 13, lineHeight: '20px' },
                  }, '导出失败：' + error.message)
                : result
                  ? h('iframe', {
                      key: 'i',
                      title: '预览',
                      sandbox: '',
                      srcDoc: result.html,
                      style: { width: '100%', height: '100%', border: 'none', background: '#fff' },
                    })
                  : h('div', {
                      key: 'empty',
                      style: { display: 'grid', placeItems: 'center', height: '100%', color: LABEL_3, fontSize: 13 },
                    }, busy ? '正在生成预览…' : '选择粒度后自动生成预览'),
            ]),
            result && result.warnings && result.warnings.length
              ? h('div', {
                  key: 'wr',
                  style: {
                    padding: '6px 14px', fontSize: 12, color: LABEL_3,
                    borderTop: '1px solid ' + BORDER_2, display: 'flex', gap: 8, flexWrap: 'wrap',
                  },
                }, result.warnings.map(function (w, i) { return h('span', { key: i }, '· ' + w) }))
              : null,
          ]),
        ]),

        // 底部操作
        h('div', {
          key: 'foot',
          style: {
            display: 'flex', alignItems: 'center', justifyContent: 'flex-end',
            gap: 8, padding: '12px 18px', borderTop: '1px solid ' + BORDER_2,
          },
        }, [
          h(Button, { key: 'c', onClick: onClose }, '取消'),
          h(Button, {
            key: 'd', primary: true, disabled: !result || busy, onClick: download,
            title: result ? '下载 ' + result.filename : '尚无可用产物',
          }, '下载 .html'),
        ]),
      ]))
      return overlay
    }

    // ---- 入口按钮（M9） -------------------------------------------------------

    /** 插槽组件：宿主下发 sessionId，inject 下发 ctx。 */
    function ShareHeaderAction(props) {
      var sessionId = props.sessionId
        || (props.session && (props.session.id || props.session.sessionId))
        || props.session_id
      var ctx = props.ctx
      var openState = useState(false)
      var open = openState[0]
      var setOpen = openState[1]

      // 弹窗要 portal 到 body：header 插槽会裁切溢出内容（插槽文档明确要求）
      var Portal = function (child) {
        if (typeof document === 'undefined') return null
        var host = document.getElementById('dsh-share-html-root')
        if (!host) {
          host = document.createElement('div')
          host.id = 'dsh-share-html-root'
          document.body.appendChild(host)
        }
        return require('react-dom').createPortal(child, host)
      }

      return h(React.Fragment, null, [
        h(Button, {
          key: 'btn',
          onClick: function () { setOpen(true) },
          disabled: !sessionId,
          title: sessionId ? '导出当前会话为离线 HTML' : '当前没有可导出的会话',
        }, '分享'),
        open && sessionId
          ? Portal(h(Dialog, {
              ctx: ctx,
              sessionId: sessionId,
              onClose: function () { setOpen(false) },
            }))
          : null,
      ])
    }

    // ---- 注册 ---------------------------------------------------------------
    //
    // 插槽 API（对照 dsh-client-ui-jobs 的真实用法）：
    //   ctx.slots.register({ name, id, order, locale?, inject? }, Component)
    //   组件 props 里带 sessionId 等宿主下发字段；inject() 的返回值也会注入 props。
    // 这里用 inject 把 ctx 与调用封装送进组件，避免组件闭包依赖外部变量。

    exports.name = 'dsh-share-html/client'
    exports.inject = ['slots', 'connection']

    exports.apply = function apply(ctx) {
      ctx.slots.inject(SLOT_ACTIONS, function () {
        return ctx.slots.register({
          name: SLOT_ACTIONS,
          id: 'share-html',
          order: 20,
          locale: null,
          inject: function () {
            return {
              ctx: ctx,
              shareInvoke: function (method, args) {
                return invoke(ctx, method, args)
              },
            }
          },
        }, ShareHeaderAction)
      })
      console.log('[dsh-share-html] registered share button on ' + SLOT_ACTIONS)
    }

    return module.exports
  },
})
