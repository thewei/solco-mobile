import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { rdAnswerSchema } from '@/contracts/host-v3';
import { RdSession, type PeerEvents, type RdPeer } from './session';

const fixture = (name: string) => readFileSync(join(import.meta.dirname, '..', '..', 'contracts', '__fixtures__', 'v3', name), 'utf8');
const answer = rdAnswerSchema.parse(JSON.parse(fixture('remote-desktop-answer.json')));

class FakePeer implements RdPeer {
  control: string[] = [];
  chunks: Uint8Array[] = [];
  closed = false;
  constructor(readonly events: PeerEvents) {}
  async createOffer() {
    return 'offer-sdp';
  }
  async accept() {}
  sendControl(t: string) {
    this.control.push(t);
    return true;
  }
  sendPointer() {
    return true;
  }
  sendTransfer(d: Uint8Array) {
    this.chunks.push(d);
    return true;
  }
  close() {
    this.closed = true;
  }
  types() {
    return this.control.map((t) => (JSON.parse(t) as { type: string }).type);
  }
  last() {
    return JSON.parse(this.control.at(-1) ?? '{}') as Record<string, unknown>;
  }
}

async function live(mode: 'full' | 'view' = 'full') {
  let peer!: FakePeer;
  const viewAnswer = { ...answer, state: { ...answer.state, mode } };
  const session = new RdSession({ host: { remoteDesktopSession: async () => viewAnswer } as never, createPeer: (_i, e) => (peer = new FakePeer(e)) });
  await session.start({ mode });
  peer.events.onControlOpen();
  peer.control.length = 0;
  return { session, peer };
}

const src = (n: number) => ({ size: n, read: async (o: number, l: number) => new Uint8Array(Math.min(l, n - o)), close: vi.fn() });
const mac = (peer: FakePeer, m: object) => peer.events.onControlText(JSON.stringify(m));
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('RdSession clipboard transfers', () => {
  it('uploads over the control and transfer channels and shows the progress in the snapshot', async () => {
    const { session, peer } = await live();
    expect(session.transferUpload('image', src(40_000))).toBe(true);
    expect(peer.last()).toMatchObject({ type: 'transfer.send', kind: 'image', size: 40_000 });
    const id = peer.last().id as string;
    mac(peer, { type: 'transfer.ready', id });
    await flush();
    expect(peer.chunks.reduce((n, c) => n + c.length, 0)).toBe(40_000);
    expect(peer.types().at(-1)).toBe('transfer.end');
    mac(peer, { type: 'transfer.done', id });
    expect(session.getSnapshot().transfer).toMatchObject({ direction: 'up', status: 'done' });
  });

  it('downloads: the Mac streams chunks to the sink and the phone says done', async () => {
    const { session, peer } = await live();
    const written: number[] = [];
    const sink = { write: (c: Uint8Array) => void written.push(c.length), finish: vi.fn(), abort: vi.fn() };
    expect(session.transferDownload('file', async () => sink)).toBe(true);
    expect(peer.last()).toEqual({ type: 'transfer.pull', kind: 'file' });
    mac(peer, { type: 'transfer.offer', id: 'm1', kind: 'file', size: 30, name: 'a.txt' });
    await flush();
    expect(peer.last()).toEqual({ type: 'transfer.ready', id: 'm1' });
    peer.events.onTransferData?.(new Uint8Array(30));
    mac(peer, { type: 'transfer.end', id: 'm1', bytes: 30 });
    await flush();
    expect(written).toEqual([30]);
    expect(sink.finish).toHaveBeenCalled();
    expect(peer.last()).toEqual({ type: 'transfer.done', id: 'm1' });
    expect(session.getSnapshot().transfer).toMatchObject({ direction: 'down', status: 'done' });
  });

  it('a view-only session cannot start a transfer (and a given source is closed)', async () => {
    const { session, peer } = await live('view');
    const source = src(10);
    expect(session.transferUpload('image', source)).toBe(false);
    expect(source.close).toHaveBeenCalled();
    expect(session.transferDownload('image', async () => ({ write() {}, finish() {}, abort() {} }))).toBe(false);
    expect(peer.control).toEqual([]);
  });

  it('a lost link fails the transfer in flight', async () => {
    const { session, peer } = await live();
    session.transferUpload('file', src(100));
    peer.events.onState('failed');
    expect(session.getSnapshot().transfer).toMatchObject({ status: 'failed', reason: 'link' });
  });

  it('a Mac with no usable transfer channel says no_channel and the slot is free again', async () => {
    const { session, peer } = await live();
    session.transferUpload('image', src(10));
    mac(peer, { type: 'transfer.refused', id: peer.last().id, reason: 'no_channel' });
    expect(session.getSnapshot().transfer).toMatchObject({ status: 'failed', reason: 'no_channel' });
    expect(session.transferUpload('image', src(10))).toBe(true);
  });
});
