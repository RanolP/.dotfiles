#!/usr/bin/env bash
# Sets up a run directory: the recorder at its root, the page to publish in replay/.
# Usage: prepare.sh <run-dir>
set -euo pipefail
skill=$(cd "$(dirname "$0")/.." && pwd)
run=${1:?usage: prepare.sh <run-dir>}
mkdir -p "$run/replay"
install -m 644 "$skill/scripts/recorder.mjs" "$skill/scripts/view.mjs" "$skill/scripts/example.mjs" "$run/"
install -m 644 "$skill/assets/index.html" "$run/replay/index.html"

fetch() { # <npm path> <sha256> <destination>
  curl -fsSL "https://cdn.jsdelivr.net/npm/$1" -o "$3.part"
  echo "$2  $3.part" | shasum -a 256 -c - >/dev/null
  mv "$3.part" "$3"
}
fetch @rrweb/record@2.4.0/umd/record.min.js d82a39c5dbf52ae9467c5251157994167d1dd204250d3ff62b36c937abe5c92a "$run/rrweb-record.js"
fetch @rrweb/replay@2.4.0/umd/replay.min.js a00646547cfc8bc7d1c45b274532921587c6938b27471583c79055adb466788f "$run/replay/rrweb-replay.js"
fetch @rrweb/replay@2.4.0/dist/style.min.css 334d222824ebab92111f7db3231829847443a86ae26326cf4f68d5c5fdee40f9 "$run/replay/rrweb-replay.css"
echo "ready: $run"
