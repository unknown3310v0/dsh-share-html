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
    /**
     * 每轮工具栏（复制 / 赞踩 / 分支那一行）的插槽。
     *
     * owner props 只有 `{ messageId }`，但插槽 scope 是 'session'，
     * 宿主会把 sessionId 一并注进来 —— 弹窗需要它。
     * 位置在「复制」与「分支」之间（见 DSH 的 MessageIconActions.extraActions）。
     */
    var SLOT_TURN_ACTIONS = 'conversation.chat.assistant-actions'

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
        h('span', { key: 'box', style: {
          flex: 'none', width: 32, height: 18, position: 'relative', display: 'inline-block',
        } }, [
          // 真正的 checkbox：视觉上隐藏但保留语义与键盘可达性。
          // 之前这里只有一个画出来的 span，label 里没有 input，onChange 永远不会触发——
          // 开关看起来是"仅展示"，实际是点不动。
          h('input', {
            key: 'i', type: 'checkbox',
            checked: on,
            disabled: props.disabled,
            onChange: function () { if (!props.disabled) props.onChange() },
            style: {
              position: 'absolute', opacity: 0, width: '100%', height: '100%',
              margin: 0, cursor: 'inherit',
            },
          }),
          h('span', {
            key: 'track',
            'aria-hidden': true,
            style: {
              display: 'block',
              width: 32,
              height: 18,
              borderRadius: 9,
              background: on ? LABEL : 'var(--dsw-alias-border-l4, rgba(0,0,0,.16))',
              transition: 'background 120ms',
              pointerEvents: 'none',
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
              pointerEvents: 'none',
            },
          })),
        ]),
      ])
    }

    // ---- 弹窗（M10） ----------------------------------------------------------

    // ---- 轮次选择（M12） ------------------------------------------------------
    //
    // 目录与内容分开取：`turns` 只回摘要和计数，选完再走 render 拿真产物。
    // 勾选状态用 `null` 表示「全部轮次」——这样会话里后续新增的轮次也会被包含，
    // 而不是被一个在打开弹窗时定格的数组漏掉。

    /** 轮次摘要行。整行可点，键盘焦点辅助。 */
    function TurnRow(props) {
      var on = Boolean(props.checked)
      return h('label', {
        style: {
          display: 'flex', alignItems: 'flex-start', gap: 8,
          padding: '6px 8px', borderRadius: RADIUS_SM,
          cursor: props.disabled ? 'not-allowed' : 'pointer',
          opacity: props.disabled ? 0.55 : 1,
          background: on ? 'var(--dsw-alias-interactive-bg-hover, rgba(38,49,72,.05))' : 'transparent',
        },
      }, [
        h('input', {
          key: 'c', type: 'checkbox', checked: on,
          disabled: props.disabled,
          onChange: props.onToggle,
          style: { marginTop: 3, flex: 'none', cursor: 'inherit' },
        }),
        h('span', { key: 'b', style: { display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 } }, [
          h('span', { key: 's', style: {
            fontSize: 13, lineHeight: '18px', color: LABEL,
            overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
          } }, props.summary || '(无文本提问)'),
          h('span', { key: 'm', style: { fontSize: 11, lineHeight: '15px', color: LABEL_3 } }, props.meta),
        ]),
      ])
    }

    /** 把轮次摘要压成一行元信息：第 N 轮 · M 条回复 · K 次工具调用。 */
    function turnMeta(t) {
      var parts = ['第 ' + t.index + ' 轮', t.assistants + ' 条回复']
      if (t.toolCalls > 0) parts.push(t.toolCalls + ' 次工具调用')
      return parts.join(' · ')
    }

    /** 折叠行右侧的状态文字：全部 / 选了几轮 / 一轮都没选。 */
    function turnsSummaryText(catalog, selection) {
      if (!catalog) return ''
      var total = catalog.turns.length
      if (total === 0) return '无轮次'
      if (selection === null) return '全部 ' + total + ' 轮'
      if (selection.length === 0) return '未选'
      return '已选 ' + selection.length + ' / ' + total + ' 轮'
    }

    /** 文字按钮（全选 / 全不选）的统一样式。 */
    function linkBtnStyle() {
      return {
        border: 'none', background: 'transparent', padding: 0,
        cursor: 'pointer', fontFamily: FONT_TEXT, fontSize: 12,
        color: 'var(--dsw-alias-link, #4176e6)',
      }
    }

    var PRESETS = [
      { value: 'conversation', label: '对话', hint: '提问 + 最终回复' },
      { value: 'process', label: '过程', hint: '加上思考、工具调用与检索' },
      { value: 'full', label: '完整', hint: '加上工具结果全文、文件与模型信息' },
    ]

    // 界面上真正露出来的开关。
    //
    // 这里故意不含 retrieval / deepResearch：这两个块的渲染与裁剪都写好了，
    // 但 DSH 的事件流里没有对应事件（检索结果目前就是普通工具结果，深研也没有
    // 独立事件），所以拨动它们永远不会有可见变化。摆一个不生效的开关比不摆更糟。
    // 契约层仍然接受这两个字段（见 contract.ts 的 INCLUDE_KEYS），因此老客户端
    // 传过来不会报错；等 DSH 补上事件形态，把键加回这个对象即可。
    // 顺序 = 渲染时的叠放顺序：思考/工具进「过程组」，工具结果挂在工具卡片里，
    // 附件在轮末，模型信息在轮次头。按这个顺序摆，拨一个开关时眼睛不用来回找。
    var INCLUDE_ORDER = [
      'reasoning', 'toolCalls', 'toolResults', 'files', 'modelMeta',
    ]

    var INCLUDE_LABELS = {
      reasoning: { label: '思考过程', hint: '模型的推理内容' },
      toolCalls: { label: '工具调用', hint: '工具名与参数' },
      toolResults: { label: '工具结果', hint: '结果正文（关掉只留一行摘要）' },
      files: { label: '附件', hint: '只显示文件名与类型，不含内容；图片为缩略图' },
      modelMeta: { label: '模型信息', hint: '模型名与耗时' },
    }

    // 开关之间的依存关系，与 src/host/policy.ts 的行为**逐条对应**：
    //
    //   toolCalls 关 → 工具卡片整组不进模型（结果无处可挂），toolResults 也就不作数；
    //   files 关     → 图片是附件的一种，缩略图跟着消失。
    //
    // 没有这层置灰，拨一个注定不生效的开关会让人以为是 bug（这正是上一版的毛病）。
    // 依赖项被关掉时，子开关保持原值（不清空），只禁用 + 说明原因 ——
    // 父开关一打开，用户的原有选择立刻恢复。
    var INCLUDE_DEPS = {
      toolResults: {
        needs: 'toolCalls',
        note: '需先打开「工具调用」',
      },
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

    /**
     * 取某个开关的**当前有效值**。
     *
     * `include` 只存用户手动改过的键，缺的键回落到档位默认 —— 这样
     * 「对话档 + 只打开了思考」也能知道工具调用仍是关着的，
     * 而不是把 undefined 当成开（那会让依赖判断整个失效）。
     */
    function includeValue(key, include, preset) {
      var value = include[key]
      if (value !== undefined) return Boolean(value)
      return Boolean(presetInclude(preset)[key])
    }

    /** 某个开关当前是否被上层关掉（被关掉时禁用 + 说明原因）。 */
    function includeDisabled(key, include, preset) {
      var dep = INCLUDE_DEPS[key]
      return Boolean(dep) && !includeValue(dep.needs, include, preset)
    }

    /** 开关的副标题：被上层关掉时换成原因说明，否则用默认文案。 */
    function includeHint(key, include, preset) {
      if (includeDisabled(key, include, preset)) return INCLUDE_DEPS[key].note
      // 对话档里打开了过程类开关：告诉用户这是「按时间线整段导出」，
      // 免得他以为只看过程、会丢掉最终答案
      if (key === 'reasoning' || key === 'toolCalls') {
        if (preset === 'conversation' && includeValue(key, include, preset)) return '对话档会按时间线整段导出'
      }
      return INCLUDE_LABELS[key].hint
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

      // 轮次选择：turns 为 null 表示「全部轮次」
      var turnsCatalogState = useState(null)
      var turnsCatalog = turnsCatalogState[0]
      var setTurnsCatalog = turnsCatalogState[1]
      var turnsErrorState = useState(null)
      var turnsError = turnsErrorState[0]
      var setTurnsError = turnsErrorState[1]
      var selectionState = useState(null)
      var selection = selectionState[0]
      var setSelection = selectionState[1]
      var turnsOpenState = useState(false)
      var turnsOpen = turnsOpenState[0]
      var setTurnsOpen = turnsOpenState[1]

      var seq = useRef(0)
      // 关脱敏的二次确认是否已点过：「我已了解，继续导出」之后预览就该照常刷新
      var confirmAck = useRef(false)

      // 打开弹窗时拉一次轮次目录（内容不随粒度变化，所以只拉一次）
      useEffect(function () {
        if (!sessionId) return
        var alive = true
        invoke(ctx, 'share-html/turns', { sessionId: sessionId }).then(function (value) {
          if (!alive) return
          setTurnsCatalog(value)
          setTurnsError(null)
        }).catch(function (err) {
          if (!alive) return
          setTurnsCatalog(null)
          setTurnsError(err)
        })
        return function () { alive = false }
      }, [sessionId])

      /** 某个轮次是否处于选中态。selection 为 null = 全选。 */
      var isTurnOn = function (index) {
        return selection === null || selection.indexOf(index) !== -1
      }

      /** 切换某一轮。从「全选」切到「部分选」时，把当前全部轮次展开成显式集合。 */
      var toggleTurn = function (index) {
        var total = turnsCatalog ? turnsCatalog.turns.length : 0
        var all = []
        for (var i = 1; i <= total; i++) all.push(i)
        var current = selection === null ? all : selection.slice()
        var at = current.indexOf(index)
        if (at === -1) current.push(index)
        else current.splice(at, 1)
        current.sort(function (a, b) { return a - b })
        // 全选回退成 null，这样后续新增轮次仍会被包含
        setSelection(current.length === total ? null : current)
      }

      /** 全选 / 全不选。 */
      var selectAll = function (on) {
        if (on) { setSelection(null); return }
        setSelection([])
      }

      /** 发给 Host 的 turns 字段：null 表示全部轮次。 */
      var turnsForRequest = function () {
        return selection
      }

      /** 用户把所有轮次都取消勾选了：这时不该导出，也不该发一个注定为空的渲染请求。 */
      var noTurnsPicked = selection !== null && selection.length === 0

      // 用户手动改过逐项开关后为 true：此时档位不再是"真相"，显示为「自定义」。
      // 这样档位按钮与开关不会互相打架——读者改了开关，顶上的档位会诚实地说
      // "你现在不是任何一档"，而不是继续高亮「对话」让人以为改没生效。
      var customState = useState(false)
      var customized = customState[0]
      var setCustomized = customState[1]

      // 档位切换：把开关重置成该档默认，并退出自定义态
      useEffect(function () {
        setInclude(presetInclude(preset))
        setCustomized(false)
      }, [preset])

      /** 手动改一个开关：同时把档位标记成「自定义」。 */
      var toggleInclude = function (key) {
        var next = Object.assign({}, include)
        next[key] = !next[key]
        setInclude(next)
        setCustomized(true)
      }

      // 预览实时更新：任一选项变化就重渲染，用序号丢弃过期结果
      useEffect(function () {
        if (!sessionId) return
        // 一轮都没选：清空预览，不要发一个注定为空的请求
        if (selection !== null && selection.length === 0) {
          setResult(null)
          setError(null)
          setBusy(false)
          return
        }
        // 只有「第一次关掉脱敏」才需要弹确认；确认过（或同样关着脱敏但 needConfirm
        // 已被重置）就照常渲染。旧代码在 needConfirm 为真时无条件 return，
        // 结果关掉脱敏之后**拨任何开关预览都不动**，看起来像开关失灵。
        if (!redact && !confirmAck.current) {
          setNeedConfirm(true)
          return
        }
        var mine = ++seq.current
        setBusy(true)
        var request = {
          sessionId: sessionId,
          preset: preset,
          include: include,
          redact: redact,
          redactMode: redactMode,
          turns: turnsForRequest(),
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
      }, [sessionId, preset, JSON.stringify(include), redact, redactMode, JSON.stringify(selection)])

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
              h('div', { key: 'l', style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: LABEL_3 } }, [
                h('span', { key: 'a' }, '分享粒度'),
                customized
                  ? h('span', { key: 'c', style: { color: LABEL_2 } }, '· 自定义（已手动调整）')
                  : null,
              ]),
              h(Segmented, {
                // 自定义态下不把任何一档标成选中，避免"高亮对话但其实已经改了"的错觉
                key: 's', value: customized ? null : preset, options: PRESETS,
                onChange: function (v) { setPreset(v) },
              }),
              h('div', { key: 'h', style: { fontSize: 12, color: LABEL_3, lineHeight: '16px' } },
                customized
                  ? '下方开关已按你的选择生效；再点任一档位会重置为那一档的默认。'
                  : ((PRESETS.filter(function (p) { return p.value === preset })[0] || {}).hint || '')),
            ]),

            // 轮次选择：默认收起，只显示一行摘要，避免长会话把左栏撑满
            h('div', { key: 'tn', style: { display: 'flex', flexDirection: 'column', gap: 6, borderTop: '1px solid ' + BORDER_2, paddingTop: 10 } }, [
              h('button', {
                key: 'tg', type: 'button',
                onClick: function () { setTurnsOpen(!turnsOpen) },
                'aria-expanded': turnsOpen,
                style: {
                  display: 'flex', alignItems: 'center', gap: 6, width: '100%',
                  border: 'none', background: 'transparent', padding: 0,
                  cursor: 'pointer', fontFamily: FONT_TEXT, textAlign: 'left',
                  fontSize: 12, color: LABEL_3,
                },
              }, [
                h('span', { key: 'a', style: { transition: 'transform 120ms', transform: turnsOpen ? 'rotate(90deg)' : 'none' } }, '›'),
                h('span', { key: 'b', style: { flex: 1 } }, '导出轮次'),
                h('span', { key: 'c', style: { fontSize: 12, color: LABEL_2 } }, turnsSummaryText(turnsCatalog, selection)),
              ]),

              turnsOpen ? h('div', { key: 'list', style: { display: 'flex', flexDirection: 'column', gap: 2 } }, [
                turnsError
                  ? h('div', { key: 'e', style: { fontSize: 12, color: LABEL_3, padding: '4px 8px' } },
                      '轮次读取失败：' + turnsError.message)
                  : !turnsCatalog
                    ? h('div', { key: 'l', style: { fontSize: 12, color: LABEL_3, padding: '4px 8px' } }, '读取中…')
                    : h('div', { key: 'wrap', style: { display: 'flex', flexDirection: 'column', gap: 2 } }, [
                        h('div', { key: 'all', style: { display: 'flex', gap: 10, padding: '2px 8px 4px' } }, [
                          h('button', {
                            key: 'y', type: 'button', onClick: function () { selectAll(true) },
                            style: linkBtnStyle(),
                          }, '全选'),
                          h('button', {
                            key: 'n', type: 'button', onClick: function () { selectAll(false) },
                            style: linkBtnStyle(),
                          }, '全不选'),
                        ]),
                        h('div', { key: 'rows', style: { maxHeight: 220, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 1 } },
                          turnsCatalog.turns.map(function (t) {
                            return h(TurnRow, {
                              key: t.index,
                              checked: isTurnOn(t.index),
                              summary: t.summary,
                              meta: turnMeta(t),
                              onToggle: function () { toggleTurn(t.index) },
                            })
                          })),
                      ]),
              ]) : null,
            ]),

            h('div', { key: 'i', style: { display: 'flex', flexDirection: 'column', gap: 2 } },
              INCLUDE_ORDER.map(function (key) {
                var off = includeDisabled(key, include, preset)
                return h(Switch, {
                  key: key,
                  label: INCLUDE_LABELS[key].label,
                  hint: includeHint(key, include, preset),
                  checked: includeValue(key, include, preset),
                  // 依赖项关着时不接受点击：拨了也不会生效，不如明确告诉用户为什么
                  disabled: off,
                  onChange: function () { if (!off) toggleInclude(key) },
                })
              })),

            h('div', { key: 'r', style: { borderTop: '1px solid ' + BORDER_2, paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 6 } }, [
              h(Switch, {
                key: 'sw', label: '脱敏', hint: 'API Key / 令牌 / 邮箱 / 内网 IP / 绝对路径',
                checked: redact,
                onChange: function () {
                  setRedact(!redact)
                  if (redact) {
                    // 重新打开：下次再关掉需要重新确认
                    confirmAck.current = false
                    setNeedConfirm(false)
                  }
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
                ? h(Button, {
                    key: 'c',
                    onClick: function () {
                      confirmAck.current = true
                      setNeedConfirm(false)
                    },
                  }, '我已了解，继续导出')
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
            key: 'd', primary: true,
            disabled: !result || busy || noTurnsPicked,
            onClick: download,
            title: noTurnsPicked ? '至少勾选一轮才能导出' : (result ? '下载 ' + result.filename : '尚无可用产物'),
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

    /**
     * 每轮工具栏里的「分享」按钮。
     *
     * 与左上角那个共用同一个弹窗，只是入口更贴近内容 —— 读者看完某一轮想导出时，
     * 视线就在这条工具栏上。
     *
     * 图标用内联 SVG（导出箭头），不依赖宿主图标库，避免不同 DSH 版本缺图标时白屏。
     */
    function ShareTurnAction(props) {
      var sessionId = props.sessionId
        || (props.session && (props.session.id || props.session.sessionId))
        || props.session_id
      var ctx = props.ctx
      var openState = useState(false)
      var open = openState[0]
      var setOpen = openState[1]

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

      // 图标用 DSH 自己的 share-outline（SVG 路径逐字取自
      // @deepseek-ai/dsh-client-ui-primitives 的 IconShareOutlineRegular），
      // 这样与宿主里其它分享入口的图形一致 —— 先前手画的向下箭头看起来像「下载」。
      var icon = h('svg', {
        xmlns: 'http://www.w3.org/2000/svg',
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1,
        'aria-hidden': 'true',
      }, h('path', {
        d: 'M14.1256 7.58723C14.3483 7.81942 14.3482 8.18589 14.1254 8.41799L8.6646 14.1077C8.53985 14.2377 8.32031 14.1494 8.32031 13.9692L8.32035 10.2039C8.32035 10.1943 8.31534 10.1864 8.30592 10.1849C8.08306 10.148 5.30067 9.7729 1.50993 13.2904C1.49711 13.3023 1.47561 13.2943 1.4757 13.2768C1.49273 9.87168 3.42001 5.07166 8.29999 5.05835C8.31103 5.05832 8.32035 5.04937 8.32035 5.03832L8.32031 2.03109C8.32031 1.85088 8.53993 1.76259 8.66466 1.89266L14.1256 7.58723Z',
      }))

      return h(React.Fragment, null, [
        h('button', {
          key: 'btn',
          type: 'button',
          // 与 DSH 的 MessageIconActions 图标按钮同一套外观：无边框、悬停浮底色
          className: 'dsh-share-html-turn-action',
          title: sessionId ? '导出当前会话为离线 HTML' : '当前没有可导出的会话',
          'aria-label': '分享',
          disabled: !sessionId,
          onClick: function () { if (sessionId) setOpen(true) },
        }, icon),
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

    /**
     * 每轮工具栏按钮的样式：与 DSH 的 MessageIconActions 图标按钮同一套外观
     * （28px 见方、无边框、tertiary 色、悬停浮底色）。
     * 只注入一次 —— 插槽可能重挂载，重复插入会让 <style> 越积越多。
     */
    var TURN_ACTION_CSS = [
      '.dsh-share-html-turn-action{',
      'display:inline-flex;align-items:center;justify-content:center;',
      'width:28px;height:28px;padding:6px;',
      'border:none;border-radius:var(--dsw-radius-sm,8px);',
      'background:transparent;color:var(--dsw-alias-label-tertiary,#81858c);',
      'cursor:pointer;transition:background 100ms ease,color 100ms ease;',
      '}',
      '.dsh-share-html-turn-action:hover:not(:disabled){',
      'background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.05));',
      'color:var(--dsw-alias-label-secondary,#61666b);',
      '}',
      // 与邻居图标同尺寸（DSH 的 .action svg 是 15px + 字号增量）
      '.dsh-share-html-turn-action svg{',
      'width:calc(15px + var(--dsh-content-font-delta, 0px));',
      'height:calc(15px + var(--dsh-content-font-delta, 0px));',
      '}',
      '.dsh-share-html-turn-action:disabled{opacity:.4;cursor:default;}',
      '.dsh-share-html-turn-action:focus-visible{',
      'outline:none;box-shadow:inset 0 0 0 2px var(--dsw-focus-ring-color,#4d6bfe);',
      '}',
    ].join('')

    function injectTurnActionStyle() {
      if (typeof document === 'undefined') return
      if (document.getElementById('dsh-share-html-turn-style')) return
      var el = document.createElement('style')
      el.id = 'dsh-share-html-turn-style'
      el.textContent = TURN_ACTION_CSS
      document.head.appendChild(el)
    }

    exports.apply = function apply(ctx) {
      injectTurnActionStyle()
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

      // 每轮工具栏里的入口。插槽是 'list' 类型，同一 session 下每个 messageId
      // 都会渲染一次；id 用固定值，避免重复注册。
      try {
        ctx.slots.inject(SLOT_TURN_ACTIONS, function () {
          return ctx.slots.register({
            name: SLOT_TURN_ACTIONS,
            id: 'share-html-turn',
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
          }, ShareTurnAction)
        })
        console.log('[dsh-share-html] registered share button on ' + SLOT_TURN_ACTIONS)
      } catch (error) {
        // 老版本 DSH 可能没有这个插槽：左上角的按钮仍可用，不影响导出
        console.warn('[dsh-share-html] turn action slot unavailable:', error && error.message)
      }
    }

    return module.exports
  },
})
