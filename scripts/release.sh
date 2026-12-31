#!/usr/bin/env bash
# 建 GitHub Release，并把与 npm 上完全同一个 tarball 挂上去。
#
# 用法：
#   ./scripts/release.sh                    # 发当前 package.json 版本的 Release
#   ./scripts/release.sh --dry-run          # 只演练，不建 release、不上传
#   ./scripts/release.sh --notes-file x.md  # 用指定文件当 release 说明
#   ./scripts/release.sh --regenerate-notes # 兼容旧用法：重新生成自动说明
#   ./scripts/release.sh --publish          # 先跑 scripts/publish-npm.sh 再建 Release
#
# 认证二选一：
#   ./.tools/gh auth login                  # 首次（工作区自带的 gh 优先）
#   GITHUB_TOKEN=ghp_xxx ./scripts/release.sh
#
# 前提：main 已推到 origin（本脚本不会替你 push）。

set -euo pipefail

REPO="unknown3310v0/dsh-share-html"

cd "$(dirname "$0")/.."

DRY=0
NOTES=""
REGEN=0
CUSTOM_NOTES=0
DO_PUBLISH=0
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run)          DRY=1 ;;
    --regenerate-notes) REGEN=1 ;;
    --publish)          DO_PUBLISH=1 ;;
    --notes-file)       NOTES="${2:?--notes-file 后面要跟文件路径}"; CUSTOM_NOTES=1; shift ;;
    -h|--help)          sed -n '2,16p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "!! 未知参数：$1（--help 看用法）"; exit 2 ;;
  esac
  shift
done

# 版本号只有一个来源：package.json。别再在脚本里写死 tag 和文件名
# （0.1.0 时代就是这么写的，升到 0.6.0 时它还在发老包）。
NAME=$(node -p "require('./package.json').name")
VERSION=$(node -p "require('./package.json').version")
TAG="v$VERSION"
TGZ="$NAME-$VERSION.tgz"
[ -n "$NOTES" ] || NOTES=".out/RELEASE.md"
# 自动说明必须每次从当前版本重新生成。0.8.0 就踩过：.out/RELEASE.md 里
# 还是上一个版本的说明，脚本见文件存在就复用，结果 Release 页面挂错内容。
if [ "$CUSTOM_NOTES" -eq 0 ]; then
  REGEN=1
fi

echo "==> $NAME@$VERSION"
echo "    tag   $TAG"
echo "    tgz   $TGZ"

# ---------- 交叉校验：内核里的 VERSION 必须与 package.json 一致 ----------
# 两处版本号不同步的话，导出 HTML 里的水印会显示错版本，而且很难看出来。
KERNEL_VERSION=$(node -e '
  const s = require("fs").readFileSync("lib/kernel.js", "utf8")
  const m = s.match(/var VERSION = "([^"]+)"/)
  process.stdout.write(m ? m[1] : "")
')
if [ "$KERNEL_VERSION" != "$VERSION" ]; then
  echo "!! lib/kernel.js 里的版本（${KERNEL_VERSION:-未找到}）与 package.json（$VERSION）不一致"
  echo "   先跑 npm run build"
  exit 1
fi
echo "    内核版本一致 OK"

# ---------- 构建产物 ----------
echo "==> 构建 + 测试"
npm run build >/dev/null
npm test 2>&1 | tail -8

# ---------- 确认远端一致 ----------
echo "==> 确认 HEAD 与 origin/main 一致"
git fetch origin --tags --quiet
test "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" \
  || { echo "!! 本地 HEAD 与 origin/main 不一致，先 push"; exit 1; }
echo "    $(git rev-parse --short HEAD)"
if git rev-parse -q --verify "refs/tags/$TAG" >/dev/null; then
  echo "!! 本地已有 tag $TAG，但它指向 $(git rev-parse --short "refs/tags/$TAG")"
  echo "   如果是从旧提交打过 tag，先删：git tag -d $TAG && git push origin :refs/tags/$TAG"
  exit 1
fi

# ---------- 拿 tarball ----------
# 已发布的版本必须用 npm 上那一份，保证「Release 里的包」和「npm 上的包」逐字节相同；
# 本地重新 pack 出来的东西哪怕源码一样，压缩元数据也可能不同。
echo "==> 取 tarball"
NPM_URL=$(curl -sf "https://registry.npmjs.org/$NAME" | node -e '
  let s = ""; process.stdin.on("data", d => s += d).on("end", () => {
    try {
      const j = JSON.parse(s), v = process.argv[1]
      process.stdout.write(j.versions[v] ? j.versions[v].dist.tarball : "")
    } catch {}
  })' "$VERSION" 2>/dev/null || true)

if [ -n "$NPM_URL" ] && [ "$DO_PUBLISH" -eq 0 ]; then
  echo "    npm 上已有 $VERSION，直接下载那一份（保证与 npm 逐字节一致）"
  rm -f "$TGZ"
  curl -sfL -o "$TGZ" "$NPM_URL" || { echo "!! 下载 $NPM_URL 失败"; exit 1; }
  SOURCE="npm"
else
  if [ "$DO_PUBLISH" -eq 1 ]; then
    echo "==> 先发布到 npm"
    if [ "$DRY" -eq 1 ]; then
      bash scripts/publish-npm.sh --dry-run
      echo
      echo "演练到 npm 为止，不建 Release。"
      exit 0
    fi
    bash scripts/publish-npm.sh
  fi
  echo "    npm 上没有 $VERSION，本地 pack 一份"
  rm -f "$TGZ"
  npm pack --registry https://registry.npmjs.org >/dev/null
  SOURCE="local"
fi

test -f "$TGZ" || { echo "!! 没拿到 $TGZ"; exit 1; }
SHA=$(sha256sum "$TGZ" | cut -d' ' -f1)
SIZE=$(wc -c < "$TGZ" | tr -d ' ')
echo "    来源 $SOURCE"
echo "    大小 $SIZE 字节"
echo "    sha256 $SHA"
# 产物校验不再写死期望值：比的是「从 registry 下载的东西」与「等下上传的东西」是否同一份，
# 而不是一个迟早会过期的手抄常量。

# ---------- Release 说明 ----------
if [ "$REGEN" -eq 1 ] && [ -f "$NOTES" ]; then
  echo "==> --regenerate-notes：丢弃旧的 $NOTES"
  rm -f "$NOTES"
fi
if [ ! -f "$NOTES" ]; then
  echo "==> 生成 $NOTES"
  # 说明从 git 历史推导：上一个 tag 到 HEAD 之间的提交标题。
  # 早于第一个 tag 的提交全部算进来（首次发版的情况）。
  PREV_TAG=$(git describe --tags --abbrev=0 "HEAD^" 2>/dev/null || true)
  mkdir -p "$(dirname "$NOTES")"
  {
    echo "# $TAG"
    echo
    echo "把一次 DSH 会话导出为**单个自包含 HTML 文件**，观感对齐 DSH 本身。"
    echo
    echo "## 安装"
    echo
    echo '```bash'
    echo "dsh plugin --profile web add https://github.com/$REPO/releases/download/$TAG/$TGZ"
    echo '```'
    echo
    echo "也可以直接用 npm：\`dsh plugin --profile web add $NAME@$VERSION\`。装完重启 \`dsh web\`。"
    echo
    echo "## 这个版本改了"
    echo
    # 去掉纯发版提交（release/chore/revert），它们对读的人没有信息量。
    RANGE="${PREV_TAG:+$PREV_TAG..}HEAD"
    git log --no-merges --format='- %s' "$RANGE" \
      | grep -Ev '^- (release|chore|revert)(\(.*\))?:' || true
    if [ -n "$PREV_TAG" ]; then
      echo
      echo "上一版：https://github.com/$REPO/releases/tag/$PREV_TAG"
    fi
  } > "$NOTES"
  echo "    ${PREV_TAG:-（无上一个 tag）} → $(wc -l < "$NOTES") 行"
fi
echo "    $NOTES"

# ---------- 找 gh ----------
# gh 可能没进系统 PATH：优先用工作区里自带的 .tools/gh
GH=""
if [ -x "./.tools/gh" ]; then
  GH="./.tools/gh"
elif command -v gh >/dev/null 2>&1; then
  GH="gh"
fi
if [ -n "$GH" ] && ! "$GH" auth status >/dev/null 2>&1; then
  echo "!! $GH 还没登录，先跑：$GH auth login"
  exit 1
fi
if [ -z "$GH" ] && [ -z "${GITHUB_TOKEN:-}" ]; then
  echo "!! 既没有 gh 也没有 GITHUB_TOKEN，无法建 Release"
  exit 1
fi

if [ "$DRY" -eq 1 ]; then
  echo
  echo "演练完毕，没有创建 Release。要发的资产："
  echo "    $TAG  ←  $TGZ（$SIZE 字节）"
  echo "    说明文件 $NOTES"
  exit 0
fi

# ---------- 建 tag + Release ----------
echo "==> 建 tag $TAG"
git tag -a "$TAG" -m "$TAG"
git push origin "$TAG"

echo "==> 建 Release"
if [ -n "$GH" ]; then
  echo "    用 $GH"
  if "$GH" release view "$TAG" --repo "$REPO" >/dev/null 2>&1; then
    echo "    release 已存在，改为上传/覆盖资产"
    "$GH" release upload "$TAG" "$TGZ" --repo "$REPO" --clobber
  else
    "$GH" release create "$TAG" "$TGZ" \
      --repo "$REPO" \
      --title "$TAG" \
      --notes-file "$NOTES" \
      --latest
  fi
else
  echo "    用 curl + GITHUB_TOKEN"
  : "${GITHUB_TOKEN:?需要 GITHUB_TOKEN 环境变量（repo 权限）}"
  API="https://api.github.com/repos/$REPO"
  GIT_SHA=$(git rev-parse HEAD)

  curl -sf -X POST "$API/git/refs" \
    -H "Authorization: Bearer $GITHUB_TOKEN" \
    -H "Accept: application/vnd.github+json" \
    -d "{\"ref\":\"refs/tags/$TAG\",\"sha\":\"$GIT_SHA\"}" >/dev/null 2>&1 \
    || echo "    tag 已存在，继续"

  REL=$(curl -sf -X POST "$API/releases" \
    -H "Authorization: Bearer $GITHUB_TOKEN" \
    -H "Accept: application/vnd.github+json" \
    -d "$(node -e '
      const fs = require("fs")
      console.log(JSON.stringify({
        tag_name: process.argv[1],
        name: process.argv[1],
        body: fs.readFileSync(process.argv[2], "utf8"),
        draft: false,
        prerelease: false,
        make_latest: "true",
      }))' "$TAG" "$NOTES")" 2>/dev/null) || \
  REL=$(curl -sf "$API/releases/tags/$TAG" \
    -H "Authorization: Bearer $GITHUB_TOKEN" -H "Accept: application/vnd.github+json")

  UPLOAD=$(echo "$REL" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);console.log((j.upload_url||"").replace(/\{.*\}$/,""))})')
  test -n "$UPLOAD" || { echo "!! 拿不到 upload_url"; exit 1; }

  curl -sf -X POST "$UPLOAD?name=$TGZ" \
    -H "Authorization: Bearer $GITHUB_TOKEN" \
    -H "Content-Type: application/gzip" \
    --data-binary "@$TGZ" >/dev/null
  echo "    资产已上传"
fi

# ---------- 上传版本无关的稳定别名 ----------
# README 和市场条目用的是 releases/latest/download/dsh-share-html.tgz —— 不带版本号，
# 这样发新版不用改文档、链接也不会烂。只传带版本号的资产会让那个链接 404
# （v0.7.0 踩过一次）。别名与版本化资产同源同字节，只是换个名字。
ALIAS="$NAME.tgz"
echo "==> 上传稳定别名 $ALIAS"
mkdir -p .out
cp "$TGZ" ".out/$ALIAS"
if [ -n "$GH" ]; then
  "$GH" release upload "$TAG" ".out/$ALIAS" --repo "$REPO" --clobber
else
  curl -sf -X POST "$UPLOAD?name=$ALIAS" \
    -H "Authorization: Bearer $GITHUB_TOKEN" \
    -H "Content-Type: application/gzip" \
    --data-binary "@.out/$ALIAS" >/dev/null
fi

# ---------- 校验 ----------
echo
echo "==> 校验（必须 200 且字节与本地一致）"
# 发布瞬间 CDN 还没传播完，网页下载地址会返回 404 而 API 里资产已是 uploaded。
# 实测约 1 分钟后转 200，所以这里重试，不要一看到 404 就判失败。
URL="https://github.com/$REPO/releases/download/$TAG/$TGZ"
CODE=000
for i in $(seq 1 18); do
  CODE=$(curl -sL -o /dev/null -w "%{http_code}" "$URL")
  [ "$CODE" = "200" ] && break
  echo "    HTTP $CODE —— CDN 还没传播完，10 秒后重试（$i/18）"
  sleep 10
done
test "$CODE" = "200" || { echo "!! 资产下载不到（已重试 18 次），别当发布成功"; exit 1; }

# 稳定别名要单独验：它走 /releases/latest/ 这条路径，传播通常比版本化的慢
ALIAS_URL="https://github.com/$REPO/releases/latest/download/$ALIAS"
ACODE=000
for i in $(seq 1 12); do
  ACODE=$(curl -sL -o /dev/null -w "%{http_code}" "$ALIAS_URL")
  [ "$ACODE" = "200" ] && break
  echo "    $ALIAS HTTP $ACODE —— 等 latest 指针就位，10 秒后重试（$i/12）"
  sleep 10
done
if [ "$ACODE" != "200" ]; then
  echo "!! 稳定别名下载不到：$ALIAS_URL"
  echo "   README 里那条安装命令会 404，必须补上传再继续"
  exit 1
fi
echo "    $ALIAS HTTP 200"

curl -sfL -o "$TGZ.download" "$URL"
DL_SHA=$(sha256sum "$TGZ.download" | cut -d' ' -f1)
DL_SIZE=$(wc -c < "$TGZ.download" | tr -d ' ')
rm -f "$TGZ.download"
echo "    HTTP $CODE   下载大小 $DL_SIZE 字节"
test "$DL_SIZE" = "$SIZE" || { echo "!! 大小不一致：期望 $SIZE，实际 $DL_SIZE"; exit 1; }
test "$DL_SHA" = "$SHA"   || { echo "!! sha256 不一致，下载到的不是我们发的包"; exit 1; }
echo "    与本地逐字节一致 OK"

echo
echo "已发布：https://github.com/$REPO/releases/tag/$TAG"
