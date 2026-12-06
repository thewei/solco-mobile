import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { pruneIceServers, waitForUsableOffer, type GatheringPeer } from './ice-gather';

const options = { timeoutMs: 6000, graceMs: 1500 };

function fakePeer(): GatheringPeer {
  return { iceGatheringState: 'gathering', onicecandidate: null, onicegatheringstatechange: null };
}

async function settled(promise: Promise<void>): Promise<boolean> {
  let done = false;
  void promise.then(() => (done = true));
  await Promise.resolve();
  await Promise.resolve();
  return done;
}

describe('waitForUsableOffer', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('settles a grace period after the first reflexive candidate, not at the ceiling', async () => {
    const pc = fakePeer();
    const wait = waitForUsableOffer(pc, options);
    pc.onicecandidate?.({ candidate: { candidate: 'candidate:1 1 udp 1 192.168.1.2 5000 typ host' } });
    await vi.advanceTimersByTimeAsync(3000);
    expect(await settled(wait)).toBe(false); // a host candidate alone does not start the grace
    pc.onicecandidate?.({ candidate: { candidate: 'candidate:2 1 udp 1 1.2.3.4 5001 typ srflx raddr 0.0.0.0 rport 0' } });
    await vi.advanceTimersByTimeAsync(1499);
    expect(await settled(wait)).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await settled(wait)).toBe(true);
  });

  it('settles at once when gathering completes', async () => {
    const pc = fakePeer();
    const wait = waitForUsableOffer(pc, options);
    pc.onicecandidate?.({ candidate: null });
    expect(await settled(wait)).toBe(true);
  });

  it('settles on the gathering-state change to complete', async () => {
    const pc = fakePeer();
    const wait = waitForUsableOffer(pc, options);
    pc.iceGatheringState = 'complete';
    pc.onicegatheringstatechange?.();
    expect(await settled(wait)).toBe(true);
  });

  it('still bounds the wait when no reflexive candidate ever shows up', async () => {
    const pc = fakePeer();
    const wait = waitForUsableOffer(pc, options);
    await vi.advanceTimersByTimeAsync(5999);
    expect(await settled(wait)).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await settled(wait)).toBe(true);
  });

  it('settles quickly after the first host candidate when hostGraceMs is set (LAN/Tailscale)', async () => {
    const pc = fakePeer();
    const wait = waitForUsableOffer(pc, { ...options, hostGraceMs: 150 });
    pc.onicecandidate?.({ candidate: { candidate: 'candidate:1 1 udp 1 192.168.1.2 5000 typ host' } });
    await vi.advanceTimersByTimeAsync(149);
    expect(await settled(wait)).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await settled(wait)).toBe(true);
  });

  it('settles a grace period after the first relay candidate when STUN srflx is blocked', async () => {
    const pc = fakePeer();
    const wait = waitForUsableOffer(pc, options);
    pc.onicecandidate?.({ candidate: { candidate: 'candidate:3 1 tcp 1 5.6.7.8 443 typ relay raddr 0.0.0.0 rport 0' } });
    await vi.advanceTimersByTimeAsync(1499);
    expect(await settled(wait)).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await settled(wait)).toBe(true);
  });
});

describe('pruneIceServers', () => {
  it('caps STUN to 2 distinct hosts and TURN to 1 UDP + 1 TCP/TLS while preserving order', () => {
    const out = pruneIceServers([
      { urls: ['stun:a.example:3478', 'stun:a.example:5349', 'stun:b.example:3478', 'stun:c.example:3478'] },
      { urls: ['turn:t1.example:3478?transport=udp', 'turn:t2.example:3478', 'turn:t1.example:443?transport=tcp', 'turns:t2.example:443'], username: 'u', credential: 'p' },
    ]);
    expect(out).toEqual([
      { urls: ['stun:a.example:3478', 'stun:b.example:3478'], username: undefined, credential: undefined },
      { urls: ['turn:t1.example:3478?transport=udp', 'turn:t1.example:443?transport=tcp'], username: 'u', credential: 'p' },
    ]);
  });
});
