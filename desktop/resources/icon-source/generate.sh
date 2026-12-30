#!/bin/bash
# web/icon.svg is the master of the app icon. Beside this script: icon-small.svg (the same cat redrawn for
# 16 and 32 px), mark.svg (one colour, in the pages) and menu-bar.svg. Requires librsvg, cwebp, iconutil and desktop dependencies.
set -euo pipefail
cd "$(dirname "$0")/../../.."
for tool in rsvg-convert cwebp iconutil node; do command -v "$tool" >/dev/null || {
  echo "Install $tool before regenerating the app icons." >&2
  exit 1
}; done
work=$(mktemp -d "${DEV_BUILD_TMP:-${TMPDIR:-/tmp}}/murcott-icons.XXXXXX")
trap 'rm -rf "$work"' EXIT
resources=desktop/resources
previews=desktop/src/renderer/src/assets/app-icons
iconset="$work/Murcott.iconset"
mkdir -p "$iconset" "$resources/icon-source/icon.icon/Assets"
node "$resources/icon-source/variants.mjs" "$work"
render() {
  rsvg-convert -w "$2" -h "$2" "$1" -o "$3"
}
icon() {
  case "$1" in 16 | 32) render "$work/icon-$1.svg" "$1" "$2" ;; *) render web/icon.svg "$1" "$2" ;; esac
}
for size in 16 32 128 256 512; do
  icon "$size" "$iconset/icon_${size}x${size}.png"
  icon "$((2 * size))" "$iconset/icon_${size}x${size}@2x.png"
done
iconutil -c icns "$iconset" -o "$resources/build/icon.icns"
cp "$iconset/icon_512x512@2x.png" "$resources/build/icon.png"
cp "$iconset/icon_512x512.png" web/icon-512.png
render web/icon.svg 192 web/icon-192.png
for name in icon icon-dev icon-dev-mac; do cp "$iconset/icon_256x256.png" "$resources/$name.png"; done
for name in blue watercolor; do
  render "$work/$name.svg" 1024 "$resources/app-icons/murcott-$name.png"
  render "$work/$name.svg" 192 "$work/$name.png"
  cwebp -quiet -lossless "$work/$name.png" -o "$previews/murcott-$name-preview.webp"
done
cp "$resources/app-icons/murcott-watercolor.png" "$resources/app-icons/murcott-watercolor-mac.png"
render "$work/picture.svg" 1024 "$resources/icon-source/icon.icon/Assets/picture.png"
render "$resources/icon-source/menu-bar.svg" 16 "$resources/tray/murcott-menu-barTemplate.png"
render "$resources/icon-source/menu-bar.svg" 32 "$resources/tray/murcott-menu-barTemplate@2x.png"
node desktop/config/scripts/desktop-distribution/windows/trim-windows-icon-source.mjs
