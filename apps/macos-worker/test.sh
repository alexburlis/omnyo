#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
out=${1:?Pass an absolute output directory}
[[ "$out" == /* ]] || exit 2
mkdir -p "$out"
fixture=$(mktemp -d "$out/profile.XXXXXXXX")
xcrun swiftc -warnings-as-errors Service.swift Tests/main.swift -o "$out/check"
"$out/check" "$fixture" "$(command -v node)"
