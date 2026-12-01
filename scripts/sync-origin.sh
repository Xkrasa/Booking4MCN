#!/usr/bin/env bash
# 把当前工作区同步到 origin/<branch> 的最新提交（沙盒保持最新用）。
#
# 策略：fetch 后 rebase 到远端；冲突一律取远端版本（-X ours 在 rebase 中的含义是"以上游为准"）。
# 这样既能拿到远端最新代码，又能保住本地平台自动生成的提交（auto-upgrade 之类，不必推回远端）。
#
# 用法：
#   bash scripts/sync-origin.sh
# 可选环境变量：
#   SYNC_BRANCH  默认 sprint/default
#   SYNC_REMOTE  默认 origin
#
# 退出码：0 已最新或同步成功；2 工作区有未提交改动；3 fetch 失败；4 冲突无法自动处理（已回退）；5 异常
set -uo pipefail

BRANCH="${SYNC_BRANCH:-sprint/default}"
REMOTE="${SYNC_REMOTE:-origin}"

cd "$(git rev-parse --show-toplevel 2>/dev/null)" || { echo "[sync] 不在 git 仓库内"; exit 1; }
echo "[sync] 工作区: $(pwd)"

if ! git diff --quiet || ! git diff --cached --quiet; then
  echo "[sync] 检测到未提交的已跟踪文件改动，已中止。请先 commit 或 stash，再运行本脚本。"
  exit 2
fi

echo "[sync] fetch $REMOTE ..."
if ! git fetch "$REMOTE" --prune; then
  echo "[sync] fetch 失败（网络或权限问题）"
  exit 3
fi

TARGET="$REMOTE/$BRANCH"
BEHIND=$(git rev-list --count "HEAD..$TARGET")
AHEAD=$(git rev-list --count "$TARGET..HEAD")

if [ "$BEHIND" -eq 0 ]; then
  echo "[sync] 已是最新：$TARGET 的提交已全部包含。本地额外提交 $AHEAD 个（平台产物，正常，无需推送）。"
  exit 0
fi

echo "[sync] 落后 $BEHIND 个提交、本地领先 $AHEAD 个，开始 rebase（冲突取远端版本）..."
if git rebase -X ours "$TARGET"; then
  echo "[sync] rebase 完成。"
else
  echo "[sync] rebase 无法自动完成，已回退到同步前状态，请人工处理："
  git rebase --abort >/dev/null 2>&1
  git status -sb
  exit 4
fi

LEFT=$(git rev-list --count "HEAD..$TARGET")
if [ "$LEFT" -ne 0 ]; then
  echo "[sync] 异常：rebase 后仍落后 $LEFT 个提交，请人工检查。"
  exit 5
fi

echo "[sync] 同步完成：本地已含 $TARGET 全部提交；本地额外提交 $AHEAD 个（平台产物）。"
git --no-pager log --oneline -3
