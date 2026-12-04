# 提交、发版与文档约定

> **读者**：这个仓库的常驻发版会话（以及以后按定时任务跑发版的 agent）。
> **怎么读**：§0 是唯一约束（语言、开头发版确认），§1 起是操作顺序，§3 是踩过的坑，
> §5 是每次发版后必须自查的清单。看代码先看 [DEV.md](./DEV.md)，看怎么发先看 [PUBLISHING.md](./PUBLISHING.md)。

---

## 0. 硬性约定（不要临时改）

### 0.1 语言

| 东西 | 语言 | 例子 |
|---|---|---|
| **commit 标题** | 中文（`type:` 前缀保留英文） | `fix: 折叠头不再吞掉正文`, 不是 `fix: turn header no longer swallows the body` |
| **commit 正文** | 中文；技术名词、路径、命令、报错原文照抄 | 保留 `minimumReleaseAge` / `.npmrc` / 英文报错原文不翻译 |
| **CHANGELOG** | 中文 | 同上 |
| **README / INSTALL** | 中文正文，命令与字段英文 | 给内网同事看，不要夹「给领导看」之类的读者标注 |
| **代码注释、标识符** | 英文 | 保持现有代码风格 |
| **npm `description`、市场条目 `description.en`** | 英文 | 市场和 npm 页面只显示 en；`description.zh` 给中文市场 |

**为什么写死**：33 条历史 commit 里 26 条英文、7 条中文，同一天里也可能两种混着出现
（`2026-12-02` 那天 `docs: drop audience-specific wording` 与 `fix: 用户附件卡片…` 紧挨着）。
原因不是谁改了规矩，而是每个上线会话没有拿到「用哪种语言」的指令，模型只能猜默认值：
早期是「用户说中文、往开源仓库推 → 猜英文」，后期用户口头说中文多了 → 猜中文。
**只要没人写下来，每个新会话都会重新猜一次，定时任务更会。** 这一节就是为了终止这个漂移。

**历史不回改**：已有 33 条保持原样。改历史要 force-push，成本远大于收益，而且 clone 过的人会对不上。
统一从这条约定落地之后的第一个 commit 开始。

### 0.2 发版必须有人点头

定时任务或新会话执行**发版动作**（`npm publish`、建 tag/Release、改 `dist-tags`、`npm deprecate`）前，必须先在会话里拿到一句明确确认。
**因为 npm 的版本号一旦发出去就删不掉**（72 小时后连删都不能，见 §3.1），
提前 5 秒问一句，比事后标 deprecated、改文档、劝人升级便宜得多。

只读动作不需要确认：`npm view`、`git log`、`curl registry`、`npm pack`、`npm run build/test`。

### 0.3 建完 GitHub Release 就不再往 main 加提交

`release.sh` 把 tag 打在当时的 HEAD 上，发版之后再补提交会让 tag 看起来落后，
补个说明就得 force-push 改历史（v0.7.0 已经踩过一次，见 §3.3b）。
想改发版说明就改 `.out/RELEASE.md` 重跑 `release.sh --notes-file`，不动历史。

---

## 1. 提交规范（Conventional Commits + 中文标题）

### 1.1 格式

```
<type>: <中文标题，动词开头，说清改了什么>

<为什么改、根因是什么、怎么验证的。可以多段，可以用列表>

<可选：Refs #12 / 关联的上一个 commit hash / 版本号>
```

- **标题 ≤ 50 字**，不加句号，不要堆 `feat` `fix` 之外的词。
- **一条 commit 只做一件事**。修 bug 顺手改文档 → 拆成两条，或者用 `chore:` 合并说明。
- **正文讲「为什么」，不要复述 diff**。`git diff` 自己能回答「改了什么」，回答不了「为什么改、踩了什么坑、怎么验证」。
- 中文标题里不出现「完成了」「进行了」这类空的动词。

### 1.2 type 取值（只用这 8 个）

| type | 用在 | 是否触发发版 |
|---|---|---|
| `feat` | 用户能感知的新功能 | 是（minor） |
| `fix` | 修 bug，行为纠正 | 是（patch） |
| `perf` | 只改性能，行为不变 | 是（patch，可攒） |
| `docs` | README / INSTALL / PUBLISHING / DEV 等纯文档 | 否（但改 README 要发版才能上 npm 页面，见 §3.4） |
| `chore` | 脚本、配置、依赖、`.gitignore` | 否 |
| `test` | 只加/改测试 | 否 |
| `refactor` | 不改变行为的重构 | 否 |
| `revert` | 回退。正文必须写清回退哪个 hash、为什么 | 视回退内容 |

`release: vX.Y.Z` 是保留给版本提交的专用前缀（不是 Conventional type），见 §2.1。

### 1.3 例子

```
fix: 折叠头只折叠过程，不再把正文一起收进去

0.4.x 把一轮的全部内容塞进 <details class="turn">，展开折叠时正文也
跟着收起。截图看是「已完成，用时 4分54秒」下面直接跟着别的轮次，
用户报的『首轮错误折叠其他轮次』就是这个。

改成三层：turn（正文，永不折叠）→ process（过程，可折叠）→ tool（每
组工具调用，可折叠）。deeper 的单测覆盖 26 条 assistant 消息的轮次。

Refs 88a2557 （引入该折叠头）
```

```
chore: publish-npm.sh 打印 registry 上的实际版本，不用再手抄 sha

核对 sha256 时脚本原来拿 dist-tags.latest 下载——新版本生效前 latest
还指着旧版，于是必然下错包并报「与本地不同」（0.5.1 就这样误报过一次，
见 470eb69）。现在按版本号取 tarball，并同时打印 registry 的 latest。
```

### 1.4 提交前自查

```bash
git status --short            # 只该有本意要提交的文件
git diff --cached --stat      # 别把 .scratch/ .out/ *.tgz node_modules/ 带进去
git log -1 --format=%B        # 中文标题？正文说了为什么？
```

`lib/kernel.js` **是构建产物**（`scripts/build.mjs` 打出来的），但仓库里提交了它。
改源码的 commit 必须一起提交重新构建过的 `lib/kernel.js`，否则源码与发布物脱节；
反之只跑 `npm run build` 产生的 diff 不要单独 commit。

---

## 2. 发版规范

### 2.1 版本号

| 改动 | 版本 | 说明 |
|---|---|---|
| 用户能感知的新功能 / 导出形态变化 | minor | `0.6.0 → 0.7.0` |
| 修 bug | patch | `0.7.0 → 0.7.1` |
| 纯文档、脚本、测试 | 不发版 | 只 commit。**例外**：README 改动要让 npm 页面生效必须发版 |
| 折叠/归轮逻辑重做 | 可以一步到 `1.0.0` | 需人工确认 |

**别为了「凑一个号」连发**。上一轮 12-01 一天发了 7 个版本（0.2.0→0.5.0），其中 3 个是自己引入又自己修的 bug，
后果见 §3.1。发版前先问：这个改动验证过了吗？能不能攒到下一个功能一起发？

### 2.2 顺序（严格照做）

```bash
# 0) 本地验收（DEV.md「验收清单」5 条），测试全绿是硬门槛
npm run dev

# 1) 版本号：只改 package.json，其余从它推导
npm version 0.7.0 --no-git-tag-version
sed -i "s/VERSION = '.*'/VERSION = '0.7.0'/" src/host/index.ts   # 内核里的版本

# 2) 构建 + 测试 + 提交 + 推送（publish-npm.sh 会拒绝 HEAD ≠ origin/main）
npm run build && npm test
git add -A && git commit -F - <<'EOF'
release: v0.7.0

<这个版本包含什么，一句话列表>
EOF
git push origin main

# 3) 发 npm：打包 → 发布 → 轮询 registry 直到该版本可见 → 下载回来比 sha256
./scripts/publish-npm.sh
./scripts/publish-npm.sh --dry-run      # 不确定时先演练

# 4) 建 GitHub Release + tag：资产直接取 npm 上那一份，保证逐字节相同
./scripts/release.sh
```

`release.sh` 的说明文档从 git 历史生成（自动滤掉 `release:`/`chore:`/`revert:`），
所以 **commit 标题就是 Release Notes 的正文** —— 中文标题的直接效果是 Release 页面也是中文。这是中文标题的第二个好处。

### 2.3 发版后半小时内要做的三件事

```bash
# ① registry 真的切了 latest（别信命令输出）
npm view dsh-share-html version dist-tags --registry https://registry.npmjs.org

# ② 刚发出去 30 分钟内，同事的安装命令会拿到旧版（pnpm minimumReleaseAge，见 §3.6）
#    文档里的安装命令必须带 --config.minimumReleaseAge=0

# ③ README / INSTALL 里写死版本号的地方同步更新
grep -rn "0\.[0-9]\.0" README.md INSTALL.md PUBLISHING.md | grep -v minimumReleaseAge
```

---

## 3. 踩过的坑（这一节是这份文档存在的理由）

每条都写了复数遍的「现象 → 根因 → 做法」。下次遇到同样的报错，直接照「做法」办。

### 3.1 npm 版本发出去就删不掉；带 bypass_2fa 的 token 更是什么都删不掉

- **现象**：`npm unpublish` 返回 `403 Granular access tokens that bypass two-factor authentication may not perform this action`
  （[gh.io/npm-gat-bypass2fa-deprecation](https://gh.io/npm-gat-bypass2fa-deprecation)）。
- **根因**：为了能发布，token 勾了 Bypass 2FA；npm 禁止这类 token 执行账号级敏感操作（删版本、改用户设置）。
  加 `--otp` 也不能救——被拒的是 token 类型，不是缺少验证码。
  另外超过 72 小时的版本本来就不允许 unpublish。
- **做法**：
  1. **发版前想清楚**，唯一真正的防御是别发错版本；
  2. 发错了 → `npm dist-tag add dsh-share-html@<已知好版本> latest` 回退 latest（这个操作 token 可以做）；
  3. 旧版 → `npm deprecate` 打标注（可以回报），文案写「历史版本，不建议使用。请升级到最新版本」，不要写死版本号；
  4. 真有版本必须删 → 只能人上 <https://www.npmjs.com/package/dsh-share-html> → Settings → Delete versions，带 OTP。
- **token 权限自查**：`curl -s -H "Authorization: Bearer $TOK" https://registry.npmjs.org/-/npm/v1/tokens | ...` 看 `bypass_2fa`。
  `/-/npm/v1/user` 对这类 token 返回 403，是预期行为，不要在它上面浪费时间。

### 3.2 `npm deprecate` 批量改会 422，且写入不是强一致

- **现象 A**：`npm deprecate "dsh-share-html@^0.3.0" "..."` 返回 `422 Unprocessable Entity`。
  区间里各版本当前标注不一致时（有的已标注、有的没有），npm 整批拒绝。
- **做法**：**一次一个精确版本**，只对真的需要改的版本跑。
- **现象 B**：命令返回后立刻查，还是旧标注；`0.5.0` 等 15 秒才更新。
- **做法**：改完至少等 10–20 秒再核对，做不到就重查两三次。**不要因为一次没查到就再改一遍**（会覆盖成你要的文案，但也可能撞上 422）。

### 3.3 发布有静默延迟，别按命令输出判定成功

- **现象**：`npm publish` 打印 `+ dsh-share-html@0.6.0`，但 registry 的 `dist-tags.latest` 还是上一版，tarball 也下到旧的。
  `470eb69` 那次就是为了这个误报了「registry 上的包与本地不同」。
- **做法**：判定标准只有一个 —— **`npm view dsh-share-html@<版本> version` 能看到该版本，且下载回来的 tarball sha256 与本地 pack 一致**。
  这也是 `publish-npm.sh` 现在做的事；写新脚本时照抄这个口径，不要按 `dist-tags.latest` 下载后再比。
- GitHub Release 同理：`gh release create` 刚返回时，`releases/download/` 的下载链接可能 404 约一分钟（`07188f6` 修的就是它）。
  脚本里带重试，手工验证时也请重试。

### 3.3b tag 打在 HEAD 上：发版之后不要再往 main 加提交

- **现象**（v0.7.0 实际踩到）：`release.sh` 建完 tag 之后，又想补一条文档提交说明变更，
  结果发现 tag 指向的是那条新提交，改它就等于改 tag —— 只能 `--force-with-lease` 重推，还得
  `--allow-empty` 才保得住内容不变。纯属自找的麻烦。
- **根因**：`release.sh` 里 `git tag -a "$TAG"` 打的是**当时的 HEAD**，不是 `release:` 提交本身。
  所以「Release 之后再加的任何提交」都会让 tag 看起来落后，补说明的冲动一起就要动历史。
- **做法**（按优先级）：
  1. **建 Release 之后就别再往 main 上加提交**。要发的写完再跑发版；
  2. 只是想改发版说明 → 改 `.out/RELEASE.md` 再 `./scripts/release.sh --notes-file .out/RELEASE.md`
     （脚本检测到 tag 已存在会跳过建 tag，只更新 Release 正文），**不动历史**；
  3. 补历史的说明 → 加一条新提交，别 amend。`git log --grep` 一样能搜到；
  4. 万不得已要 amend 已发版的内容 → 那条提交必须是**空提交**（`--allow-empty`），
     用 `--force-with-lease` 推，推完立刻核对 `git rev-parse --short v<ver>^{commit}` 与
     `git ls-remote --tags origin` 是否一致。
- **顺带**：`release.sh` 只上传带版本号的资产（`dsh-share-html-<ver>.tgz`），**不会**上传版本无关的
  `dsh-share-html.tgz`。而 README 和市场条目用的是 `releases/latest/download/dsh-share-html.tgz` ——
  漏传就会 404。发版后务必补：
  ```bash
  cp dsh-share-html-<ver>.tgz .out/dsh-share-html.tgz
  ./.tools/gh release upload v<ver> .out/dsh-share-html.tgz --clobber
  # 等 CDN 传播（实测约 45–60 秒）再验，200 且与 npm tarball 逐字节一致才算过
  ```

### 3.4 README 改了不等于 npm 页面上改了

- **现象**：改完 README 推 GitHub，npmjs.com 的包页面还是旧 README。
- **根因**：npm 页面上的 README 来自**发布时的 tarball**。
- **做法**：改 README 想让它上 npm 页面 → 必须发一个 patch 版本（这就是 `c634520 release: v0.1.1` 存在的原因）。
  不想发版就只在 GitHub 上生效。

### 3.5 描述性文件要跟代码对齐，别「先写再说」

- `dsh-plugin.json` 是第三方市场扫描器的准入声明（`inject`、`disclosure.networkRequests: none` 等），
  **每一条都会被对代码核**。改 `lib/index.js` 的 inject 或引入网络请求，必须同步改它。
- `screenshots.json` 列的是相对仓库根的路径，图片必须真的在 `assets/` 里，否则市场详情页是空图位。
- 市场条目（awesome-dsh-plugin 的 `data/plugins/<owner>__<repo>.yml`）里 **`description.en` 改动会触发人工重审**，不是自动生效；
  改之前先确认值得。

### 3.6 刚发出去的版本，同事装不到（pnpm minimumReleaseAge）

- **现象**：registry 上 `latest = 0.7.0`，`pnpm view` 也说 0.7.0，但同事 `dsh plugin add dsh-share-html` 装到 0.6.0。
- **根因**：pnpm 的 `minimumReleaseAge` 保护会跳过「发布不满 N 分钟」的版本，回退到上一个。
  实测（pnpm 11.23）：`0`/`1` 分钟 → 新版；`60` 分钟 → 上一版；`1440` 分钟 → 上两版。
- **做法**：**所有对外安装命令统一带 `--config.minimumReleaseAge=0`**（README、INSTALL、Release Notes 都是）。
  不要在发新版本来「修」这个问题——新版一样会被跳过。
- 排查顺序：`dsh plugin --profile web why dsh-share-html` → `npm view dsh-share-html@latest version` → 加参数重装。

### 3.7 内网镜像 / 公司环境

- 这台机器的 `~/.npmrc` 指向公司 Artifactory（`artxa.zte.com.cn`），所以**所有 npm 命令显式带 `--registry https://registry.npmjs.org`**，
  并且 `npm_config_cache=$PWD/.npm-cache`（默认缓存目录在沙箱外，只读）。
- 发布 token 放**项目内 `.npmrc`**（已在 `.gitignore`）。不要去动 `~/.npmrc`：里面有公司 registry 和 `strict-ssl=false`，改了会影响其他项目。
  `.npmrc` 里的 `_authToken` **任何日志、commit、文档里都不许回显**，检查时只打印前 8 位。
- `gh` 不在 PATH 上，用 `./.tools/gh`（`release.sh` 已自动优先它）。
- 内网镜像同步有延迟；核对「同事能装到最新」时要查镜像的 dist-tags，不要只看 npmjs。

### 3.8 `npm view` 的退出码不能当「存在性判断」

- **现象**：用 `npm view "$NAME@$VERSION" version` 的退出码判断版本是否存在，偶发误判（网络抖动 / 镜像行为都会让它非零）。
- **做法**：`publish-npm.sh` 里已经这么写并实测可用，但**在新脚本里要判断「已存在」时，优先直接读 packument**（`curl registry/<name>` 解析 `versions`），
  退出码只当辅助信号。`npm view` 失败时打一行原始输出，别静默当 false。

### 3.9 沙箱边界

- 会话的文件沙箱只允许写工作区。`~/.dsh/profiles/web/`、`~/.npmrc` 这类路径**不要尝试写入**，需要人做就明说。
- 临时产物一律放 `.scratch/`（已 gitignore），不要污染仓库根目录。

### 3.10 热更新与发版的边界

- 改代码用 `npm run dev`（改完立即在 `http://127.0.0.1:3080` 生效），**不要为了看效果发版**。
- 只有过了 DEV.md 的 5 条验收清单、并且测试全绿，才进入 §2.2 的发版顺序。

---

## 4. 定时发版任务的额外约束

以后可能接定时任务跑发版，它没有人在旁边看，所以：

1. **没有可发的东西就什么都不做**。上一次 tag 之后没有 `feat`/`fix`/`perf` 提交 → 直接汇报「无待发内容」，不要为了有产出而发版本。
2. **只允许发 patch/minor**（按 §2.1 判断）；要发 major 必须停下来问人。
3. **不允许**执行 `npm unpublish`、`npm owner`、改 token、改 `dist-tags` 的回退操作——这些一律交给人。
4. **发版前必须先跑** `npm run build && npm test`，任何失败即中止并如实报告，不得跳过或注释测试。
5. **发版后按 §2.3 三项验收**，其中任一不满足就报「部分成功」并列明哪一步没达成，不要报「全部完成」。
6. 汇报口径：`版本号 / commit hash / npm 上的 latest / Release 链接 / 验收三项结果`，缺一项就写「未验证」。

---

## 5. 每次发版后的自查表

- [ ] `git log --oneline` 里本条 commit 的标题是**中文**，`type` 合法（§1.2）
- [ ] `package.json` / `src/host/index.ts` / `lib/kernel.js` 的版本号一致（`release.sh` 会拦）
- [ ] `npm view dsh-share-html version` 等于新版本
- [ ] 下载的 tarball sha256 与本地 `npm pack` 一致（`publish-npm.sh` 自动比）
- [ ] `release.sh` 建出的 Release 资产能下载，且文件名不带版本号的稳定链接可用
      （**多半 404**，见 §3.3b：要手工补传 `dsh-share-html.tgz`）
- [ ] `git rev-parse --short v<ver>^{commit}` 与 `git ls-remote --tags origin` 一致（tag 没漂）
- [ ] README / INSTALL 里写死的版本号已同步
- [ ] 安装命令带 `--config.minimumReleaseAge=0`
- [ ] 若改了 `inject` / 网络行为 → `dsh-plugin.json` 已同步

---

## 6. 相关文档

| 文档 | 讲什么 |
|---|---|
| [README.md](./README.md) | 用户入口：这是什么、怎么装、长什么样 |
| [INSTALL.md](./INSTALL.md) | 安装指引全文：三种装法、内网源、排错、版本说明 |
| [DEV.md](./DEV.md) | 本地开发与热更新、验收清单、发版一条龙 |
| [PUBLISHING.md](./PUBLISHING.md) | 发布路线、插件市场上架 |
| [KNOWN-ISSUES.md](./KNOWN-ISSUES.md) | 还没修的问题 |
| [DSH-REFERENCE.md](./DSH-REFERENCE.md) | DSH 渲染结构参考（对齐它的依据） |
