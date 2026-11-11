# scripts/
> L2 | 父级: /CLAUDE.md

自根 AGENTS.md「Web / PWA local integration」原样迁入（2026-11-11）：

- `scripts/serve-web.mjs` is infrastructure only: serve `dist/`, proxy `/api/*` to the Mac Host, pass through WS upgrades. No business or auth logic there — contract and credential semantics live in `src/contracts/` and the Mac Host.
- `.prox.yaml` owns the local domain (`solco.dev.local`, hosts transport), the 8090 port, and the `web`/`export` tasks. Port changes move in lockstep with serve-web's `PORT` and require `prox scan → generate → reload`.
- Runbook-level operation (prox commands, troubleshooting, the `.test` DNS lesson) lives in `docs/web-pwa-local-domain.md` — follow it instead of improvising DNS or proxy changes.

[PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
