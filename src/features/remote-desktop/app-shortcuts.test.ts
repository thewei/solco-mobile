import { describe, expect, it } from 'vitest';

import { APP_PRESETS, COMMON_SHORTCUTS, appShortcuts } from './app-shortcuts';
import { MISSION_CONTROL } from './keys';

describe('per-app shortcuts', () => {
  it('knows the apps of the plan and gives everything else the common set', () => {
    for (const id of ['com.apple.Safari', 'com.apple.finder', 'com.apple.Terminal', 'com.apple.dt.Xcode', 'com.apple.iWork.Keynote', 'com.apple.mail', 'com.apple.Notes']) {
      expect(appShortcuts(id)).not.toBe(COMMON_SHORTCUTS);
    }
    expect(appShortcuts('com.example.unknown')).toBe(COMMON_SHORTCUTS);
    expect(appShortcuts(null)).toBe(COMMON_SHORTCUTS);
    expect(COMMON_SHORTCUTS).toContain(MISSION_CONTROL);
  });

  it('no bundle id is in two presets, and every chord names a key the Mac knows', () => {
    const seen = new Set<string>();
    for (const p of APP_PRESETS) {
      for (const b of p.bundleIds) {
        expect(seen.has(b)).toBe(false);
        seen.add(b);
      }
      for (const s of p.shortcuts) expect(s.code).toMatch(/^(Key[A-Z]|Digit\d|Arrow(Up|Down|Left|Right)|Space|Tab|Escape|Backspace|Period|Slash|Comma|BracketLeft|BracketRight|F\d+)$/);
    }
  });
});
