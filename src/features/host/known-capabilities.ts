// [INPUT]: the live `capabilities` of the chosen Mac/instance (undefined until its first bootstrap lands) and a key naming that Mac + instance.
// [OUTPUT]: `useKnownCapabilities` — the live answer when there is one, else the last one remembered for that key; remembers every live answer.
// [POS]: Lets Settings draw the rows a Mac serves at launch instead of popping them in a second later. Display only: every screen a row
//        opens still reads the live bootstrap, so a Mac that dropped a feature fails there once (with its own error), never silently.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
import { useEffect, useRef, useState } from 'react';

import { rememberCaps, type Capabilities, type CapsCache } from '@/lib/capabilities-cache';
import { loadCapsCache, saveCapsCache } from '@/lib/local-stores';

export function useKnownCapabilities(live: Capabilities | undefined, key: string): Capabilities | undefined {
  const [cache, setCache] = useState<CapsCache>({});
  const latest = useRef<CapsCache>({});

  useEffect(() => {
    let alive = true;
    void loadCapsCache().then((stored) => {
      if (!alive) return;
      // What a live answer already remembered this session wins over the file.
      latest.current = { ...stored, ...latest.current };
      setCache(latest.current);
    });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!live || !key) return;
    const next = rememberCaps(latest.current, key, live);
    if (!next) return;
    latest.current = next;
    setCache(next);
    void saveCapsCache(next);
  }, [live, key]);

  return live ?? cache[key];
}
