# AGENTS.md

## Product & UI judgment calls
- Mobile Workspace/Project/Tab/Pane selection is client-local and never moves Mac focus unless an explicit `Show on Mac` action is invoked; Agent semantic Chat is the primary surface (Terminal is observe/advanced).
- Prefer Expo Router, Tamagui 2, and Gorhom Bottom Sheet 5 over custom gesture/modal primitives (`@expo/ui` stays deferred); `react-native-webrtc` (M155) has no H.265 codec (H.264/VP8/VP9 only).
- Business APIs are transport-independent across LAN, Tailscale, Relay, and SSH; LAN/Tailscale direct connections never fall back to an unpinned fetch.

## Private Hub & checks
- `docs/` and `.agents/` are gitignored symlinks to the private Hub; never `git add -A` or leak private Hub data/secrets into public commits.
- Android is the primary validation target; run `pnpm typecheck && pnpm lint && pnpm test` before finishing a slice.
