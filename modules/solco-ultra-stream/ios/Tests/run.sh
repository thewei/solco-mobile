#!/usr/bin/env bash
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
swiftc -O -framework CoreMedia -framework Foundation "$DIR/../UltraWire.swift" "$DIR/main.swift" -o "$TMP/ultra-wire-test"
"$TMP/ultra-wire-test"
