#!/usr/bin/env bash
# 发布到公共 npm registry（registry.npmjs.org）。
#
# 用法：
#   npm login --registry https://registry.npmjs.org     # 首次，需要你自己跑
#   ./scripts/publish-npm.sh                            # 正式发布
#   ./scripts/publish-npm.sh --dry-run                  # 只演练，不真发
#
# 前提：main 已推到 origin，且 GitHub Release 已发（npm 与 Release 应当是同一个包）。

set -euo pipefail

REGISTRY="https://registry.npmjs.org"
REPO="unknown3310v0/dsh-share-html"

# 这台机器的 ~/.npmrc 指向公司内网 registry，且 npm 缓存目录在沙箱外只读，
# 所以显式指定 registry，并把 cache 落到工作区里。
export npm_config_cache="$PWD/.npm-cache"
export npm_config_logs_dir="$PWD/.npm-cache/_logs"
mkdir -p "$npm_config_cache"

DRY=0
[ "${1:-}" = "--dry-run" ] && DRY=1

cd "$(dirname "$0")/.."

VERSION=$(node -p "require('./package.json').version")
NAME=$(node -p "require('./package.json').name")
# tarball 名从 package.json 推导，别在这里再存一份版本号（升版本时一定会忘）。
TGZ="$NAME-$VERSION.tgz"
echo "==> $NAME@$VERSION -> $REGISTRY"

if [ "$DRY" -eq 0 ]; then
  echo "==> 登录检查"
  if ! npm whoami --registry "$REGISTRY" >/dev/null 2>&1; then
    echo "!! 没登录公共 registry。先跑："
    echo "     npm login --registry $REGISTRY"
    exit 1
  fi
  echo "    已登录：$(npm whoami --registry "$REGISTRY")"
fi

echo "==> 构建 + 测试（prepublishOnly 也会跑，这里先跑一遍好定位问题）"
npm run build && npm test

echo "==> 打 tarball"
rm -f "$TGZ"
npm pack --registry "$REGISTRY" >/dev/null
echo "    $(ls -la "$TGZ" | awk '{print $5}') 字节"

echo "==> 确认远端一致"
git fetch origin --quiet
LOCAL=$(git rev-parse HEAD)
REMOTE=$(git rev-parse origin/main)
test "$LOCAL" = "$REMOTE" || { echo "!! 本地 HEAD 与 origin/main 不一致，先 push"; exit 1; }
echo "    $LOCAL"

if [ "$DRY" -eq 1 ]; then
  echo "==> 演练：npm publish --dry-run"
  npm publish "./$TGZ" --registry "$REGISTRY" --dry-run --access public
  echo
  echo "演练完成，没有真正发布。去掉 --dry-run 即可正式发布。"
  exit 0
fi

echo "==> 正式发布"
if npm view "$NAME@$VERSION" version --registry "$REGISTRY" >/dev/null 2>&1; then
  echo "!! $NAME@$VERSION 已经存在于 npm，不能重复发布。改 version 后再来。"
  echo "   注意：被 staged publishing 收进暂存队列的版本也算「已存在」，"
  echo "   此时需要去批准或拒绝它，而不是重新发：npx npm@latest stage list $NAME"
  exit 1
fi
# npm 新版的 staged publishing 会把版本先收进暂存队列（返回 409 之前也属正常流程），
# 这里不把 409 当致命错误：后续按版本号轮询 registry，批准后自然通过。
npm publish "./$TGZ" --registry "$REGISTRY" --access public || {
  RC=$?
  echo "!! npm publish 返回非零（$RC）"
  echo "   如果是 409「Cannot publish over previously staged version」，说明该版本已进暂存队列，"
  echo "   去 npmjs.com 的 Staged Packages 页或用 npx npm@latest stage list $NAME 批准（需 2FA）。"
  echo "   批准后 registry 才会出现该版本；本脚本接下来的轮询会等它。"
}

# 新手包有静默延迟：publish 成功不代表 registry 立刻可见，看 registry 而不是看命令输出。
#
# 关键：**必须按版本号验证，不能按 dist-tags.latest 验证**。
# 新版本生效前 latest 仍指向旧版，按 latest 去下载再比对，必然拿错包而误报失败。
echo "==> 校验 $NAME@$VERSION（等 registry 索引到该版本，最多 3 分钟）"
HAS_VERSION=0
for i in $(seq 1 36); do
  HAS_VERSION=$(curl -sf "https://registry.npmjs.org/$NAME" | node -e '
    let s=""; process.stdin.on("data", d=>s+=d).on("end", () => {
      try { const j = JSON.parse(s); process.stdout.write(j.versions[process.argv[1]] ? "1" : "0") }
      catch { process.stdout.write("0") }
    })' "$VERSION" 2>/dev/null || echo 0)
  [ "$HAS_VERSION" = "1" ] && break
  echo "    版本 $VERSION 还没出现在 registry，5 秒后重试（$i/36）"
  sleep 5
done
if [ "$HAS_VERSION" != "1" ]; then
  echo "!! registry 上查不到 $VERSION，别当发布成功"
  echo "   若 npm 提示「Cannot publish over previously staged version」，说明该版本被"
  echo "   staged publishing 收进了暂存队列：到 npmjs.com 的 Staged Packages 页"
  echo "   或 `npx npm@latest stage list $NAME` 里批准（Approval 需要 2FA）后才会生效。"
  exit 1
fi

curl -s "https://registry.npmjs.org/$NAME" | node -e '
let s=""; process.stdin.on("data", d=>s+=d).on("end", () => {
  const j = JSON.parse(s)
  console.log("    dist-tags.latest =", j["dist-tags"].latest)
  console.log("    tarball          =", j.versions[process.argv[1]].dist.tarball)
})' "$VERSION"

echo "==> 下载这一版的 tarball 核对 sha256（与本地 pack 的逐字节比对）"
LOCAL_SHA=$(sha256sum "$TGZ" | cut -d' ' -f1)
TB=$(curl -s "https://registry.npmjs.org/$NAME" | node -e '
  let s=""; process.stdin.on("data", d=>s+=d).on("end", () => {
    const j = JSON.parse(s); process.stdout.write(j.versions[process.argv[1]].dist.tarball)
  })' "$VERSION")
curl -sL -o "$TGZ.fromregistry" "$TB"
REG_SHA=$(sha256sum "$TGZ.fromregistry" | cut -d' ' -f1)
rm -f "$TGZ.fromregistry"
echo "    本地      $LOCAL_SHA"
echo "    registry  $REG_SHA"
test "$LOCAL_SHA" = "$REG_SHA" || { echo "!! registry 上的包与本地不同"; exit 1; }
echo "    一致 OK"
echo
echo "已发布：https://www.npmjs.com/package/$NAME/v/$VERSION"
