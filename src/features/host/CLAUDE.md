# features/host/
Rule: This layer owns server state and transport orchestration only; screens never call `fetch`/`WebSocket` and no state is persisted as a second Host truth.
