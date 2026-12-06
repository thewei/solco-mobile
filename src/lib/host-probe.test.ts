import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HostV3Error } from '@/lib/host-client-v3';
import { raceHostProbe } from '@/lib/host-probe';

describe('raceHostProbe', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('resolves as soon as any route answers even when another route hangs', async () => {
    const hang = () => new Promise<void>(() => undefined);
    const fast = () => new Promise<void>((resolve) => setTimeout(resolve, 40));
    const p = raceHostProbe([hang, fast], 4_000);
    await vi.advanceTimersByTimeAsync(40);
    await expect(p).resolves.toBeUndefined();
  });

  it('preserves a 401 unauthorized error over transport timeouts so the UI prompts re-pairing', async () => {
    const unauth = new HostV3Error('unauthorized', 'revoked', { status: 401 });
    const failTransport = () => Promise.reject(new HostV3Error('transport', 'offline'));
    const failAuth = () => Promise.reject(unauth);
    await expect(raceHostProbe([failAuth, failTransport], 4_000)).rejects.toBe(unauth);
  });

  it('bounds hanging routes by timeoutMs', async () => {
    const hang = () => new Promise<void>(() => undefined);
    const p = raceHostProbe([hang], 1_000);
    const caught = p.catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(1_000);
    const err = await caught;
    expect(err).toBeInstanceOf(Error);
  });
});
