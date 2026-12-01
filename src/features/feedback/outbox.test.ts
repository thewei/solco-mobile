import { describe, expect, it, vi } from 'vitest';

import type { FeedbackAnswerRequest } from '@/contracts/host-v3';
import { HostV3Error } from '@/lib/host-client-v3';

import { createFeedbackOutbox, OUTBOX_KEEP_MS, parseQueue, serializeQueue, type QueuedAnswer } from './outbox';

const request = (text: string): FeedbackAnswerRequest => ({ answers: { q1: { selected: [], custom: text } } });
const offline = () => new HostV3Error('transport', 'down');

function make(initial: QueuedAnswer[] = [], now = () => 1_000) {
  const saves: QueuedAnswer[][] = [];
  const send = vi.fn(async (_askId: string, _request: FeedbackAnswerRequest) => {});
  const outbox = createFeedbackOutbox({ load: async () => initial, save: (items) => saves.push(items), send, now });
  return { outbox, send, saves };
}

describe('feedback outbox', () => {
  it('keeps one entry per Ask and lists ids and times only', async () => {
    const { outbox } = make();
    await outbox.ready;
    outbox.enqueue('a_1', request('first'));
    outbox.enqueue('a_2', request('x'));
    outbox.enqueue('a_1', request('second'));
    expect(outbox.list()).toEqual([
      { askId: 'a_2', at: 1_000 },
      { askId: 'a_1', at: 1_000 },
    ]);
  });

  it('keeps everything while the route is down, then sends oldest first when it is back', async () => {
    const { outbox, send, saves } = make();
    outbox.enqueue('a_1', request('one'));
    outbox.enqueue('a_2', request('two'));
    send.mockRejectedValueOnce(offline());
    expect(await outbox.flush()).toEqual([]);
    expect(outbox.size()).toBe(2);
    expect(send).toHaveBeenCalledTimes(1); // stopped at the first unreachable
    expect(await outbox.flush()).toEqual(['a_1', 'a_2']);
    expect(send.mock.calls.map((c) => c[0])).toEqual(['a_1', 'a_1', 'a_2']);
    expect(outbox.size()).toBe(0);
    expect(saves.at(-1)).toEqual([]);
  });

  it('drops an answer the Host refuses and reports it once', async () => {
    const { outbox, send } = make();
    outbox.enqueue('a_1', request('one'));
    outbox.enqueue('a_2', request('two'));
    send.mockRejectedValueOnce(new HostV3Error('http', 'gone', { status: 409, code: 'feedback_final' }));
    expect(await outbox.flush()).toEqual(['a_2']);
    expect(outbox.takeUnsent()).toEqual([{ askId: 'a_1', reason: expect.any(String) }]);
    expect(outbox.takeUnsent()).toEqual([]);
    expect(outbox.size()).toBe(0);
  });

  it('shares one run between overlapping flushes', async () => {
    const { outbox, send } = make();
    outbox.enqueue('a_1', request('one'));
    await Promise.all([outbox.flush(), outbox.flush()]);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('cancels a queued answer (Edit) and says whether there was one', async () => {
    const { outbox } = make();
    outbox.enqueue('a_1', request('one'));
    expect(outbox.cancel('a_1')).toBe(true);
    expect(outbox.cancel('a_1')).toBe(false);
  });

  it('loads what the file held, drops what is too old, and lets a Send racing the load win', async () => {
    const old: QueuedAnswer = { askId: 'a_old', at: 0, request: request('old') };
    const kept: QueuedAnswer = { askId: 'a_kept', at: OUTBOX_KEEP_MS, request: request('kept') };
    const { outbox } = make([old, kept], () => OUTBOX_KEEP_MS + 10);
    outbox.enqueue('a_kept', request('new'));
    await outbox.ready;
    expect(outbox.list().map((q) => q.askId)).toEqual(['a_kept']);
    await outbox.flush();
  });

  it('round-trips the file and leaves malformed entries out', () => {
    const items: QueuedAnswer[] = [{ askId: 'a_1', at: 5, request: request('hi') }];
    expect(parseQueue(serializeQueue(items))).toEqual(items);
    expect(parseQueue('not json')).toEqual([]);
    expect(parseQueue(null)).toEqual([]);
    expect(parseQueue(JSON.stringify([{ askId: 'a', at: 1, request: { nope: true } }, 7, null]))).toEqual([]);
  });

  it('drains items enqueued while a flush is already in flight', async () => {
    const { outbox, send } = make();
    await outbox.ready;
    let releaseFirst!: () => void;
    send.mockImplementationOnce(() => new Promise<void>((resolve) => { releaseFirst = resolve; }));
    outbox.enqueue('a_1', request('one'));
    const p1 = outbox.flush();
    await Promise.resolve();
    outbox.enqueue('a_2', request('two'));
    const p2 = outbox.flush();
    releaseFirst();
    expect(await p1).toEqual(['a_1', 'a_2']);
    expect(await p2).toEqual(['a_1', 'a_2']);
    expect(outbox.size()).toBe(0);
  });

  it('recovers when initial storage load rejects', async () => {
    const send = vi.fn(async () => {});
    const outbox = createFeedbackOutbox({
      load: async () => { throw new Error('disk unreadable'); },
      save: () => {},
      send,
    });
    await outbox.ready;
    outbox.enqueue('a_1', request('one'));
    expect(await outbox.flush()).toEqual(['a_1']);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('does not revive an item cancelled before initial load completes', async () => {
    let finishLoad!: (items: QueuedAnswer[]) => void;
    const saves: QueuedAnswer[][] = [];
    const outbox = createFeedbackOutbox({
      load: () => new Promise<QueuedAnswer[]>((resolve) => { finishLoad = resolve; }),
      save: (items) => saves.push(items),
      send: async () => {},
      now: () => 1_000,
    });
    outbox.cancel('a_disk');
    finishLoad([{ askId: 'a_disk', at: 900, request: request('stale') }]);
    await outbox.ready;
    expect(outbox.list()).toEqual([]);
    expect(saves.at(-1)).toEqual([]);
  });
});
