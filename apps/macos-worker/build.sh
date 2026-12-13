#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
out=${1:?Pass an absolute output directory}
identity=${2:--}
[[ "$out" == /* ]] || exit 2
app="$out/OmnyoWorker.app"
if [[ -e "$app" ]]; then echo "Use a fresh output directory" >&2; exit 1; fi
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
plutil -lint Info.plist
cp Info.plist "$app/Contents/"
cp ../desktop/assets/icon.icns "$app/Contents/Resources/"
for arch in arm64 x86_64; do
  xcrun swiftc -O -warnings-as-errors -target "$arch-apple-macosx13.0" Service.swift main.swift -o "$out/worker-$arch"
done
bin="$app/Contents/MacOS/Omnyo"
xcrun lipo -create "$out/worker-arm64" "$out/worker-x86_64" -output "$bin"
slices=$(xcrun lipo -archs "$bin")
case "$slices" in
  "x86_64 arm64"|"arm64 x86_64") echo "Verified $slices" ;;
  *) echo "Unexpected architectures: $slices" >&2; exit 1 ;;
esac
sign=(--force --options runtime --sign "$identity")
if [[ "$identity" != "-" ]]; then sign+=(--timestamp); fi
codesign "${sign[@]}" "$app"
codesign --verify --strict --deep "$app"
"$bin" --version
ditto -c -k --keepParent "$app" "$out/OmnyoWorker.zip"
