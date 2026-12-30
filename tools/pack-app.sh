#!/bin/bash
# Makes dist/Murcott.app: for this Mac, signed for this Mac only (no certificate, no notarization).
#
# Usage: tools/pack-app.sh
#   MURCOTT_CORE, MURCOTT_TERM   the two programs it carries (default: as shell/window/install-core.sh)
#   MURCOTT_PACK_ANYWAY=1        pack a page that is not from this commit, or was built with changes
#   MURCOTT_PACK_TRIAL=1         separate app id and default data directory (Murcott Trial)
#
# It takes tools/one-heavy-job.sh by itself; do not put it inside another. The page is taken as it is in
# desktop/out/window, and built only when there is none. One that is not from this commit is refused.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
source shell/window/env.sh
source shell/window/programs.sh
dist="$repo/dist" work="$repo/dist/work" app="$repo/dist/Murcott.app"
[ -f desktop/out/window/local-index.html ] || tools/one-heavy-job.sh shell/window/build.sh
shell/window/built-from.sh check
# What About and desk.log say it was made from: this commit, `+` when files beside it are not committed.
read -r commit state <<< "$(shell/window/built-from.sh now)"
[ "$state" = clean ] || commit="$commit+"

rm -rf "${work:?}"
mkdir -p "$work"
cp desktop/resources/build/icon.icns "$work/Murcott.icns"

export MURCOTT_CORE="$core" MURCOTT_TERM="$term" MURCOTT_PACK_OUT="$work" MURCOTT_PACK_ICON="$work/Murcott.icns" MURCOTT_PACK_COMMIT="$commit"
tools/one-heavy-job.sh "$bin/electron-builder" --projectDir shell/window/app --config electron-builder.config.cjs --mac dir --arm64
made="$work/mac-arm64/Murcott.app"
# Electron brings these along. Nothing in Murcott uses them; main.mjs refuses the page the microphone and camera.
for key in Microphone Camera AudioCapture BluetoothAlways BluetoothPeripheral; do plutil -remove "NS${key}UsageDescription" "$made/Contents/Info.plist"; done
# Not the programs in Resources/bin: they stay as they came, and the installed ones are compared by their hashes.
codesign --force --deep --sign - "$made"
codesign --verify --deep --strict "$made"
for name in herdr-core:"$core" murcott-term:"$term"; do cmp "$made/Contents/Resources/bin/${name%%:*}" "${name#*:}"; done

rm -rf "${app:?}"
mv "$made" "$app"
rm -rf "${work:?}"
echo "$app"
du -sh "$app" | cut -f1
