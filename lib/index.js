// Host 半：把阶段一的纯函数内核接到 DSH 的 sessionQuery 上（M7 + M8）。
//
// 这是发布产物：只做"接线"，业务逻辑全在 src/host 的纯函数里。
// 写成 .js 是因为宿主 Node 不会对 node_modules 里的 .ts 做类型剥离。
//
// 传输层选型（逐条实测，不是猜的）：
//   - `ctx.provide` 挂的服务是 Host 进程内作用域，浏览器半取不到；
//   - `harness.handle` / `host.call` 只属于运行时动态插件（cordis runner），
//     包形式插件没有这套 seat；
//   - `connection.rpc.handle(channel, fn)` 会往 webServer 注册独立路由，
//     而 webServer 是**调用方 fiber** 的依赖 —— 插件自己声明了也不够用；
//   - `connection.rpc.intercept('/api', matches, fn)` 只在内存表里挂一个
//     endpoint 拦截器，不碰 webServer，**这才是包形式插件能用的那条路**。
// 因此：Host 在共享 `/api` 通道上拦截 `share-html/` 前缀，
//       Client 用 `ctx.connection.rpc.call('/api', 'share-html/<method>', payload)`。

// 内核由 scripts/build.mjs 从 src/host 打包而来。
// 这里**不能**直接 import '../src/host/*.ts'：那会迫使宿主依赖 Node 的类型剥离
// 实验特性（Node 24 默认开、20/22 直接失败），npm 包不能赌这个前提。
import { createHandlers } from './kernel.js'

export const name = 'dsh-share-html'

// sessionQuery 读会话；connection 是对浏览器的 RPC 通道。
export const inject = ['sessionQuery', 'connection']

/** Client 侧调用的通道（共享 API 通道）。 */
export const CHANNEL = '/api'
/** 本插件在 /api 上占用的端点前缀。 */
export const ENDPOINT_PREFIX = 'share-html/'

export function apply(ctx) {
  const logger = typeof ctx.get === "function" ? ctx.get("logger") : undefined
  const log = logger && typeof logger.info === "function" ? logger.info.bind(logger) : console.log

  // workspaceChanges 是**可选**服务：不是每个 profile 都装了文件变更记录插件，
  // 所以不能用 inject 声明（声明了就会在没有它的环境里永远 PENDING）。
  // 用 ctx.get 安全取：取不到时内核就把「文件改动摘要」整块跳过。
  // 另外它也只在会话仍被本 Host 持有、进程没重启时才有数据。
  let workspaceChanges
  try {
    workspaceChanges = typeof ctx.get === "function" ? ctx.get("workspaceChanges") : undefined
  } catch {
    workspaceChanges = undefined
  }

  // attachments 同样是可选服务。导出时用它把图片重编码成缩略图 ——
  // DSH 内部用 sharp 做解码/缩放/压缩，插件因此不需要任何图像库依赖。
  // 漏接这个服务会让所有图片退化成 IMG 文字卡片（曾经就是这样）。
  let attachments
  try {
    attachments = typeof ctx.get === "function" ? ctx.get("attachments") : undefined
  } catch {
    attachments = undefined
  }
  if (!attachments) {
    log("[dsh-share-html] attachments service unavailable — images will render as placeholders")
  }

  const handlers = createHandlers({
    sessionQuery: ctx.sessionQuery,
    ...(workspaceChanges ? { workspaceChanges } : {}),
    ...(attachments ? { attachments } : {}),
    ...(logger ? { logger } : {}),
  })

  const jsonReply = (body) => new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  })

  const connection = ctx.connection

  // 首选：exact Fetch route。每个方法一个 /api/share-html/<method>，
  // 由 connection 自己完成 Host/Origin 校验与 cookie 认证，不碰共享 /api 通道，
  // 因此不会与 dsh-api-gateway 抢 interceptor。
  if (connection && connection.fetch && typeof connection.fetch.register === "function") {
    const handlers_ = handlers
    const methods = Object.keys(handlers_)
    const disposers = methods.map((method) => connection.fetch.register({
      path: "/api/" + method,
      methods: ["POST"],
      requestBody: "buffered",
      fetch: async (request) => {
        let payload = null
        try {
          const text = await request.text()
          payload = text.length === 0 ? null : JSON.parse(text)
        } catch (error) {
          return jsonReply({ ok: false, error: { code: "bad-request", message: "无法解析请求体: " + String(error && error.message ? error.message : error) } })
        }
        try {
          const value = await handlers_[method](payload)
          return jsonReply({ ok: true, value })
        } catch (error) {
          return jsonReply({ ok: false, error: { code: "internal", message: String(error && error.message ? error.message : error) } })
        }
      },
    }))
    ctx.effect(() => () => { for (const dispose of disposers) { try { dispose() } catch {} } })
    log("[dsh-share-html] host half ready on %s (methods: %s)", "/api/share-html/*", methods.join(", "))
    return
  }

  // 回退：老 core 没有 connection.fetch 时才用共享通道拦截器（会占满 /api）。
  const owned = (endpoint) => typeof endpoint === "string" && endpoint.startsWith(ENDPOINT_PREFIX)
  const disposer = ctx.connection.rpc.intercept(CHANNEL, owned, async (endpoint, payload) => {
    const handler = handlers[endpoint]
    if (!handler) return { ok: false, error: { code: "unknown-method", message: "未知方法 " + endpoint } }
    try {
      const value = await handler(payload)
      return { ok: true, value }
    } catch (error) {
      return { ok: false, error: { code: "internal", message: String(error && error.message ? error.message : error) } }
    }
  })
  ctx.effect(() => disposer)
  log("[dsh-share-html] host half ready on %s %s (methods: %s)", CHANNEL, ENDPOINT_PREFIX, Object.keys(handlers).join(", "))
}
