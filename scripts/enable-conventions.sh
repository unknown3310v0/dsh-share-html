#!/usr/bin/env bash
# 一次性把本仓库的提交/发版约定接到 git 里，并检查发布前置条件。
#
# 做的事：
#   1. git config commit.template .gitmessage   —— 每次 git commit 都看到中文模板与自查项
#   2. 检查/安装 .git/hooks/commit-msg          —— 标题必须 <type>: <中文>，拒绝英文标题与 release 之外的非法 type
#   3. 检查发布前置：.tools/gh 可用、项目内 .npmrc 有 token、registry 上的 latest
#
# 为什么需要 hook：约定写在 CONVENTIONS.md 里只有「读到的人才遵守」。
# 常驻会话会换上下文、定时任务根本没有上下文，唯一稳定生效的是 git 自己的检查。
#
# 用法：./scripts/enable-conventions.sh            # 安装并体检
#       ./scripts/enable-conventions.sh --check    # 只体检，不改配置

set -euo pipefail

cd "$(dirname "$0")/.."
CHECK_ONLY=0
[ "${1:-}" = "--check" ] && CHECK_ONLY=1

if [ "$CHECK_ONLY" -eq 0 ]; then
  echo "==> git commit.template -> .gitmessage"
  git config commit.template .gitmessage
fi
echo "    commit.template = $(git config --get commit.template || echo '(未设置)')"

# ---------- commit-msg hook ----------
HOOK=".git/hooks/commit-msg"
if [ "$CHECK_ONLY" -eq 0 ]; then
  cat > "$HOOK" <<'HOOK_BODY'
#!/usr/bin/env bash
# 由 scripts/enable-conventions.sh 生成。规则见 CONVENTIONS.md §1。
# 允许绕过：git commit --no-verify（但请在提交说明里写清原因）。
msg_file="$1"
subject=$(head -1 "$msg_file" | sed -e 's/[[:space:]]*$//')

# 合并提交、revert 自动生成的提交不检查标题
case "$subject" in
  Merge*|"Revert \""*) exit 0 ;;
esac

if ! printf '%s' "$subject" | grep -Eq '^(feat|fix|docs|chore|test|refactor|perf|revert|release): .+'; then
  echo "✗ 提交标题不合约定：$subject" >&2
  echo "  应为 '<type>: <说明>'，type ∈ feat fix docs chore test refactor perf revert release" >&2
  echo "  约定见 CONVENTIONS.md §1，模板见 .gitmessage" >&2
  exit 1
fi

# 标题（去掉 type 前缀后）必须含中文——这正是历史上英中混杂的根因，在这里堵住。
# 不用 grep '[一-鿿]'：UTF-8 locale 下会报「不适用的对照字符」并恒不匹配。改成 perl 按码位判断，与 locale 无关。
body=${subject#*: }
if ! printf '%s' "$body" | perl -CS -ne 'exit(/\p{Han}/ ? 0 : 1)'; then
  case "$body" in
    v[0-9]*) : ;;   # release: v0.7.0 这类只有版本号的标题，正文会说明发了什么
    *)
      echo "✗ 提交标题要用中文：$subject" >&2
      echo "  历史上 33 条 commit 里 26 条英文、7 条中文，就是因为没人在最早的时候定下来。" >&2
      echo "  改写示例：'fix: turn header no longer swallows the body' -> 'fix: 折叠头不再吞掉正文'" >&2
      echo "  约定见 CONVENTIONS.md §0.1；确需英文时用 --no-verify 并在正文说明。" >&2
      exit 1
      ;;
  esac
fi

len=$(printf '%s' "$subject" | perl -CS -ne 'chomp; print length')
if [ "${len:-0}" -gt 60 ]; then
  echo "⚠ 标题 ${len} 个字，建议压到 50 字以内：$subject" >&2
fi
HOOK_BODY
  chmod +x "$HOOK"
fi
if [ -x "$HOOK" ]; then
  echo "    commit-msg hook: 已安装"
else
  echo "    commit-msg hook: 未安装（运行本脚本不带 --check）"
fi

echo
echo "==> 发布前置检查"

if [ -x ./.tools/gh ]; then
  echo "    gh: $(
    ./.tools/gh auth status >/dev/null 2>&1 && echo '已登录' || echo '未登录（./.tools/gh auth login）'
  )"
else
  echo "    gh: 未找到 ./.tools/gh（release.sh 需要它）"
fi

NPMRC_TOKEN=""
if [ -f .npmrc ]; then
  NPMRC_TOKEN=$(grep -oE '_authToken=[^[:space:]]+' .npmrc | head -1 | cut -d= -f2 || true)
fi
if [ -n "$NPMRC_TOKEN" ]; then
  echo "    npm token: ${NPMRC_TOKEN:0:8}…（项目内 .npmrc，已 gitignore）"
  if [ -n "$(git ls-files --error-unmatch .npmrc 2>/dev/null || true)" ]; then
    echo "    !! .npmrc 已被 git 跟踪，立刻执行：git rm --cached .npmrc && 轮换 token"
    exit 1
  fi
else
  echo "    npm token: 未在项目内 .npmrc 找到"
fi

echo -n "    registry latest: "
npm_config_cache="$PWD/.npm-cache" timeout 60 npm view dsh-share-html version --registry https://registry.npmjs.org 2>/dev/null || echo "(查询失败)"
echo -n "    package.json   : "
node -p "require('./package.json').version"

echo
echo "完成。发版顺序见 CONVENTIONS.md §2.2，发版后自查见 §5。"
