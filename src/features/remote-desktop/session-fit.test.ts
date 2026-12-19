import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { rdAnswerSchema, type RdViewport } from '@/contracts/host-v3';
import { FIT_DEBOUNCE_MS, FIT_GRACE_MS, FIT_OFF_WAIT_MS, RdSession, type PeerEvents, type RdPeer } from './session';

const fixture = (name: string) => readFileSync(join(import.meta.dirname, '..', '..', 'contracts', '__fixtures__', 'v3', name), 'utf8');
const frame = (name: string) => fixture(`remote-desktop-ctl-${name}.json`);
const answer = rdAnswerSchema.parse(JSON.parse(fixture('remote-desktop-answer.json')));
const idleAnswer = { ...answer, state: { ...answer.state, target: 'none' as const } };
const windowState = frame('session-state-window');
const fittedState = frame('session-state-fitted');
const otherWindow = JSON.stringify({ ...JSON.parse(windowState), window: { id: '4211', app: 'Safari', onScreen: true } });

const portrait: RdViewport = { w: 390, h: 844, scale: 3, insets: { top: 47, bottom: 34, left: 0, right: 0 } };
const landscape: RdViewport = { w: 844, h: 390, scale: 3, insets: { top: 0, bottom: 21, left: 47, right: 47 } };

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
  fits() {
    return this.sent().filter((m) => m.type === 'window.fit' || m.type === 'window.fit.off');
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
  return { session, peer, peers, mac: (raw: string) => peer.events.onControlText(raw) };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('window fit', () => {
  it('fits the chosen window to the phone once, and not again for the same state', async () => {
    const r = await rig();
    r.session.setViewport(portrait);
    expect(r.peer.fits()).toEqual([]); // no window yet
    r.mac(windowState);
    expect(r.peer.fits()).toEqual([{ type: 'window.fit', viewport: portrait, stageWidth: 390 }]);
    r.mac(windowState);
    r.mac(fittedState);
    expect(r.peer.fits()).toHaveLength(1);
  });

  it('a window chosen before the screen was measured is fitted as soon as it is', async () => {
    const r = await rig();
    r.mac(windowState);
    expect(r.peer.fits()).toEqual([]);
    r.session.setViewport(portrait);
    expect(r.peer.fits()).toHaveLength(1);
  });

  it('a rotation re-fits once, after the layout settled for 0.3 s', async () => {
    const r = await rig();
    r.session.setViewport(portrait);
    r.mac(windowState);
    r.mac(fittedState);
    r.peer.control.length = 0;
    r.session.setViewport({ ...landscape, insets: { ...landscape.insets, top: 5 } });
    r.session.setViewport(landscape);
    await vi.advanceTimersByTimeAsync(FIT_DEBOUNCE_MS - 10);
    expect(r.peer.fits()).toEqual([]);
    await vi.advanceTimersByTimeAsync(20);
    expect(r.peer.fits()).toEqual([{ type: 'window.fit', viewport: landscape, stageWidth: 750 }]);
  });

  it('turning the phone back and forth fits for each orientation it settles in, never staying on the old one', async () => {
    const r = await rig();
    r.session.setViewport(portrait);
    r.mac(windowState);
    r.mac(fittedState);
    r.peer.control.length = 0;
    for (const vp of [landscape, portrait, landscape]) {
      r.session.setViewport(vp);
      await vi.advanceTimersByTimeAsync(FIT_DEBOUNCE_MS + 10);
      r.mac(fittedState); // the Mac answers each fit with a state message, which reconciles again
    }
    expect(r.peer.fits().map((m) => (m as unknown as { viewport: RdViewport }).viewport)).toEqual([landscape, portrait, landscape]);
  });

  it('a screen that measures a couple of points differently a moment later is the same fit, a real change is not', async () => {
    const r = await rig();
    r.session.setViewport(portrait);
    r.mac(windowState);
    r.mac(fittedState);
    r.peer.control.length = 0;
    r.session.setViewport({ ...portrait, h: portrait.h + 2 }); // the status bar settling
    await vi.advanceTimersByTimeAsync(FIT_DEBOUNCE_MS + 20);
    expect(r.peer.fits()).toEqual([]);
    r.session.setViewport({ ...portrait, h: portrait.h + 30 }); // a keyboard-sized change is a new fit
    await vi.advanceTimersByTimeAsync(FIT_DEBOUNCE_MS + 20);
    expect(r.peer.fits()).toHaveLength(1);
  });

  it('a Display Size is asked of the Mac with the fit, and choosing another one re-fits at that width', async () => {
    const r = await rig();
    r.session.setViewport(portrait);
    r.mac(windowState);
    r.mac(fittedState);
    r.peer.control.length = 0;
    r.session.setDisplaySize('more');
    expect(r.peer.fits()).toEqual([{ type: 'window.fit', viewport: portrait, stageWidth: 960 }]);
    r.session.setDisplaySize('more');
    r.session.setDisplaySize('larger');
    expect(r.peer.fits().map((m) => m.stageWidth)).toEqual([960, 480]);
  });

  it('a Stage window the app would not narrow asks again once at the width the app accepted', async () => {
    const r = await rig();
    const stage = JSON.parse(fixture('remote-desktop-ctl-session-state-stage.json')) as Record<string, unknown>;
    const narrow = { ...stage, stageWidth: 390 };
    r.session.setViewport(portrait);
    r.mac(JSON.stringify(narrow));
    expect(r.peer.fits()).toEqual([{ type: 'window.fit', viewport: portrait, stageWidth: 390 }]);
    r.mac(JSON.stringify({ ...narrow, clamped: { minW: 501, scale: 0.78 } })); // the app stopped at 501 pt
    expect(r.peer.fits()).toEqual([
      { type: 'window.fit', viewport: portrait, stageWidth: 390 },
      { type: 'window.fit', viewport: portrait, stageWidth: 501 },
    ]);
    r.mac(JSON.stringify({ ...narrow, stageWidth: 501 })); // laid out at what it accepted: no further ask
    expect(r.peer.fits()).toHaveLength(2);
  });

  it('a clamp on a real screen is left to the Mac: no second ask goes out', async () => {
    const r = await rig();
    r.session.setViewport(portrait);
    r.mac(windowState);
    r.peer.control.length = 0;
    r.mac(frame('session-state-clamped')); // fitted, clamped, but not on the Stage (no stageWidth)
    expect(r.peer.fits()).toEqual([]);
  });

  it('choosing another window fits that one', async () => {
    const r = await rig();
    r.session.setViewport(portrait);
    r.mac(windowState);
    r.mac(fittedState);
    r.peer.control.length = 0;
    r.mac(otherWindow);
    expect(r.peer.fits()).toEqual([{ type: 'window.fit', viewport: portrait, stageWidth: 390 }]);
  });

  it('Original gives the window back, and Fit again resizes it', async () => {
    const r = await rig();
    r.session.setViewport(portrait);
    r.mac(windowState);
    r.mac(fittedState);
    r.peer.control.length = 0;
    r.session.setFit(false);
    expect(r.peer.fits()).toEqual([{ type: 'window.fit.off' }]);
    r.mac(frame('window-restored'));
    expect(r.session.getSnapshot().notice).toMatch(/own size/);
    r.mac(windowState); // the Mac's state after the restore
    r.peer.control.length = 0;
    expect(r.peer.fits()).toEqual([]); // Original stays Original
    r.session.setFit(true);
    expect(r.peer.fits()).toEqual([{ type: 'window.fit', viewport: portrait, stageWidth: 390 }]);
  });

  it('Original on a window that is not fitted sends nothing', async () => {
    const r = await rig();
    r.session.setFit(false);
    r.session.setViewport(portrait);
    r.mac(windowState);
    expect(r.peer.fits()).toEqual([]);
  });

  it('a view-only session never moves a window', async () => {
    const r = await rig('view');
    r.session.setViewport(portrait);
    r.mac(JSON.stringify({ ...JSON.parse(windowState), mode: 'view' }));
    expect(r.peer.fits()).toEqual([]);
  });

  it('a window the Mac cannot resize is shown as it is, said once, and not asked again', async () => {
    const r = await rig();
    r.session.setViewport(portrait);
    r.mac(windowState);
    r.mac(frame('error-fit-unavailable'));
    expect(r.session.getSnapshot().fit.blocked).toBe(true);
    expect(r.session.getSnapshot().notice).toMatch(/cannot be resized/);
    r.mac(windowState);
    r.session.setViewport(landscape);
    await vi.advanceTimersByTimeAsync(FIT_DEBOUNCE_MS + 10);
    expect(r.peer.fits()).toHaveLength(1);
    r.mac(otherWindow); // another window may well be resizable
    expect(r.session.getSnapshot().fit.blocked).toBe(false);
    expect(r.peer.fits()).toHaveLength(2);
  });

  it('when the person at the Mac puts the window back, the phone follows and does not fit it again', async () => {
    const r = await rig();
    r.session.setViewport(portrait);
    r.mac(windowState);
    r.mac(fittedState);
    r.peer.control.length = 0;
    r.mac(frame('window-restored'));
    r.mac(windowState);
    expect(r.session.getSnapshot().fit.wanted).toBe(false);
    expect(r.peer.fits()).toEqual([]);
  });

  it('says so when a window was left where the user put it', async () => {
    const r = await rig();
    r.mac(frame('window-restored-skipped'));
    expect(r.session.getSnapshot().notice).toMatch(/moved that window/);
  });

  it('the clamped state is kept for the hint bar', async () => {
    const r = await rig();
    r.mac(frame('session-state-clamped'));
    expect(r.session.getSnapshot().state).toMatchObject({ fitted: true, clamped: { minW: 520, scale: 0.75 } });
  });

  it('after a lost link the same window is fitted again once it is chosen, and the loss is timed from when it began', async () => {
    const r = await rig();
    r.session.setViewport(portrait);
    r.mac(windowState);
    r.mac(fittedState);
    r.peer.events.onState('failed');
    await vi.advanceTimersByTimeAsync(1);
    const lost = r.session.getSnapshot().reconnecting;
    expect(lost).not.toBeNull();
    expect(lost!.since).toBeGreaterThan(0);
    expect(FIT_GRACE_MS).toBe(20_000);
    const next = r.peers.at(-1)!;
    next.events.onControlOpen();
    expect(next.sent().find((m) => m.type === 'target.select')).toMatchObject({ id: '4210' });
    next.events.onControlText(fittedState); // the Mac kept it fitted through the grace
    expect(next.fits()).toEqual([{ type: 'window.fit', viewport: portrait, stageWidth: 390 }]);
  });
});

describe('Original then Fit in quick succession', () => {
  it('holds Fit back until the Mac says the window is back, then fits once and stays Fit', async () => {
    const r = await rig();
    r.session.setViewport(portrait);
    r.mac(windowState);
    r.mac(fittedState);
    r.peer.control.length = 0;
    r.session.setFit(false);
    r.session.setFit(true); // before the Mac has answered
    expect(r.peer.fits()).toEqual([{ type: 'window.fit.off' }]); // not "fit" yet: the Mac would take it for already fitted
    r.mac(frame('window-restored'));
    r.mac(windowState); // the window is back (fitted: false)
    expect(r.peer.fits()).toEqual([{ type: 'window.fit.off' }, { type: 'window.fit', viewport: portrait, stageWidth: 390 }]);
    expect(r.session.getSnapshot().fit.wanted).toBe(true); // our own restore is not the person at the Mac putting it back
  });

  it('a lost answer does not hold Fit back for ever', async () => {
    const r = await rig();
    r.session.setViewport(portrait);
    r.mac(windowState);
    r.mac(fittedState);
    r.peer.control.length = 0;
    r.session.setFit(false);
    r.session.setFit(true);
    await vi.advanceTimersByTimeAsync(FIT_OFF_WAIT_MS + 10);
    expect(r.peer.fits()).toEqual([{ type: 'window.fit.off' }, { type: 'window.fit', viewport: portrait, stageWidth: 390 }]);
  });
});

describe('Offer-merged windowId + viewport + stageWidth on reconnect', () => {
  it('merges windowId, viewport and stageWidth into reconnect Offer and skips redundant target.select/window.fit', async () => {
    const offers: Array<Record<string, unknown>> = [];
    const peers: FakePeer[] = [];
    const fittedObj = JSON.parse(fittedState);
    const { type: _t, ...fittedSessionState } = fittedObj;
    void _t;
    let call = 0;
    const session = new RdSession({
      host: {
        remoteDesktopSession: async (offer: Record<string, unknown>) => {
          offers.push(offer);
          call++;
          if (call === 1) return { ...idleAnswer, state: { ...idleAnswer.state, mode: 'full' as const } };
          return { ...answer, state: { ...answer.state, ...fittedSessionState, mode: 'full' as const } };
        },
      } as never,
      createPeer: (_ice, events) => {
        const p = new FakePeer(events);
        peers.push(p);
        return p;
      },
    });
    await session.start({ mode: 'full', idle: true });
    peers[0]!.events.onControlOpen();
    session.setViewport(portrait);
    peers[0]!.events.onControlText(windowState);
    peers[0]!.events.onControlText(fittedState);
    // Drop link to trigger reconnect
    peers[0]!.events.onState('failed');
    await vi.advanceTimersByTimeAsync(1500);
    expect(offers.length).toBeGreaterThanOrEqual(2);
    const reconnectOffer = offers[1]!;
    expect(reconnectOffer.windowId).toBe(fittedSessionState.window.id);
    expect(reconnectOffer.viewport).toEqual(portrait);
    expect(reconnectOffer.stageWidth).toBe(390);
    // New peer opens control channel: Mac already applied windowId & fitted -> no redundant target.select or window.fit
    const nextPeer = peers[1]!;
    nextPeer.events.onControlOpen();
    expect(nextPeer.sent().filter((m) => m.type === 'target.select')).toEqual([]);
    expect(nextPeer.fits()).toEqual([]);
  });
});
