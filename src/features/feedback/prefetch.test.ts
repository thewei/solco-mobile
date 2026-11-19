import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { FeedbackSnapshot } from '@/contracts/host-v3';
import { HostV3Error } from '@/lib/host-client-v3';

import type { FeedbackCache } from './cache';
import { createFeedbackPrefetch, PREFETCH_MIN_GAP_MS, PREFETCH_RETRY_MS } from './prefetch';

const snapshot: FeedbackSnapshot = {
  online: true,
  threads: [{ id: 't_1', title: 'Fix the build', project: 'solco', client: 'cursor', status: 'waiting', waiting: 1, updatedAt: 1, createdAt: 1 } as never],
  waiting: 1,
  selected: '',
};
const unreachable = () => new HostV3Error('transport', 'no route');

function setup(over: { read?: () => Promise<FeedbackSnapshot>; caps?: () => { served: boolean; caps: { manage: boolean; context: boolean } } | null; skip?: () => boolean; prev?: FeedbackCache | null } = {}) {
  const saved: FeedbackCache[] = [];
  const read = vi.fn(over.read ?? (async () => snapshot));
  const prefetch = createFeedbackPrefetch({
    read,
    load: async () => over.prev ?? null,
    save: (copy) => saved.push(copy),
    caps: over.caps ?? (() => ({ served: true, caps: { manage: true, context: false } })),
    skip: over.skip,
  });
  return { read, saved, prefetch };
}

describe('feedback prefetch', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reads once and saves the inbox as the Mac\'s copy, with the capabilities the Host advertised', async () => {
    const { read, saved, prefetch } = setup();
    prefetch.poke();
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledTimes(1);
    expect(saved).toHaveLength(1);
    expect(saved[0]!.snapshot.threads).toHaveLength(1);
    expect(saved[0]!.caps).toEqual({ manage: true, context: false });
    prefetch.dispose();
  });

  it('does not repeat a read that landed a moment ago, but reads again once the gap has passed', async () => {
    const { read, prefetch } = setup();
    prefetch.poke();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(2_000);
    prefetch.poke();
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(PREFETCH_MIN_GAP_MS);
    prefetch.poke();
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledTimes(2);
    prefetch.dispose();
  });

  it('keeps trying an unreachable route (5 s, 15 s, 30 s, 30 s …) until a read lands, then stops', async () => {
    let failing = true;
    const { read, saved, prefetch } = setup({
      read: async () => {
        if (failing) throw unreachable();
        return snapshot;
      },
    });
    prefetch.poke();
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(PREFETCH_RETRY_MS[0] - 1);
    expect(read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(read).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(PREFETCH_RETRY_MS[1]);
    expect(read).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(PREFETCH_RETRY_MS[2]);
    expect(read).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(PREFETCH_RETRY_MS[2]);
    expect(read).toHaveBeenCalledTimes(5);
    failing = false;
    await vi.advanceTimersByTimeAsync(PREFETCH_RETRY_MS[2]);
    expect(read).toHaveBeenCalledTimes(6);
    expect(saved).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(read).toHaveBeenCalledTimes(6);
    prefetch.dispose();
  });

  it('a network appearing reads at once instead of waiting for the retry timer, and a read still hanging on the old route is dropped', async () => {
    let calls = 0;
    const hung: { reject?: (e: unknown) => void } = {};
    const { read, saved, prefetch } = setup({
      read: () => {
        calls++;
        if (calls === 1) return new Promise<FeedbackSnapshot>((_, reject) => (hung.reject = reject));
        return Promise.resolve(snapshot);
      },
    });
    prefetch.poke();
    await vi.advanceTimersByTimeAsync(1_500);
    prefetch.poke(); // the network came back while the first read hangs
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledTimes(2);
    expect(saved).toHaveLength(1);
    hung.reject!(unreachable()); // the old read fails late: no retry, no second save
    await vi.advanceTimersByTimeAsync(60_000);
    expect(read).toHaveBeenCalledTimes(2);
    expect(saved).toHaveLength(1);
    prefetch.dispose();
  });

  it('stops retrying on a Host refusal (it answered), and does nothing for a Mac that has no Feedback', async () => {
    const refusing = setup({ read: async () => { throw new HostV3Error('http', 'nope', { status: 404, code: 'feedback_unavailable' }); } });
    refusing.prefetch.poke();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(refusing.read).toHaveBeenCalledTimes(1);
    refusing.prefetch.dispose();

    const unserved = setup({ caps: () => ({ served: false, caps: { manage: false, context: false } }) });
    unserved.prefetch.poke();
    await vi.advanceTimersByTimeAsync(0);
    expect(unserved.read).not.toHaveBeenCalled();
    unserved.prefetch.dispose();
  });

  it('leaves the copy alone while the Feedback screen owns it, and pause() ends the retries', async () => {
    let onScreen = true;
    const { saved, read, prefetch } = setup({ skip: () => onScreen });
    prefetch.poke();
    await vi.advanceTimersByTimeAsync(0);
    expect(saved).toHaveLength(0);
    onScreen = false;

    const dead = setup({ read: async () => { throw unreachable(); } });
    dead.prefetch.poke();
    await vi.advanceTimersByTimeAsync(0);
    dead.prefetch.pause();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(dead.read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(1);
    dead.prefetch.dispose();
    prefetch.dispose();
  });
});
