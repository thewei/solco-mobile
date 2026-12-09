# src/
Rules:
- Screens (`src/app/`) never call Herdr, SSH, `fetch`, `WebSocket`, or platform networking directly. They consume a Solco Host client/service boundary.
- Remote-facing identifiers are opaque strings. Do not parse Project paths or derive runtime IDs in UI code.
- Prefer Tamagui and Gorhom Bottom Sheet over bespoke modal/sheet/menu gesture implementations.
- Secure device credentials are persisted only through `expo-secure-store`.
- The mobile app has no demo/mock runtime path; every server projection and mutation comes from the authenticated Host API.
