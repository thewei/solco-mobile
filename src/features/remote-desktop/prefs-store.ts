// [INPUT]: prefs.ts codec, expo-file-system (the app's private document folder, imported lazily).
// [OUTPUT]: `useRdPrefs` (zustand) with `hydrateRdPrefs()`, `setClipboardSync`, `togglePin`, `rename`, `touchDevice`, `setModeButton`, `setDisplaySize`, `setAppToolbar`, `setFps`.
// [POS]: Client-local Remote Desktop preferences, persisted across restarts (`rd-prefs.json`). A change made
//        before the stored file is read wins over it, like the Home composer's pick; every IO failure is
//        swallowed (a lost preference must never break a session) and nothing here is logged.
// [PROTOCOL]: 变更时更新此头部
import { create } from 'zustand';

import type { RdMode, RdTier } from '@/contracts/host-v3';
import type { DisplaySize } from './display-size';
import type { Shortcut } from './keys';
import {
  DEFAULT_PREFS,
  parseRdPrefs,
  serializeRdPrefs,
  togglePinned,
  togglePinnedApp,
  type ModeButtonPos,
  type RdPrefs,
  type RdTargetPref,
} from './prefs';

const FILE = 'rd-prefs.json';

async function file() {
  const { File, Paths } = await import('expo-file-system');
  return new File(Paths.document, FILE);
}

interface State extends RdPrefs {
  setClipboardSync(on: boolean): void;
  togglePin(s: Shortcut): void;
  togglePinApp(bundleId: string): void;
  rename(id: string, name: string): void;
  touchDevice(id: string): void;
  setModeButton(pos: ModeButtonPos): void;
  setDisplaySize(size: DisplaySize): void;
  setAppToolbar(on: boolean): void;
  setFps(fps: 30 | 60): void;
  setLastConnect(patch: { mode?: RdMode; tier?: RdTier; target?: RdTargetPref }): void;
}

let touched = false;

function persist(get: () => State): void {
  const { quickKeys, clipboardSync, aliases, lastOpened, modeButton, displaySize, appToolbar, fps, pinnedApps, lastMode, lastTier, lastTarget } = get();
  void (async () => {
    try {
      const f = await file();
      if (!f.exists) f.create();
      f.write(
        serializeRdPrefs({
          quickKeys,
          clipboardSync,
          aliases,
          lastOpened,
          modeButton,
          displaySize,
          appToolbar,
          fps,
          pinnedApps,
          lastMode,
          lastTier,
          lastTarget,
        }),
      );
    } catch {
      // keep the in-memory value; the next change retries
    }
  })();
}

export const useRdPrefs = create<State>((set, get) => {
  const change = (patch: (s: State) => Partial<RdPrefs>) => {
    touched = true;
    set((s) => patch(s));
    persist(get);
  };
  return {
    ...DEFAULT_PREFS,
    setClipboardSync: (on) => change(() => ({ clipboardSync: on })),
    togglePin: (shortcut) => change((s) => ({ quickKeys: togglePinned(s.quickKeys, shortcut) })),
    togglePinApp: (bundleId) => change((s) => ({ pinnedApps: togglePinnedApp(s.pinnedApps, bundleId) })),
    rename: (id, name) =>
      change((s) => {
        const aliases = { ...s.aliases };
        if (name.trim()) aliases[id] = name.trim();
        else delete aliases[id];
        return { aliases };
      }),
    touchDevice: (id) => change((s) => ({ lastOpened: { ...s.lastOpened, [id]: Date.now() } })),
    setModeButton: (modeButton) => change(() => ({ modeButton })),
    setDisplaySize: (displaySize) => change(() => ({ displaySize })),
    setAppToolbar: (appToolbar) => change(() => ({ appToolbar })),
    setFps: (fps) => change(() => ({ fps })),
    setLastConnect: ({ mode, tier, target }) =>
      change((s) => ({
        lastMode: mode ?? s.lastMode,
        lastTier: tier ?? s.lastTier,
        lastTarget: target ?? s.lastTarget,
      })),
  };
});

/** Read the stored preferences into the store (once per screen mount is fine; a late read never overrides a change). */
export async function hydrateRdPrefs(): Promise<void> {
  try {
    const f = await file();
    const stored = f.exists ? parseRdPrefs(await f.text()) : DEFAULT_PREFS;
    if (!touched) useRdPrefs.setState(stored);
  } catch {
    // defaults stay
  }
}
