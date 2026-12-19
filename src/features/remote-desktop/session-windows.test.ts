import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { rdAnswerSchema } from '@/contracts/host-v3';
import { RdSession, type PeerEvents, type RdPeer } from './session';

const fixture = (name: string) => readFileSync(join(import.meta.dirname, '..', '..', 'contracts', '__fixtures__', 'v3', name), 'utf8');
const answer = rdAnswerSchema.parse(JSON.parse(fixture('remote-desktop-answer.json')));
const idleAnswer = { ...answer, state: { ...answer.state, target: 'none' as const } };
const windowState = fixture('remote-desktop-ctl-session-state-window.json');
const frame = (name: string) => fixture(`remote-desktop-ctl-${name}.json`);

class FakePeer implements RdPeer {
  control: string[] = [];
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
  close() {}
  sent() {
    return this.control.map((t) => JSON.parse(t) as { type: string; [k: string]: unknown });
  }
}

async function rig(mode: 'full' | 'view' = 'full') {
  const peers: FakePeer[] = [];
  const offers: Record<string, unknown>[] = [];
  const session = new RdSession({
    host: { remoteDesktopSession: async (o: never) => (offers.push(o), { ...idleAnswer, state: { ...idleAnswer.state, mode } }) } as never,
    createPeer: (_ice, events) => {
      const p = new FakePeer(events);
      peers.push(p);
      return p;
    },
  });
  await session.start({ mode, idle: true });
  const peer = peers[0]!;
  peer.events.onControlOpen();
  peer.control.length = 0;
  return { session, peer, peers, offers, mac: (raw: string) => peer.events.onControlText(raw) };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('window mode', () => {
  it('opens idle: the offer says so and the state names no target yet', async () => {
    const r = await rig();
    expect(r.offers[0]).toMatchObject({ idle: true });
    expect(r.session.getSnapshot().state?.target).toBe('none');
  });

  it('keeps the Mac’s lists, icons and thumbnails and sends one request per icon and row', async () => {
    const r = await rig();
    r.session.refreshCatalog();
    r.session.requestIcon('com.apple.Notes');
    r.session.requestIcon('com.apple.Notes');
    r.session.requestThumb('4210');
    r.session.requestThumb('4210');
    expect(r.peer.sent().map((m) => m.type)).toEqual(['windows.list', 'apps.list', 'app.icon.get', 'window.thumb.get']);
    r.mac(frame('windows-snapshot'));
    r.mac(frame('apps-snapshot'));
    r.mac(frame('app-icon'));
    r.mac(frame('window-thumb'));
    const w = r.session.getSnapshot().windows;
    expect(w.windows?.map((x) => x.id)).toEqual(['4210', '4211']);
    expect(w.apps?.map((x) => x.name)).toEqual(['Notes', 'Maps']);
    expect(w.icons['com.apple.Notes']).toBeTruthy();
    expect(w.thumbs['4210']).toBeTruthy();
  });

  it('skips notifying subscribers when repeated windows or apps snapshots are unchanged', async () => {
    const r = await rig();
    r.mac(frame('windows-snapshot'));
    r.mac(frame('apps-snapshot'));
    let emits = 0;
    const unsub = r.session.subscribe(() => { emits++; });
    r.mac(frame('windows-snapshot'));
    r.mac(frame('apps-snapshot'));
    unsub();
    expect(emits).toBe(0);
  });

  it('drops a thumbnail when its row scrolls away, and ignores one that arrives afterwards', async () => {
    const r = await rig();
    r.session.requestThumb('4210');
    r.mac(frame('window-thumb'));
    r.session.forgetThumb('4210');
    expect(r.session.getSnapshot().windows.thumbs['4210']).toBeUndefined();
    r.mac(frame('window-thumb'));
    expect(r.session.getSnapshot().windows.thumbs['4210']).toBeUndefined();
  });

  it('keeps no more than a screenful of thumbnails with O(1) LRU eviction', async () => {
    const r = await rig();
    for (let i = 0; i < 40; i++) {
      r.session.requestThumb(`w${i}`);
      r.mac(JSON.stringify({ type: 'window.thumb', windowId: `w${i}`, jpeg: 'AA==' }));
    }
    expect(Object.keys(r.session.getSnapshot().windows.thumbs).length).toBeLessThanOrEqual(24);
    expect(r.session.getSnapshot().windows.thumbs['w39']).toBeDefined();
    expect(r.session.getSnapshot().windows.thumbs['w0']).toBeUndefined();
  });

  it('supports SWR cancelThumb (keeps cached JPEG, skips refetch while fresh, refreshes when stale) and per-key subscriptions', async () => {
    const r = await rig();
    let thumbEmits = 0;
    let otherEmits = 0;
    const unsub1 = r.session.subscribeThumb('4210', () => { thumbEmits++; });
    const unsub2 = r.session.subscribeThumb('9999', () => { otherEmits++; });

    r.session.requestThumb('4210', 320);
    expect(r.peer.sent().at(-1)).toMatchObject({ type: 'window.thumb.get', windowId: '4210', maxWidth: 320 });
    r.mac(frame('window-thumb'));
    expect(thumbEmits).toBe(1);
    expect(otherEmits).toBe(0);

    // Unmounting cancels only in-flight tracking; cached JPEG stays for 0ms scroll-back.
    r.session.cancelThumb('4210');
    expect(r.session.getThumb('4210')).toBeTruthy();

    const thumbGets = () => r.peer.sent().filter((m) => m.type === 'window.thumb.get');
    // Re-mounting while fresh (< 8s) does not send another wire request.
    const sentBefore = thumbGets().length;
    r.session.requestThumb('4210', 320);
    expect(thumbGets().length).toBe(sentBefore);

    // After staleness window (>= 8s), re-mounting triggers a background refresh while keeping cached JPEG visible.
    vi.advanceTimersByTime(8_500);
    r.session.requestThumb('4210', 320);
    expect(thumbGets().length).toBe(sentBefore + 1);
    expect(r.session.getThumb('4210')).toBeTruthy();

    unsub1();
    unsub2();
  });

  it('shows a launch while the Mac works, the reason when it fails, and clears both when a window appears', async () => {
    const r = await rig();
    r.session.openApp('com.apple.Maps');
    expect(r.peer.sent()[0]).toMatchObject({ type: 'app.open', bundleId: 'com.apple.Maps' });
    r.mac(frame('app-opening'));
    expect(r.session.getSnapshot().windows.opening).toBe('com.apple.Maps');
    r.mac(frame('app-open-failed'));
    expect(r.session.getSnapshot().windows).toMatchObject({ opening: null, openFailed: { bundleId: 'com.apple.Maps', reason: 'no_window' } });
    r.mac(frame('app-opening'));
    r.mac(windowState);
    expect(r.session.getSnapshot().windows).toMatchObject({ opening: null, openFailed: null });
    expect(r.session.getSnapshot().state).toMatchObject({ target: 'window', window: { id: '4210' } });
  });

  it('a window that left is reported and not shown again after a reconnect', async () => {
    const r = await rig();
    r.mac(windowState);
    r.mac(frame('window-gone'));
    expect(r.session.getSnapshot().windows.gone).toMatchObject({ windowId: '4210', reason: 'app_quit' });
    r.mac(frame('session-state-idle'));
    expect(r.session.getSnapshot().state?.target).toBe('none');
    r.peer.events.onState('failed');
    await vi.advanceTimersByTimeAsync(1);
    const next = r.peers.at(-1)!;
    next.events.onControlOpen();
    expect(next.sent().some((m) => m.type === 'target.select')).toBe(false);
  });

  it('a view-only session may look around but never opens an app', async () => {
    const r = await rig('view');
    r.session.refreshCatalog();
    r.session.selectWindow('4210');
    r.session.openApp('com.apple.Notes');
    r.session.send.targetActivate();
    expect(r.peer.sent().map((m) => m.type)).toEqual(['windows.list', 'apps.list', 'target.select']);
  });

  it('a view-only session may still ask for the zoomed-in block (it is a view, not input)', async () => {
    const r = await rig('view');
    r.session.send.regionSet({ x: 0.2, y: 0.2, w: 0.4, h: 0.4 });
    r.session.send.regionSet(null);
    r.session.send.nativeSet();
    expect(r.peer.sent().map((m) => m.type)).toEqual(['view.region', 'view.region', 'view.region']);
    expect(r.peer.sent().at(-1)).toMatchObject({ type: 'view.region', region: null, native: true });
  });

  it('after a lost link the new (idle) link shows the same window again', async () => {
    const r = await rig();
    r.mac(windowState);
    r.peer.events.onState('failed'); // the link dies: reconnecting
    await vi.advanceTimersByTimeAsync(1);
    expect(r.session.getSnapshot().reconnecting).not.toBeNull();
    const next = r.peers.at(-1)!;
    expect(r.offers.at(-1)).toMatchObject({ idle: true });
    next.events.onControlOpen();
    expect(next.sent().find((m) => m.type === 'target.select')).toMatchObject({ kind: 'window', id: '4210' });
  });

  it('going back to the desktop picks the display the Mac last showed', async () => {
    const r = await rig();
    r.session.selectDesktop();
    expect(r.peer.sent()[0]).toMatchObject({ type: 'target.select', kind: 'display', id: '1' });
  });
});
