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


const zoomed = frame('session-state-zoomed'); // window 4210, clamped, zoom 2

describe('app text zoom', () => {
  const zooms = (r: Awaited<ReturnType<typeof rig>>) => r.peer.sent().filter((m) => m.type === 'window.zoom');

  it('the Mac\'s state carries the steps, and the phone presses one step in a chosen direction', async () => {
    const r = await rig();
    r.mac(zoomed);
    expect(r.session.getSnapshot().state?.zoom).toBe(2);
    r.session.zoom('in');
    r.session.zoom('out');
    expect(zooms(r)).toEqual([{ type: 'window.zoom', dir: 'in' }, { type: 'window.zoom', dir: 'out' }]);
  });

  it('presses nothing in a view-only session or while a display is shown', async () => {
    const view = await rig('view');
    view.mac(JSON.stringify({ ...JSON.parse(windowState), mode: 'view' }));
    view.session.zoom('in');
    expect(zooms(view)).toHaveLength(0);

    const display = await rig();
    display.mac(displayState);
    display.session.zoom('in');
    expect(zooms(display)).toHaveLength(0);
  });

  it('an app with no item to press says so once and drops the buttons for that window only', async () => {
    const r = await rig();
    r.mac(windowState);
    r.session.zoom('in');
    r.mac(frame('error-menu-item')); // the Mac's answer to the press
    const snap = r.session.getSnapshot();
    expect(snap.zoomUnavailable).toBe('4210');
    expect(snap.notice).toMatch(/no text zoom/);
    expect(snap.menu.unavailable).toBe(false); // the Menu button is untouched
    r.mac(otherWindow);
    expect(r.session.getSnapshot().zoomUnavailable).toBe('4210'); // the UI compares it with the shown window's id
  });

  it('an older Mac that does not know window.zoom (bad_request) is taken the same way', async () => {
    const r = await rig();
    r.mac(windowState);
    r.session.zoom('in');
    r.mac(JSON.stringify({ type: 'error', code: 'bad_request' }));
    expect(r.session.getSnapshot().zoomUnavailable).toBe('4210');
  });

  it('a menu refusal that is not an answer to a zoom press still reloads the menu', async () => {
    const r = await rig();
    r.mac(windowState);
    r.peer.control.length = 0;
    r.mac(frame('error-menu-item'));
    expect(r.session.getSnapshot().zoomUnavailable).toBeNull();
    expect(r.peer.menuAsks()).toHaveLength(1);
  });

  it('a state from the Mac settles the press: a later refusal is not read as a zoom answer', async () => {
    const r = await rig();
    r.mac(windowState);
    r.session.zoom('in');
    r.mac(zoomed);
    r.mac(frame('error-menu-item'));
    expect(r.session.getSnapshot().zoomUnavailable).toBeNull();
  });
});
