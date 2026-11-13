import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { rdAnswerSchema } from '@/contracts/host-v3';
import { menuAt } from './menu';
import { RdSession, type PeerEvents, type RdPeer } from './session';

const fixture = (name: string) => readFileSync(join(import.meta.dirname, '..', '..', 'contracts', '__fixtures__', 'v3', name), 'utf8');
const frame = (name: string) => fixture(`remote-desktop-ctl-${name}.json`);
const answer = rdAnswerSchema.parse(JSON.parse(fixture('remote-desktop-answer.json')));
const idleAnswer = { ...answer, state: { ...answer.state, target: 'none' as const } };
const windowState = frame('session-state-window'); // window 4210
const otherWindow = JSON.stringify({ ...JSON.parse(windowState), window: { id: '4211', app: 'Safari', onScreen: true } });
const displayState = frame('session-state');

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
  menuAsks() {
    return this.sent().filter((m) => m.type === 'window.menu.get');
  }
}

async function rig(mode: 'full' | 'view' = 'full') {
  const peers: FakePeer[] = [];
  const session = new RdSession({
    host: { remoteDesktopSession: async () => ({ ...idleAnswer, state: { ...idleAnswer.state, mode } }) } as never,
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
  return { session, peer, mac: (raw: string) => peer.events.onControlText(raw) };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('app menu', () => {
  it('asks for a window\'s menu once, when it is first shown, even without control', async () => {
    for (const mode of ['full', 'view'] as const) {
      const r = await rig(mode);
      r.mac(windowState);
      r.mac(windowState);
      expect(r.peer.menuAsks()).toHaveLength(1);
      expect(r.session.getSnapshot().menu).toEqual({ windowId: '4210', items: null, unavailable: false });
    }
  });

  it('keeps the menu the Mac sent and forgets it when another window is shown', async () => {
    const r = await rig();
    r.mac(windowState);
    r.mac(frame('window-menu'));
    const menu = r.session.getSnapshot().menu;
    expect(menu.items?.[0]?.title).toBe('File');
    expect(menu.items?.[0]?.children?.[0]?.shortcut).toBe('⌘N');
    r.mac(otherWindow);
    expect(r.session.getSnapshot().menu).toEqual({ windowId: '4211', items: null, unavailable: false });
    expect(r.peer.menuAsks()).toHaveLength(2);
    r.mac(frame('window-menu')); // a late answer about the first window is not the second window's menu
    expect(r.session.getSnapshot().menu.items).toBeNull();
  });

  it('an app without a readable menu hides the button quietly', async () => {
    const r = await rig();
    r.mac(windowState);
    r.mac(frame('error-menu-unavailable'));
    expect(r.session.getSnapshot().menu.unavailable).toBe(true);
    expect(r.session.getSnapshot().notice).toBeNull();
  });

  it('a menu error about another window is not this window\'s', async () => {
    const r = await rig();
    r.mac(windowState);
    r.mac(JSON.stringify({ type: 'error', code: 'menu_unavailable', windowId: '9999' }));
    expect(r.session.getSnapshot().menu.unavailable).toBe(false);
    r.mac(JSON.stringify({ type: 'error', code: 'menu_unavailable', windowId: '4210' }));
    expect(r.session.getSnapshot().menu.unavailable).toBe(true);
  });

  it('a refused item says so and reads the menu again', async () => {
    const r = await rig();
    r.mac(windowState);
    r.peer.control.length = 0;
    r.mac(frame('error-menu-item'));
    expect(r.session.getSnapshot().notice).toMatch(/not available/);
    expect(r.peer.menuAsks()).toHaveLength(1);
  });

  it('leaving window mode clears the menu', async () => {
    const r = await rig();
    r.mac(windowState);
    r.mac(frame('window-menu'));
    r.mac(displayState);
    expect(r.session.getSnapshot().menu).toEqual({ windowId: null, items: null, unavailable: false });
  });

  it('pressing sends the index path in full control and nothing in a view-only session', async () => {
    const full = await rig('full');
    full.mac(windowState);
    full.session.pressMenu([0, 2]);
    expect(full.peer.sent().filter((m) => m.type === 'window.menu.invoke')).toEqual([{ type: 'window.menu.invoke', path: [0, 2] }]);
    const view = await rig('view');
    view.mac(JSON.stringify({ ...JSON.parse(windowState), mode: 'view' })); // the fixture's own mode is full control
    expect(view.session.getSnapshot().mode).toBe('view');
    view.session.pressMenu([0, 2]);
    expect(view.peer.sent().filter((m) => m.type === 'window.menu.invoke')).toEqual([]);
  });

  it('a reconnect does not ask for the same window\'s menu again', async () => {
    const r = await rig();
    r.mac(windowState);
    r.mac(windowState);
    expect(r.peer.menuAsks()).toHaveLength(1);
  });
});

describe('menuAt', () => {
  const bar = [
    { title: 'File', enabled: true, children: [{ title: 'New', enabled: true }, { title: '', enabled: false, separator: true }, { title: 'Share', enabled: true, children: [{ title: 'Mail', enabled: true }] }] },
    { title: 'Edit', enabled: true },
  ];
  it('walks indices (separators count) and names the levels', () => {
    expect(menuAt(bar, [])).toEqual({ items: bar, titles: [] });
    expect(menuAt(bar, [0, 2])?.titles).toEqual(['File', 'Share']);
    expect(menuAt(bar, [0, 2])?.items[0]?.title).toBe('Mail');
  });
  it('is null where there is no submenu', () => {
    expect(menuAt(bar, [1])).toBeNull();
    expect(menuAt(bar, [0, 0])).toBeNull();
    expect(menuAt(bar, [5])).toBeNull();
  });
});
