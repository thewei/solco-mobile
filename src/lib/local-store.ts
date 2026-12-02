// [INPUT]: expo-file-system (the app's private document folder), imported lazily so codecs stay Node-testable.
// [OUTPUT]: `readLocalText` / `writeLocalText` / `removeLocalText` — shared non-secret local preference/cache storage primitive.
// [POS]: native twin (`local-store.web.ts` is the browser one). Never SecureStore; every failure is swallowed and nothing is logged.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md

async function file(fileName: string) {
  const { File, Paths } = await import('expo-file-system');
  return new File(Paths.document, fileName);
}

export async function readLocalText(fileName: string, _webKey: string): Promise<string | null> {
  try {
    const f = await file(fileName);
    return f.exists ? await f.text() : null;
  } catch {
    return null;
  }
}

export async function writeLocalText(fileName: string, _webKey: string, text: string): Promise<void> {
  try {
    const f = await file(fileName);
    if (!f.exists) f.create();
    f.write(text);
  } catch {
    // keep in-memory state; the next write retries
  }
}

export async function removeLocalText(fileName: string, _webKey: string): Promise<void> {
  try {
    const f = await file(fileName);
    if (f.exists) f.delete();
  } catch {
    // an unreadable file only stays until app data is cleared
  }
}
