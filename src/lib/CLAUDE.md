# lib/
Rules:
- Transport utilities expose typed Host contracts; no direct Herdr socket/CLI/provider-file access is allowed here.
- `src/lib/host-client-v3.ts` is the only caller of `/api/v3`.
- `src/lib/rd-native.ts` and `src/lib/p2p-native.ts` are the only files importing `react-native-webrtc`.
- `src/lib/pinned-transport-native.ts` is the only file binding `solco-pinned-transport`; `src/lib/foreground-service-native.ts` is the only file binding `solco-foreground-service`.
- Hermes has no `Promise.withResolvers` — use `new Promise`.
- WebSocket credentials travel as the subprotocol pair `['solco.bearer', token]`; never reintroduce header-based WS auth.
- Device credentials (token + pinned fingerprint) live only in SecureStore through `src/lib/host-connection-v3.ts`; LAN/Tailscale direct connections never fall back to an unpinned fetch; tokens never enter Zustand or logs.
