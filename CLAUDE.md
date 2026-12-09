@AGENTS.md

# Solco Mobile

Product rule: **Solco Mobile is a second client of the Solco Mac Host, not a second Herdr runtime and not a remote-control layer over the Mac GUI.** Mobile navigation is client-local. Runtime operations target explicit opaque IDs through the Solco Host API.

UI rule: Agent-first, phone-native, dark developer-tool surface. Semantic Conversation is the default surface. Prefer packaged, maintained components (Expo Router / Tamagui / Gorhom Bottom Sheet / Expo SDK) over hand-rolled gesture/modal infrastructure.

Transport rule: Business APIs are transport-independent. LAN/Tailscale/Relay/SSH are connection transports beneath the same Host API contract. Do not make SSH or Herdr protocol types public UI/domain contracts.

Development rule: Use Expo Development Builds, not Expo Go, as the production-development baseline. Custom Swift/Kotlin should use a local Expo Module unless a mature compatible library already owns the capability.

Private-assets rule: Private docs, skills, evidence, and device facts live in the private Hub; never leak private contents into public files, logs, or commits.
