#!/usr/bin/env bash
# 建 GitHub Release 并把 tarball 传上去。
#
# 用法（二选一）：
#   gh auth login                                    # 首次
#   ./scripts/release.sh                             # 用 gh
#
#   GITHUB_TOKEN=ghp_xxx ./scripts/release.sh        # 用 PAT
#
# 前提：main 已推到 origin（本脚本不会替你 push）。

set -euo pipefail

REPO="unknown3310v0/dsh-share-html"
TAG="v0.1.0"
TGZ="dsh-share-html-0.1.0.tgz"
NOTES=".out/RELEASE.md"

cd "$(dirname "$0")/.."

test -f "$TGZ"  || { echo "缺 $TGZ，先跑: npm run build && npm pack"; exit 1; }
test -f "$NOTES" || { echo "缺 $NOTES"; exit 1; }

echo "==> 产物校验"
ACTUAL=$(sha256sum "$TGZ" | cut -d' ' -f1)
EXPECT="2b55e3a16d1256a1a43df4cbe3180c6f1975310a5390c74ea3883bf6520fa03a"
if [ "$ACTUAL" != "$EXPECT" ]; then
  echo "!! sha256 不匹配"
  echo "   expect: $EXPECT"
  echo "   actual: $ACTUAL"
  echo "   若你刚重新 pack 过就更新脚本里的 EXPECT，否则别发。"
  exit 1
fi
echo "    sha256 OK  ($ACTUAL)"

echo "==> 确认 tag 与远端一致"
git fetch origin --tags --quiet
test "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" \
  || { echo "!! 本地 HEAD 与 origin/main 不一致，先 push"; exit 1; }

# gh 可能没进系统 PATH：优先用工作区里自带的 .tools/gh
GH=""
if [ -x "./.tools/gh" ]; then
  GH="./.tools/gh"
elif command -v gh >/dev/null 2>&1; then
  GH="gh"
fi

if [ -n "$GH" ]; then
  echo "==> 用 $GH"
  if ! "$GH" auth status >/dev/null 2>&1; then
    echo "!! gh 还没登录，先跑："
    echo "     $GH auth login"
    echo "   （选 GitHub.com → HTTPS → Login with a web browser）"
    exit 1
  fi
  echo "==> gh release create $TAG"
  if "$GH" release view "$TAG" --repo "$REPO" >/dev/null 2>&1; then
    echo "    release 已存在，改为上传/覆盖资产"
    "$GH" release upload "$TAG" "$TGZ" --repo "$REPO" --clobber
  else
    "$GH" release create "$TAG" "$TGZ" \
      --repo "$REPO" \
      --title "v0.1.0" \
      --notes-file "$NOTES" \
      --latest
  fi
else
  echo "==> 没有 gh，改用 curl + GITHUB_TOKEN"
  : "${GITHUB_TOKEN:?需要 GITHUB_TOKEN 环境变量（repo 权限）}"
  API="https://api.github.com/repos/$REPO"
  SHA=$(git rev-parse HEAD)

  # 建 tag（已存在会 422，忽略）
  curl -sf -X POST "$API/git/refs" \
    -H "Authorization: Bearer $GITHUB_TOKEN" \
    -H "Accept: application/vnd.github+json" \
    -d "{\"ref\":\"refs/tags/$TAG\",\"sha\":\"$SHA\"}" >/dev/null 2>&1 || echo "    tag 已存在，继续"

  # 建 release（已存在则取回来）
  REL=$(curl -sf -X POST "$API/releases" \
    -H "Authorization: Bearer $GITHUB_TOKEN" \
    -H "Accept: application/vnd.github+json" \
    -d "$(node -e '
      const fs=require("fs");
      console.log(JSON.stringify({
        tag_name: process.argv[1],
        name: "v0.1.0",
        body: fs.readFileSync(process.argv[2],"utf8"),
        draft: false, prerelease: false,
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

echo
echo "==> 校验（必须 200 且字节与本地一致）"
# 发布瞬间 CDN 还没传播完，网页下载地址会返回 404 而 API 里资产已是 uploaded。
# 实测约 1 分钟后转 200，所以这里重试，不要一看到 404 就判失败。
URL="https://github.com/$REPO/releases/download/$TAG/$TGZ"
EXPECT_SIZE=$(wc -c < "$TGZ" | tr -d ' ')
CODE=000
for i in $(seq 1 12); do
  CODE=$(curl -sL -o /dev/null -w "%{http_code}" "$URL")
  if [ "$CODE" = "200" ]; then break; fi
  echo "    HTTP $CODE —— CDN 还没传播完，10 秒后重试（$i/12）"
  sleep 10
done
curl -sL -o "$TGZ.download" "$URL"
DL_SHA=$(sha256sum "$TGZ.download" | cut -d' ' -f1)
DL_SIZE=$(wc -c < "$TGZ.download" | tr -d ' ')
echo "    HTTP $CODE   下载大小 $DL_SIZE 字节"
rm -f "$TGZ.download"
test "$CODE" = "200" || { echo "!! 资产下载不到（已重试 12 次），别当发布成功"; exit 1; }
test "$DL_SIZE" = "$EXPECT_SIZE" || { echo "!! 大小不一致：期望 $EXPECT_SIZE，实际 $DL_SIZE"; exit 1; }
test "$DL_SHA" = "$EXPECT"      || { echo "!! 内容 sha256 不一致，下载到的不是我们测过的包"; exit 1; }
echo "    内容校验 OK（与本地逐字节一致）"
echo "    $URL"
