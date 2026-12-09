# AGENTS.md

## Private assets (private Hub)

`docs/` and `.agents/` are ignored symlinks to the private Hub. Never `git add -A`, never stage linked contents, and never leak private decisions, device/network details, machine names, home paths, or secrets into public files, CI, or commits. Standalone CI must pass without the private Hub.

## Product boundary

- Mobile Workspace/Project/Tab/Pane selection is client-local. It must not move the Mac user's navigation unless an explicit `Show on Mac` action is invoked.
- Agent semantic operations are primary. Terminal is an observe/advanced surface, not the default mobile interaction model.
- Business API contracts are independent of LAN, Tailscale, Relay, or SSH transport.

## Technology ownership

- Prefer Expo Router, Tamagui 2, and Gorhom Bottom Sheet 5 over custom navigation, gesture, or modal primitives (`@expo/ui` stays deferred). Do not add direct `@react-navigation/*` imports while Expo Router owns the stack.
- TanStack Query for Host/server state, Zustand only for small client-local state, Zod at external data boundaries, SecureStore for device credentials.
- `react-native-webrtc` (libwebrtc M155) carries no H.265 codec (only H.264, VP8, VP9); Remote Desktop must not assume phone-side HEVC decode.

## Credentials & transport

- Tokens never enter Zustand or logs; device credentials live only in SecureStore through `src/lib/host-connection-v3.ts`. LAN/Tailscale direct connections never fall back to an unpinned fetch.

## Checks

Before calling a slice complete, run:
```sh
pnpm typecheck && pnpm lint && pnpm test
```
Android is the primary validation platform; iOS remains a supported secondary target on Xcode 16.1.
