#!/bin/sh
set -eu

src="${1:?Usage: scripts/sync.sh <path to the Pogon app repo>}"
here="$(cd "$(dirname "$0")/.." && pwd)"
paths="apps/runner packages/protocol packages/config apps/web/public/install.sh"
skip='^packages/protocol/src/(affiliate|billing|visitor)(\.test)?\.ts$'

git -C "$here" ls-files $paths | while read -r file; do
  if [ ! -e "$src/$file" ] || printf '%s\n' "$file" | grep -Eq "$skip"; then
    rm "$here/$file"
  fi
done

git -C "$src" ls-files $paths | grep -Ev "$skip" | while read -r file; do
  mkdir -p "$here/$(dirname "$file")"
  cp "$src/$file" "$here/$file"
done

node "$here/scripts/trim-protocol.ts"
