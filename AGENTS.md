# AGENTS.md

## Start here

Before developing Solco Mobile, read:

1. `CLAUDE.md` — repository ownership and dependency rules.
2. `docs/mobile-product-architecture.md` — canonical mobile architecture and Host boundary.
3. `docs/mobile-ui-ux.md` — Agent-first phone interaction contract and Moshi-derived reference principles.
4. `docs/implementation-roadmap.md` — implementation order and acceptance gates.
5. `docs/web-pwa-architecture.md` + `docs/web-pwa-local-domain.md` — Web/PWA track: architecture and the local-domain runbook (prox / serve-web / same-origin API bridge).
6. `docs/android-development-prep.md` — Android track: toolchain state, dev-build loop, and the A04 native VT decision path.

## Private assets (private Hub)

The development record and Agent skills are private Hub-managed assets, linked into this public checkout through ignored paths (`docs/`, `.agents/`, and where present `designs/` and development-only scripts). Design originals are managed by a separate private design repository; keys are managed by bwbridge. The manifest and owner rules are in the local ../solco/.agents/skills/solco-private-assets/SKILL.md.

- **Read / repair.** `bash ../solco/.agents/skills/solco-private-assets/scripts/link-assets.sh --check` verifies links and ownership; `bash ../solco/.agents/skills/solco-private-assets/scripts/link-assets.sh` repairs missing/legacy links. If the private Hub is unavailable, stop; never create substitute files in this public repository.
- **Write / commit.** Edit through the linked path. Public code and its rules are committed with the scoped `solco-commit` helper; private development records with the scoped `solco-private-assets` commit helper in the Hub; design originals only in the private design repository. Never `git add -A` or stage linked contents into public Git.
- **Credentials.** Signing keys and keystores belong in bwbridge/nodewarden. Until vault readback is verified, preserve the legacy private backup; no value or base64 enters a public repo, log or commit.
- **No leak.** Public files, CI and commits cannot include private decisions, evidence, personal device/network details, machine names, home paths, account data or secret values. The standalone CI must work without the private Hub.
- **Publish.** Push only on explicit request, after hygiene/author checks. No force-push; keep every private repository private.

## Product boundary

- Mobile Workspace/Project/Tab/Pane selection is client-local. It must not move the Mac user's navigation unless a future explicit `Show on Mac` action is invoked.
- Agent semantic operations are primary. Terminal is an advanced surface, not the default mobile interaction model.
- Business API contracts are independent of LAN, Tailscale, Relay, or SSH transport.

## Technology ownership

Baseline:

- Expo SDK 54 / React Native 0.81 / React 19.1, selected because it is the newest stable Expo line that officially supports the local Xcode 16.1 toolchain.
- Expo Development Build as the native development baseline; Expo Go is only a convenience smoke surface when a feature happens to fit it.
- Expo Router for navigation; do not add direct React Navigation application imports while Expo Router owns the stack.
- Tamagui 2 for cross-platform design-system components.
- Gorhom Bottom Sheet 5 for Workspace/Project jump sheets and other modal sheet flows; SDK 54 `@expo/ui` stays deferred because its SwiftUI/Compose surface is still beta/alpha.
- TanStack Query for Host/server state, Zustand only for small client-local state, Zod at external data boundaries, SecureStore for device credentials.

`react-native-webrtc` is built on libwebrtc M155 and **carries no H.265 codec** (the upstream H.265 request is closed `wontfix`; verified 2026-12-01). Video codec choices must therefore not assume "the phone can decode HEVC": Remote Desktop cannot move to HEVC by changing only the Mac-side encoder — the phone side has to gain a decoder first. Inside WebRTC the usable video codecs are H.264, VP8 and VP9.

## Web / PWA local integration

Before touching `scripts/serve-web.mjs`, `.prox.yaml`, the Host wire fixtures or WebSocket credentials, read `scripts/CLAUDE.md`, `src/contracts/CLAUDE.md` and `src/lib/CLAUDE.md` (the rules were moved there word for word); the runbook is `docs/web-pwa-local-domain.md`. Never reintroduce header-based WS auth, never edit fixtures by hand.

- Tokens never enter Zustand or logs; the device credential (token + pinned fingerprint) lives only in SecureStore through `src/lib/host-connection-v3.ts`. LAN/Tailscale direct connections never fall back to an unpinned fetch.

## Checks

Before calling a slice complete, run the checks that are possible in the current environment:

```sh
pnpm typecheck
pnpm lint
pnpm test
pnpm doctor
pnpm export:web
```

Android is the first implementation/validation platform. For Android-facing slices, verify a local Development Build or Gradle debug assembly whenever the Android SDK/JDK toolchain is available. iOS remains a supported secondary target on Xcode 16.1 and requires its own Development Build gate before iOS-specific work is called complete.

## Git safety

Do not stage, commit, push, reset, restore, or rewrite user Git state unless explicitly requested.

[PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
