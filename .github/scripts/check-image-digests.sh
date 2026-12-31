#!/bin/bash
# docker-compose.yml で digest 固定したイメージが、公式の最新より古くないかを調べる。
# Usage: check-image-digests.sh [compose ファイル]
# 古いイメージの一覧を Markdown の表で標準出力に出す（全て最新なら何も出さない）。
# 取得や解析に失敗したら 0 以外で終わる（「最新」と誤認しないため）。
set -euo pipefail

COMPOSE_FILE="${1:-nakama/docker-compose.yml}"
# 追いかけるタグ。PostgreSQL のメジャー更新はデータ移行が必要なので 16 系に限る。
TRACKED_TAGS=("postgres:16-alpine" "nginx:alpine")

rows=""
for tag in "${TRACKED_TAGS[@]}"; do
    pinned=$(grep -oE "image: *${tag%%:*}:[^ ]+@sha256:[0-9a-f]{64}" "$COMPOSE_FILE" | sed -E 's/image: *//') || {
        echo "${tag%%:*} の digest 固定が ${COMPOSE_FILE} に見つかりません" >&2
        exit 1
    }
    latest=$(docker buildx imagetools inspect "$tag" --format '{{.Manifest.Digest}}')
    if ! [[ "$latest" =~ ^sha256:[0-9a-f]{64}$ ]]; then
        echo "${tag} の digest を取得できません: ${latest}" >&2
        exit 1
    fi
    if [ "${pinned#*@}" = "$latest" ]; then
        echo "最新: ${pinned}" >&2
    else
        echo "古い: ${pinned} (最新 ${latest})" >&2
        rows+="| \`${tag}\` | \`${pinned}\` | \`${latest}\` |"$'\n'
    fi
done

if [ -n "$rows" ]; then
    printf '| 追跡タグ | 現在の固定 | 最新の digest |\n| --- | --- | --- |\n%s' "$rows"
fi
