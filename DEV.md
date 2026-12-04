# 本地开发与热更新

> 这套流程解决一个问题：**改一行代码就想看到效果，而不是每次都 `npm version` + `npm publish` + 重装。**

---

## 现状（已配好）

| 项 | 值 |
|---|---|
| 插件在 profile 里的装法 | `link:/home/6000002866/projects/dsh-share-html`（不是 npm 副本，改源码即生效） |
| 热更监视范围 | 只监视本插件的 `lib/`，不监视整个 profile |
| 主 GUI | `http://127.0.0.1:3080`（`dsh web`） |
| 备份 | `~/.dsh/profiles/web/{package.json,cordis.patch.yml}.bak-hmr-20261202-170333` |

---

## 日常开发：一个终端，一条命令

```bash
cd ~/projects/dsh-share-html
npm run dev          # 进测试；想快用 npm run dev:fast
```

然后正常改代码、正常保存。**不需要重启 DSH，也不需要刷新页面**（浏览器半会自动换，React 状态会重置，属于预期行为）。

### 改动会怎么生效

```
┌─ src/host/*.ts（内核：归轮、渲染、脱敏、Markdown）
│    npm run dev 里 esbuild 重打 lib/kernel.js（约 100ms）
│    → 触碰 lib/index.js
│    → dsh-hmr 监听到变化，热重载 share-html 这个插件条目
│    → 宿主半换新；浏览器下一次 RPC 就走新代码
│
├─ lib/client.js（浏览器半：按钮、弹窗、预览、下载）
│    → dsh-client-hmr 每 500ms 轮询它的 mtime/ctime/size
│    → 变了就推送 SSE，页面原地重建插件（0.5 秒内）
│
└─ package.json / cordis.patch.yml（配置层）
     → dsh-hmr 的 profile 配置监听，自动重组
```

### 唯一需要手动的情况

**改了 `lib/client.js` 但没保存进磁盘**（比如只改了 `src/` 下的客户端源文件）。目前 `client.js` 是手写提交的、没有构建步骤，所以直接改 `lib/client.js` 就行。

---

## 什么时候才发版

不是每次改动都发版。建议的门槛：

```bash
npm run dev        # 改完，测试全绿是硬门槛
# 然后在你真实的 dsh web 里按验收清单点一遍 ↓
```

### 验收清单（5 条，固定不变）

1. 打开任意会话 → 顶部工具栏出现「分享」按钮
2. 点击 → 弹窗正常打开，不白屏、不报错
3. 「对话 / 过程 / 完整」三档各导出一次，都能下载
4. `grep -c '<script' 导出文件.html` 结果为 `0`（离线承诺）
5. 用一个**含定时任务**的会话导出 → 轮次分组正确，定时触发的轮次有标记、不并进上一轮

全过 → 发版，见下面「发版一条龙」。有一条没过 → 不发，继续在 dev 里修。

### 发版一条龙

版本号只改一处，其余全从 `package.json` 推导（脚本里有交叉校验，改漏会拦住）：

```bash
npm version 0.6.1 --no-git-tag-version   # ① 改 package.json + package-lock.json
sed -i "s/VERSION = '.*'/VERSION = '0.6.1'/" src/host/index.ts   # ② 内核版本
npm run build && npm test                # ③ 测试全绿是硬门槛
git commit -am "release: v0.6.1" && git push origin main          # ④ 推远程

./scripts/publish-npm.sh                 # ⑤ 发 npm（会自己再 build+test、核对 sha256）
./scripts/release.sh                     # ⑥ 建 GitHub Release + tag，资产取 npm 上那一份
```

⑥ 会先下载 npm 上已发布的 tarball 再上传，所以 **Release 里的包和 npm 上的包逐字节相同**（sha256 一致），不再靠手抄常量比对。

| 脚本 | 做什么 | 常用参数 |
|---|---|---|
| `scripts/publish-npm.sh` | 打包 → 发 npm → 轮询 registry 直到该版本可见 → 下载回来比对 sha256 | `--dry-run` 只演练 |
| `scripts/release.sh` | 校验版本一致 → 取 npm 上的包 → 生成说明 → 打 tag → 建 Release → 回下载比对 | `--dry-run`、`--regenerate-notes`、`--notes-file x.md`、`--publish`（先发 npm 再建 Release） |

`release.sh --regenerate-notes` 从 git 历史生成说明：上一个 tag 到 HEAD 之间的提交标题，自动滤掉 `release:`/`chore:`/`revert:`。想写得更具体就用 `--notes-file` 指定一个手写文件。

### 版本号约定

| 改动性质 | 版本 |
|---|---|
| 改内部结构、修 typo、加注释、补测试 | **不发版**，只 commit |
| 修 bug、小改动 | patch（`0.5.2`） |
| 新功能、行为变化 | minor（`0.6.0`） |
| 折叠/归轮逻辑重做（用户能感知的形态变化） | 可以一步到位切 `1.0.0` |

**commit 标题用中文**（`fix: 折叠头只折叠过程`，`type:` 前缀保留英文），
正文说清「为什么改、根因、怎么验」。完整的语言约定、type 取值、踩坑清单和发版后自查表见
[CONVENTIONS.md](./CONVENTIONS.md)——发版前扫一眼那里的 §5。

---

## 回滚

想回到「npm 正式版 + 不监视模块」的状态：

```bash
# 1. 插件切回 npm 版本
dsh plugin --profile web add dsh-share-html@0.6.0

# 2. 配置回滚（去掉刚加的 hmr 段）
cp ~/.dsh/profiles/web/cordis.patch.yml.bak-hmr-20261202-170333 \
   ~/.dsh/profiles/web/cordis.patch.yml
```

只想**临时**关掉模块热更、保留 link 装法：把 `cordis.patch.yml` 里那段 `- id: hmr` 的 `root` 改回 `[]` 即可（改完自动生效，不用重启）。

---

## 常见疑问

**Q：热更会影响我其他会话/插件吗？**
不会。`root` 只指向 `dsh-share-html/lib` 一个目录，其他插件的文件根本不在监视范围里。

**Q：为什么不开 `root: ["."]`（监视整个 profile）？**
那样会把 profile 下 20+ 个插件的全部源文件都塞进 chokidar，CPU 和内存开销明显，而且大多是你不需要热更的。精确到一个目录才划算。

**Q：宿主半热重载失败怎么办？**
`dsh-hmr` 会保留上一版插件继续运行并在日志里报错，不会把整个 DSH 搞挂。修好源码保存即可，watch 会再打一次。真出不来就重启 `dsh web`。

**Q：为什么 `lib/client.js` 也要 `touch`？**
其实不用——它是被 `dsh-client-hmr` 主动轮询的，写进去就生效。watch 脚本只负责内核那条线。

**Q：改了源码但没反应？**
按顺序查：① `npm run dev` 还在跑吗 → ② 保存进磁盘了吗 → ③ `ls -l lib/kernel.js lib/index.js` 看 mtime 有没有更新 → ④ 看 `dsh web` 终端里有没有 `hmr` 的报错。
