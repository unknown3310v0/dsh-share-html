# 发布说明

本文件回答：**这个插件现在能不能发、走哪几条路、还差什么。**

> 结论先行：代码层面已经具备发布条件（190+ 条测试覆盖、包内容可移植），
> 但需要你先补三个**只有你能给**的东西：GitHub 仓库、仓库地址、npm 账号。
> 下面每一步都可直接照做。

---

## 0. 现在的状态

| 检查项 | 状态 |
|---|---|
| `dsh.bundle` manifest | ✅ `package.json` 已声明 `bundle.patch` |
| `cordis.patch.yml` | ✅ 存在且 `name` 为裸包名 |
| 真实可运行代码 | ✅ Host 内核 + 浏览器半，190 条测试 |
| `private: true` | ✅ 已移除（否则 `npm publish` 直接报错） |
| 产物可移植 | ✅ 内核已打包成 `lib/kernel.js`，不依赖 Node 类型剥离 |
| `repository` 字段 | ⚠️ **占位符** `github.com/<your-org>/<your-repo>`，需替换 |
| 仓库创建满 1 天 | ⚠️ 取决于你新建仓库的时间 |
| `dsh-plugin` topic | ❌ 需在 GitHub 仓库设置里加 |
| 真机端到端验收 | ⚠️ 见文末「已知缺口」 |

---

## 1. 发布路线（三条，可叠加）

### 路线 A：npm 发布（推荐，最简单）

用户一条命令装好，不用构建、不用批准安装脚本。

```bash
cd ~/projects/dsh-share-html
npm run build          # 生成 lib/kernel.js
npm test               # 确认全绿
npm publish            # 首次发布
```

发布后立刻验证（**发布有静默延迟，别看命令输出，看 registry**）：

```bash
curl -s https://registry.npmjs.org/dsh-share-html | \
  node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);console.log("latest:",j["dist-tags"].latest,"tarball:",j.versions[j["dist-tags"].latest].dist.tarball)})'
```

`dist-tags.latest` 等于你发的版本 **且** tarball 能下载，才算真的发成功。

国内镜像可能一会儿后仍返回旧版本，可以主动催它同步：

```bash
curl -X PUT https://registry.npmmirror.com/dsh-share-html/sync
```

### 路线 B：GitHub Release 预构建包

不适合 / 不想发 npm 时用。现在有脚本，一条命令搞定：

```bash
./scripts/release.sh          # 建 tag + Release，资产取 npm 上那一份
./scripts/release.sh --dry-run   # 先看要发什么，不真发
```

脚本从 `package.json` 推导 tag 和文件名，并保证 **Release 里的包与 npm 上的包逐字节相同**（直接下载 npm 上的 tarball 再上传）。说明文字从 git 历史生成，也可用 `--notes-file` 指定。

用户这样装：

```bash
dsh plugin --profile web add https://github.com/unknown3310v0/dsh-share-html/releases/download/v0.7.0/dsh-share-html-0.7.0.tgz
```

⚠️ 用 `latest/download/` 时**资产名不要带版本号**，否则下次发版就 404。

### 路线 C：GitHub 源码安装

```bash
dsh plugin --profile web add github:<you>/<repo>
```

这一步会触发 pnpm 的 `allowBuilds` 构建授权询问（`prepublishOnly` 不会跑，用户机器上是直接从源码安装）。因为本包发布内容全是预构建的 JS，源码安装也没有编译步骤，只是路径更长。

---

## 2. 上插件市场

市场不是「提交到市场」，而是**往注册表提一个 YAML 文件**。整个生态只有一个注册表：

**<https://github.com/awesome-dsh-plugin/awesome-dsh-plugin>**

它同时是三样东西的来源：

| 消费方 | 怎么拿到 |
|---|---|
| 本页列表 | `data/plugins/*.yml` 生成 |
| DSH 内置 Discover 页 | 索引源 `https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json` |
| dsh-market（第三方市场插件） | 同一份目录 |

### 2.1 提 PR 的内容

只加**一个文件** `data/plugins/<owner>__<repo>.yml`：

```yaml
url: https://github.com/<you>/<repo>
name: <you>/<repo>
category: session
description:
  en: Export a DSH session as one self-contained offline HTML file that looks like the original conversation.
  zh: 把 DSH 会话导出为单个离线自包含 HTML 文件，观感与原会话一致。
```

- `category`：本项目最贴切的是 `session`（Sessions & Messages）。`docs`（Docs & Rendering）也算近亲，但导出的是会话记录而非文档渲染，**选 `session`**。
- `description.en` 是唯一必填项；描述里**不能有营销词**，且会被维护者对着代码核对。
- 描述含 `: `（冒号+空格）时必须加引号。
- monorepo 子包：`url` 指到子目录，`name` 写 `owner/repo#share-html`，文件名变成 `owner__repo--dsh-plugins--packages--share-html.yml`。

### 2.2 自动检查会拦什么

| 检查 | 本包现状 |
|---|---|
| `dsh.bundle` manifest | ✅ 有 |
| 只声明 `dsh.client`（最常见被拒原因） | ✅ 不是这个问题 |
| 仓库满 1 天 | 取决于你的仓库 |
| `url` 是 `https://github.com/owner/repo` | 需填真实地址 |
| `category` 合法 | ✅ `session` 在列表内 |
| `description.en` 非空单行 | 需填 |

### 2.3 可选但推荐

| 项 | 做法 | 收益 |
|---|---|---|
| `icon` | 仓库里放一张 png/webp，条目里写 raw.githubusercontent 地址 | 市场卡片显示图标，否则回退到你的 GitHub 头像 |
| `screenshots.json` | 已在 [`screenshots.json`](./screenshots.json) 备好声明，补图即可 | 市场详情页 App Store 式截图 |
| npm 包 | 路线 A | 市场能显示下载量 |

`screenshots.json` 里的路径是相对本文件的，所以图片要真的放进 `assets/`：

```
assets/screenshot-dialog.png    # 弹窗：档位 + 开关 + 预览
assets/screenshot-export.png    # 导出的 HTML 在浏览器里打开的样子
```

---

## 3. 其他分发渠道

| 渠道 | 做法 | 说明 |
|---|---|---|
| **DSH 官方插件页** | 无公开提交入口 | 官方内置包走 `@deepseek-ai/*`，社区包通过上面的注册表被发现 |
| **dsh-market 的 Discover** | 自动收录 | 注册表合并后，市场下次构建自动出现 |
| **GitHub topic** | 仓库加 `dsh-plugin` topic | 注册表要求，也是社区检索入口 |
| **自建索引源** | 在 DSH 里打开 插件 → Discover → 索引源，填自己的 `index.json` | 私有分发用；格式是 format-1 索引 |

---

## 4. 发布前必须补的

1. **换掉 `repository` 占位符**——`package.json` 里的 `<your-org>/<your-repo>`，以及 `bugs` / `homepage`。
2. **建 GitHub 仓库并推上去**，加 `dsh-plugin` topic。
3. **补截图**到 `assets/`，否则 `screenshots.json` 指向的文件不存在。
4. **真机验收**（见下）。

## 5. 已知缺口

- **UI 端到端最后一步未验证**：按钮注册、弹窗打开、RPC 渲染、真实会话导出（17 轮 / 252 次工具）都实测过，但「点侧边栏会话 → header 出按钮 → 看到预览」这一串在测试 profile 里没走通（该 profile 会话列表展开异常）。重启主 GUI 后点一次「分享」即可确认。
- **`icon` 未提供**，市场会回退到作者头像。
- **阶段三未做**：体积优化、locale 接线（`locale/*.json` 已备但客户端还是硬编码中文）、长会话回归。
