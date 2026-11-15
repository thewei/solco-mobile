import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RD_TRANSFER_LIMITS, type RdMacMessage } from '@/contracts/host-v3';
import { safeLocalName, TransferClient, type DownloadSink, type TransferSender, type TransferView, type UploadSource } from './transfer';

const CHUNK = RD_TRANSFER_LIMITS.chunkBytes;
const WINDOW = RD_TRANSFER_LIMITS.windowBytes;

interface Rig {
  client: TransferClient;
  calls: string[];
  chunks: Uint8Array[];
  views: (TransferView | null)[];
  ids: () => string;
  channelOpen: { value: boolean };
}

function rig(): Rig {
  const calls: string[] = [];
  const chunks: Uint8Array[] = [];
  const views: (TransferView | null)[] = [];
  const channelOpen = { value: true };
  let lastId = '';
  const send: TransferSender = {
    transferSend: (id, kind, size) => (calls.push(`send:${kind}:${size}`), (lastId = id)),
    transferPull: (kind) => void calls.push(`pull:${kind}`),
    transferReady: (id) => void calls.push(`ready:${id}`),
    transferEnd: (id, bytes) => void calls.push(`end:${bytes}`),
    transferAck: (id, bytes) => void calls.push(`ack:${bytes}`),
    transferDone: (id) => void calls.push(`done:${id}`),
    transferCancel: (id) => void calls.push(`cancel:${id}`),
  };
  const client = new TransferClient({
    send,
    sendChunk: (c) => (channelOpen.value ? (chunks.push(c), true) : false),
    onChange: (v) => views.push(v),
  });
  return { client, calls, chunks, views, ids: () => lastId, channelOpen };
}

function bytesSource(n: number): UploadSource & { closed: boolean } {
  const data = Uint8Array.from({ length: n }, (_, i) => i % 251);
  const s = { closed: false, size: n, read: async (o: number, l: number) => data.slice(o, o + l), close: () => void (s.closed = true) };
  return s;
}

const mac = (m: Record<string, unknown>) => m as unknown as RdMacMessage;
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('uploading to the Mac', () => {
  it('sends in chunks inside the window, then ends, and is done when the Mac says so', async () => {
    const r = rig();
    const src = bytesSource(WINDOW * 2 + 100);
    expect(r.client.upload('file', src)).toBe(true);
    expect(r.calls).toEqual([`send:file:${WINDOW * 2 + 100}`]);
    r.client.onMessage(mac({ type: 'transfer.ready', id: r.ids() }));
    await flush();
    expect(r.chunks.length * CHUNK).toBe(WINDOW); // the window is full: it waits for an ack
    expect(r.calls.includes(`end:${WINDOW * 2 + 100}`)).toBe(false);
    r.client.onMessage(mac({ type: 'transfer.ack', id: r.ids(), bytes: WINDOW }));
    await flush();
    r.client.onMessage(mac({ type: 'transfer.ack', id: r.ids(), bytes: WINDOW * 2 }));
    await flush();
    expect(r.chunks.reduce((n, c) => n + c.length, 0)).toBe(WINDOW * 2 + 100);
    expect(r.calls.at(-1)).toBe(`end:${WINDOW * 2 + 100}`);
    expect(r.client.current?.status).toBe('finishing');
    r.client.onMessage(mac({ type: 'transfer.done', id: r.ids() }));
    expect(r.client.current).toMatchObject({ status: 'done', bytes: WINDOW * 2 + 100 });
    expect(r.client.busy).toBe(false);
    expect(src.closed).toBe(true);
    // the bytes arrived in order
    const joined = Uint8Array.from(r.chunks.flatMap((c) => [...c]));
    expect(joined[WINDOW + 5]).toBe((WINDOW + 5) % 251);
  });

  it('allows one transfer at a time', () => {
    const r = rig();
    expect(r.client.upload('image', bytesSource(10))).toBe(true);
    expect(r.client.upload('image', bytesSource(10))).toBe(false);
    expect(r.client.download('file', async () => ({ write() {}, finish() {}, abort() {} }))).toBe(false);
  });

  it('refuses oversize and empty content without asking the Mac', () => {
    const r = rig();
    r.client.upload('image', bytesSource(RD_TRANSFER_LIMITS.imageBytes + 1));
    expect(r.client.current).toMatchObject({ status: 'failed', reason: 'too_large' });
    r.client.upload('file', bytesSource(0));
    expect(r.client.current).toMatchObject({ status: 'failed', reason: 'empty' });
    expect(r.calls).toEqual([]);
    expect(r.client.busy).toBe(false);
  });

  it("fails with the Mac's reason, closes the source and frees the slot", () => {
    const r = rig();
    const src = bytesSource(10);
    r.client.upload('image', src);
    r.client.onMessage(mac({ type: 'transfer.refused', id: r.ids(), reason: 'view_only' }));
    expect(r.client.current).toMatchObject({ status: 'failed', reason: 'view_only' });
    expect(src.closed).toBe(true);
    expect(r.client.upload('image', bytesSource(10))).toBe(true);
  });

  it('ignores answers about another transfer', () => {
    const r = rig();
    r.client.upload('image', bytesSource(10));
    r.client.onMessage(mac({ type: 'transfer.refused', id: 'someone-else', reason: 'busy' }));
    expect(r.client.current?.status).toBe('asking');
  });

  it('cancels toward the Mac when the channel cannot carry a chunk', async () => {
    const r = rig();
    r.client.upload('file', bytesSource(100));
    r.channelOpen.value = false;
    r.client.onMessage(mac({ type: 'transfer.ready', id: r.ids() }));
    await flush();
    expect(r.client.current).toMatchObject({ status: 'failed', reason: 'no_channel' });
    expect(r.calls.some((c) => c.startsWith('cancel:'))).toBe(true);
  });

  it('the person can cancel, and the Mac is told', () => {
    const r = rig();
    r.client.upload('file', bytesSource(100));
    r.client.cancel();
    expect(r.calls.at(-1)).toBe(`cancel:${r.ids()}`);
    expect(r.client.current).toBeNull();
    expect(r.client.busy).toBe(false);
  });

  it('a link that goes away fails it without a message', () => {
    const r = rig();
    r.client.upload('file', bytesSource(100));
    const before = r.calls.length;
    r.client.abort('link');
    expect(r.client.current).toMatchObject({ status: 'failed', reason: 'link' });
    expect(r.calls.length).toBe(before);
  });
});

describe('a transfer that goes quiet', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('is dropped after the stall time and the Mac is told', () => {
    const r = rig();
    r.client.upload('file', bytesSource(100));
    vi.advanceTimersByTime(29_000);
    expect(r.client.busy).toBe(true);
    vi.advanceTimersByTime(2_000);
    expect(r.client.current).toMatchObject({ status: 'failed', reason: 'timeout' });
    expect(r.calls.some((c) => c.startsWith('cancel:'))).toBe(true);
  });
});

function sinkRecorder() {
  const rec = { written: [] as number[], finished: false, aborted: false };
  const sink: DownloadSink = {
    write: async (c) => void rec.written.push(c.length),
    finish: async () => void (rec.finished = true),
    abort: () => void (rec.aborted = true),
  };
  return { rec, sink };
}

describe('downloading from the Mac', () => {
  it('opens the sink on the offer, accepts, writes in order, acks, finishes once the end arrived and says done', async () => {
    const r = rig();
    const { rec, sink } = sinkRecorder();
    const open = vi.fn(async () => sink);
    r.client.download('image', open);
    expect(r.calls).toEqual(['pull:image']);
    r.client.onMessage(mac({ type: 'transfer.offer', id: 'm1', kind: 'image', size: CHUNK * 5 + 10 }));
    await flush();
    expect(open).toHaveBeenCalledTimes(1);
    expect(r.calls.at(-1)).toBe('ready:m1');
    for (let i = 0; i < 5; i++) r.client.onData(new Uint8Array(CHUNK));
    r.client.onMessage(mac({ type: 'transfer.end', id: 'm1', bytes: CHUNK * 5 + 10 })); // before the last chunk
    await flush();
    expect(rec.finished).toBe(false);
    r.client.onData(new Uint8Array(10));
    await flush();
    expect(rec.finished).toBe(true);
    expect(r.calls.at(-1)).toBe('done:m1');
    expect(r.calls.some((c) => c.startsWith('ack:'))).toBe(true);
    expect(rec.written.reduce((a, b) => a + b, 0)).toBe(CHUNK * 5 + 10);
    expect(r.client.current).toMatchObject({ direction: 'down', status: 'done' });
    expect(rec.aborted).toBe(false);
  });

  it("shows the Mac's empty-clipboard refusal", () => {
    const r = rig();
    r.client.download('file', async () => sinkRecorder().sink);
    r.client.onMessage(mac({ type: 'transfer.refused', reason: 'empty' }));
    expect(r.client.current).toMatchObject({ status: 'failed', reason: 'empty' });
    expect(r.client.busy).toBe(false);
  });

  it('declines an offer over the limit and tells the Mac', () => {
    const r = rig();
    r.client.download('image', async () => sinkRecorder().sink);
    r.client.onMessage(mac({ type: 'transfer.offer', id: 'm2', kind: 'image', size: RD_TRANSFER_LIMITS.imageBytes + 1 }));
    expect(r.client.current).toMatchObject({ status: 'failed', reason: 'too_large' });
    expect(r.calls.at(-1)).toBe('cancel:m2');
  });

  it('more bytes than offered aborts the sink', async () => {
    const r = rig();
    const { rec, sink } = sinkRecorder();
    r.client.download('file', async () => sink);
    r.client.onMessage(mac({ type: 'transfer.offer', id: 'm3', kind: 'file', size: 10 }));
    await flush();
    r.client.onData(new Uint8Array(11));
    expect(r.client.current).toMatchObject({ status: 'failed', reason: 'failed' });
    expect(rec.aborted).toBe(true);
    expect(r.calls.at(-1)).toBe('cancel:m3');
  });

  it('a sink that cannot be made fails the transfer', async () => {
    const r = rig();
    r.client.download('file', async () => {
      throw new Error('disk full');
    });
    r.client.onMessage(mac({ type: 'transfer.offer', id: 'm4', kind: 'file', size: 10 }));
    await flush();
    expect(r.client.current).toMatchObject({ status: 'failed', reason: 'failed' });
    expect(r.calls.at(-1)).toBe('cancel:m4');
    expect(r.client.busy).toBe(false);
  });

  it('passes progress on at whole percents only', async () => {
    const r = rig();
    r.client.download('file', async () => sinkRecorder().sink);
    r.client.onMessage(mac({ type: 'transfer.offer', id: 'm5', kind: 'file', size: CHUNK * 1000 }));
    await flush();
    const before = r.views.length;
    for (let i = 0; i < 100; i++) r.client.onData(new Uint8Array(CHUNK)); // 10 percent in 100 chunks
    await flush();
    expect(r.views.length - before).toBeLessThanOrEqual(12);
  });

  it('never puts a name or a content in the view', async () => {
    const r = rig();
    r.client.download('file', async () => sinkRecorder().sink);
    r.client.onMessage(mac({ type: 'transfer.offer', id: 'm6', kind: 'file', size: 10, name: 'secret-plan.pdf', mime: 'application/pdf' }));
    await flush();
    expect(JSON.stringify(r.views)).not.toContain('secret-plan');
  });
});

describe('safeLocalName', () => {
  it('keeps only a harmless last path element', () => {
    expect(safeLocalName('../../etc/passwd')).toBe('passwd');
    expect(safeLocalName('C:\\Users\\me\\a.txt')).toBe('a.txt');
    expect(safeLocalName('.hidden')).toBe('hidden');
    expect(safeLocalName('a\u0000b\nc.txt')).toBe('abc.txt');
    expect(safeLocalName('')).toBe('file');
    expect(safeLocalName(undefined, 'image')).toBe('image');
    expect(Array.from(safeLocalName('é'.repeat(300))).length).toBe(100);
  });
});
