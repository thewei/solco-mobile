import { describe, expect, it } from 'vitest';

import { connectUltraPeer, isUltraStreamAvailable } from './rd-ultra';

describe('rd-ultra optional native bridge', () => {
  it('gracefully reports unavailable in non-iOS / JS test environments without crashing', () => {
    expect(isUltraStreamAvailable()).toBe(false);
    const handle = connectUltraPeer(
      { host: '127.0.0.1', port: 9000, tokenHex: '00'.repeat(32), certSha256: '11'.repeat(32) },
      { onControlOpen: () => {}, onControlClose: () => {}, onControlText: () => {}, onState: () => {} },
    );
    expect(handle).toBeNull();
  });
});
