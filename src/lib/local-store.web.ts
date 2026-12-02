// [INPUT]: the browser's localStorage.
// [OUTPUT]: `readLocalText` / `writeLocalText` / `removeLocalText` — same contract as `local-store.ts`.
// [POS]: Web/PWA twin of `local-store.ts`. Never stores credentials; every failure is swallowed.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md

export async function readLocalText(_fileName: string, webKey: string): Promise<string | null> {
  try {
    return globalThis.localStorage?.getItem(webKey) ?? null;
  } catch {
    return null;
  }
}

export async function writeLocalText(_fileName: string, webKey: string, text: string): Promise<void> {
  try {
    globalThis.localStorage?.setItem(webKey, text);
  } catch {
    // private mode / quota: keep in-memory state
  }
}

export async function removeLocalText(_fileName: string, webKey: string): Promise<void> {
  try {
    globalThis.localStorage?.removeItem(webKey);
  } catch {
    // nothing to remove
  }
}
