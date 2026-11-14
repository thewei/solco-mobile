#!/usr/bin/env bash
# Compile PinnedClient.swift with a command-line harness on the Mac and run it against a throwaway
# self-signed HTTPS/WebSocket server (server.mjs). Needs node, openssl and swiftc; touches nothing outside a temp dir.
#   bash modules/solco-pinned-transport/ios/Tests/run.sh
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../../.." && pwd)"
work="$(mktemp -d)"
trap 'kill "${server_pid:-}" 2>/dev/null || true; rm -rf "$work"' EXIT

ws_path="$(ls -d "$root"/node_modules/.pnpm/ws@8*/node_modules/ws | head -1)"
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 1 \
  -subj "/CN=solco-test" -addext "subjectAltName=IP:127.0.0.1" \
  -keyout "$work/key.pem" -out "$work/cert.pem" 2>/dev/null

swiftc -O -o "$work/check" "$here/../PinnedClient.swift" "$here/main.swift"

WS_PATH="$ws_path" node "$here/server.mjs" "$work/key.pem" "$work/cert.pem" >"$work/server.out" &
server_pid=$!
for _ in $(seq 1 50); do [ -s "$work/server.out" ] && break; sleep 0.1; done
port="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).port)' "$work/server.out")"
fingerprint="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).fingerprint)' "$work/server.out")"
"$work/check" "$port" "$fingerprint"
