import { describe, expect, it } from 'vitest';

import { RD_TRANSFER_REASONS } from '@/contracts/host-v3';
import { TRANSFER_FAILURE, transferLine } from './transfer-copy';

describe('transfer copy', () => {
  it('has words for every reason the Mac can give, and for the phone’s own', () => {
    for (const reason of [...RD_TRANSFER_REASONS, 'link', 'timeout', 'cancelled']) expect(TRANSFER_FAILURE[reason], reason).toBeTruthy();
  });

  it('says what is happening in each state without a name', () => {
    const v = { direction: 'up', kind: 'file', size: 2_000_000, bytes: 1_000_000 } as const;
    expect(transferLine({ ...v, status: 'moving' })).toBe('Sending file · 50%');
    expect(transferLine({ ...v, status: 'done', bytes: 2_000_000 })).toBe("The file is on the Mac's clipboard (1.9 MB).");
    expect(transferLine({ ...v, direction: 'down', kind: 'image', status: 'done' })).toContain('on your clipboard');
    expect(transferLine({ ...v, status: 'failed', reason: 'too_large' })).toContain('Too large');
    expect(transferLine({ ...v, status: 'failed', reason: 'something-new' })).toBe(TRANSFER_FAILURE.failed);
  });
});
