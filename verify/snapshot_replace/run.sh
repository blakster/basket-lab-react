#!/usr/bin/env bash
set -euo pipefail
dir="$(cd "$(dirname "$0")" && pwd)"
jar="$dir/.tools/tla2tools.jar"
url="https://github.com/tlaplus/tlaplus/releases/download/v1.8.0/tla2tools.jar"
mode="${1:-ok}"
if [ "$mode" = "bug" ]; then
  spec="SnapshotReplaceBug"
elif [ "$mode" = "ok" ]; then
  spec="SnapshotReplace"
else
  echo "usage: $0 [ok|bug]" >&2
  exit 2
fi
mkdir -p "$dir/.tools"
if [ ! -f "$jar" ]; then
  partial="$(mktemp "$dir/.tools/tla.XXXXXX")"
  trap 'rm -f "$partial"' EXIT
  curl -fsSL --retry 5 --retry-all-errors --retry-delay 2 -o "$partial" "$url"
  mv "$partial" "$jar"
  trap - EXIT
fi
exec java -XX:+UseParallelGC -jar "$jar" -config "$dir/${spec}.cfg" "$dir/${spec}.tla"
