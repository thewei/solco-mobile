# modules/solco-pinned-transport/
> L2 | Parent: ../../CLAUDE.md

Local Expo Module (Android on OkHttp, iOS on URLSession; the same JS seam). It exists because the Go Host's certificate is self-signed and is trusted only by the fingerprint carried in the pairing link, which React Native's `fetch`/`WebSocket` cannot express.

Members:
- `expo-module.config.json` — autolinking entry (`platforms: ["android", "apple"]`).
- `android/build.gradle` — library plugin + OkHttp (same 4.9.2 line React Native resolves) and JVM test deps.
- `android/src/main/java/com/whstudio/solco/pinnedtransport/PinnedClient.kt` — pure Kotlin: `PinnedTrustManager` (leaf DER SHA-256 must equal the pin; no roots, no chain, no hostname check), cached `OkHttpClient` per `(fingerprint, directNoProxy)` with singleton `HostnameVerifier` so HTTP/2 & TLS sockets pool across requests, `isDirectBypassHost` forcing `Proxy.NO_PROXY` for private LAN/USB/Tailscale (`100.64.0.0/10`, `fd7a:115c:a1e0::/48`) hosts so phone VPN HTTP proxies cannot hijack direct sockets, `resetConnections()` (`connectionPool.evictAll()`), `PinnedClient.request` (https only, no redirects, 4 MiB body cap, method allow-list, the caller's timeout up to 170 s applied to connect/call/read) and `openSocket` (wss only, subprotocol header, 20 s ping).
- `android/src/main/java/com/whstudio/solco/pinnedtransport/SolcoPinnedTransportModule.kt` — thin Expo glue: `request`, `openSocket/sendText/sendBinary/closeSocket/resetConnections`, one `onSocketEvent` stream, coded errors (`ERR_PIN_MISMATCH`, `ERR_INVALID_ARGUMENT`, `ERR_TRANSPORT`).
- `android/src/test/.../PinnedClientTest.kt` — JVM tests against a TLS MockWebServer (right pin, wrong pin sends no bytes, IP-addressed host, redirects, body cap, WebSocket subprotocols).
- `ios/PinnedClient.swift` — Foundation only, the twin of `PinnedClient.kt`: `PinnedTaskDelegate` answers the server-trust challenge per task (iOS 15+ task delegates; leaf DER SHA-256 must equal the pin, nothing else is trusted, other challenges are cancelled), refuses redirects (the 3xx is returned), `PinnedClient.request` (https only, method allow-list, 4 MiB body cap, total timeout up to 170 s via a watchdog because `timeoutInterval` is only an idle timeout, one cached ephemeral `URLSession` per `(pin, directNoProxy)`; `connectionProxyDictionary = [:]` for LAN/loopback/Tailscale hosts) and `openSocket` (wss only, subprotocols, 20 s ping, 8 MiB messages, exactly one terminal `closed`/`failed` event, `didCompleteWithError` as the signal a refused handshake produces), `resetConnections()` (drop the cached sessions, in-flight calls finish).
- `ios/SolcoPinnedTransportModule.swift` + `ios/SolcoPinnedTransport.podspec` — the Expo glue (same functions, one `onSocketEvent` stream, coded errors `ERR_PIN_MISMATCH` / `ERR_INVALID_ARGUMENT` / `ERR_TRANSPORT` / `ERR_SOCKET_CLOSED`); the module's socket table keeps a socket alive until its terminal event.
- `ios/Tests/` — `run.sh` compiles `PinnedClient.swift` with `main.swift` and runs it against `server.mjs` (self-signed TLS + `ws`): right/wrong pin (a wrong pin sends no request), redirects, body cap, total timeout, cleartext refused, `resetConnections`, WebSocket subprotocol/text/binary/server close/local close/wrong pin, the proxy-bypass host list.

iOS needs `NSLocalNetworkUsageDescription` (`app.config.ts`): without it the system never asks and a LAN host is unreachable.

JS side: `src/lib/pinned-transport.ts` (typed seam, tested with a fake) and `src/lib/pinned-transport-native.ts` (the only binding).

Verify iOS: `bash modules/solco-pinned-transport/ios/Tests/run.sh` (needs node, openssl, swiftc; prints `ALL PASSED`); the device path needs a real Host on the same Wi-Fi.

Verify Android: `npx expo prebuild -p android --no-install`, then `cd android && ./gradlew :solco-pinned-transport:testDebugUnitTest` (add `-PndkVersion=<installed NDK>` when the pinned NDK is not installed locally; the module itself needs no NDK).

Rule: the pin is the only trust root; never add a system-trust or cleartext fallback here.

[PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
