import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  chooseRoute,
  createConnectionManager,
  raceRoutes,
  ACTIVE_DIRECT_WAIT_MS,
  CONFIRM_DIRECT_TIMEOUT_MS,
  CONFIRM_PAUSE_MS,
  DEGRADE_WINDOW_MS,
  FALLBACK_DIRECT_WAIT_MS,
  FLAP_COOLDOWN_MS,
  FLAP_STABLE_MS,
  LAUNCH_DIRECT_PROBE_TIMEOUT_MS,
  LAUNCH_LAN_PROBE_TIMEOUT_MS,
  MIN_GAP_MS,
  NETWORK_DEBOUNCE_MS,
  PROBE_TIMEOUT_MS,
  RELAY_PROBE_TIMEOUT_MS,
  UPGRADE_DIRECT_WAIT_MS,
  UPGRADE_FIRST_MS,
  UPGRADE_LADDER_MS,
  type Decision,
  type DirectAddress,
  type ManagerState,
  type ManagerView,
  type Reason,
  type RouteKind,
} from '@/lib/connection-manager';

const clock = { now: () => Date.now(), setTimer: (fn: () => void, ms: number) => setTimeout(fn, ms), clearTimer: (h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>) };

/** A probe's behaviour: answers after n ms, fails fast, or hangs until the probe timeout. */
type Behaviour = number | 'fail' | 'hang';
const answer = (behaviour: Behaviour, timeoutMs = PROBE_TIMEOUT_MS) =>
  new Promise<void>((resolve, reject) => {
    if (behaviour === 'fail') setTimeout(() => reject(new Error('refused')), 80);
    else if (behaviour === 'hang') setTimeout(() => reject(new Error('timed out')), timeoutMs);
    else setTimeout(resolve, behaviour);
  });

const ADDRESS: DirectAddress = { host: '192.168.1.5', port: 8756 };

function setup(initial: { route?: RouteKind; direct?: Behaviour; relay?: Behaviour; tailcat?: Behaviour; addresses?: DirectAddress[]; hasRelay?: boolean; hasTailcat?: boolean } = {}) {
  const state = { route: initial.route ?? 'relay', direct: initial.direct ?? 20, relay: initial.relay ?? 150, tailcat: initial.tailcat ?? 150 };
  const addresses = initial.addresses ?? [ADDRESS];
  const view = (): ManagerView => ({ id: 'mac', route: state.route, direct: addresses, hasRelay: initial.hasRelay ?? true, hasTailcat: initial.hasTailcat ?? false });
  const applied: { decision: Decision; reason: Reason; from: RouteKind; took: number }[] = [];
  const refreshed: true[] = [];
  let races = 0;
  const timeouts = { relay: 0, tailcat: 0 };
  const manager = createConnectionManager({
    ...clock,
    view,
    probeDirect: (_address, timeoutMs) => {
      races += 1;
      return answer(state.direct, timeoutMs);
    },
    probeRelay: (timeoutMs) => {
      timeouts.relay = timeoutMs;
      return answer(state.relay, timeoutMs);
    },
    probeTailcat: (timeoutMs) => {
      timeouts.tailcat = timeoutMs;
      return answer(state.tailcat, timeoutMs);
    },
    apply: async (_id, decision, context) => {
      applied.push({ decision, ...context });
      const changed = decision.route !== state.route;
      state.route = decision.route;
      return changed;
    },
    refresh: () => refreshed.push(true),
  });
  return { manager, state, applied, refreshed, races: () => races, timeouts };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('chooseRoute', () => {
  it('prefers direct LAN/Tailscale over fallback unless severely degraded beyond ceiling', () => {
    const direct = { address: ADDRESS, rtt: 100 };
    expect(chooseRoute(direct, { rtt: 90 })).toEqual({ route: 'direct', address: ADDRESS });
    // Tailscale DERP jitter (e.g. 260 ms or 900 ms) still beats a warm 90-100 ms relay.
    expect(chooseRoute({ ...direct, rtt: 260 }, { rtt: 90 })).toEqual({ route: 'direct', address: ADDRESS });
    expect(chooseRoute({ ...direct, rtt: 900 }, { rtt: 100 })).toEqual({ route: 'direct', address: ADDRESS });
    // Only a truly broken/stalled direct link (> max(1800 ms, fallback * 4)) yields to fast fallback.
    expect(chooseRoute({ ...direct, rtt: 2_500 }, { rtt: 100 })).toEqual({ route: 'relay' });
  });

  it('takes whichever answered, and nothing when neither did', () => {
    expect(chooseRoute({ address: ADDRESS, rtt: 400 }, null)).toEqual({ route: 'direct', address: ADDRESS });
    expect(chooseRoute(null, { rtt: 400 })).toEqual({ route: 'relay' });
    expect(chooseRoute(null, null)).toBeNull();
  });

  it('decides the fallback by speed: the relay and the tunnel rank only by their answer', () => {
    expect(chooseRoute(null, null, { rtt: 300 })).toEqual({ route: 'tailcat' });
    expect(chooseRoute({ address: ADDRESS, rtt: 90 }, null, { rtt: 300 })).toEqual({ route: 'direct', address: ADDRESS });
    expect(chooseRoute({ address: ADDRESS, rtt: 2_500 }, null, { rtt: 300 })).toEqual({ route: 'tailcat' });
    expect(chooseRoute(null, { rtt: 100 }, { rtt: 250 })).toEqual({ route: 'relay' });
    expect(chooseRoute(null, { rtt: 400 }, { rtt: 250 })).toEqual({ route: 'tailcat' });
    expect(chooseRoute(null, { rtt: 250 }, { rtt: 250 })).toEqual({ route: 'relay' }); // a tie serves the relay
  });
});

describe('raceRoutes', () => {
  const probe = (kind: RouteKind, behaviour: Behaviour) => ({ kind, address: kind === 'direct' ? ADDRESS : undefined, run: () => answer(behaviour) });

  it('settles at once on a quick direct answer, without waiting for the relay', async () => {
    const result = raceRoutes([probe('direct', 30), probe('relay', 400)], clock);
    await vi.advanceTimersByTimeAsync(30);
    const settled = await result;
    expect(settled.direct?.rtt).toBe(30);
    expect(settled.relay).toBeNull();
    expect(settled.took).toBe(30);
  });

  it('holds a relay answer for a short window so a direct one that is a moment behind still wins', async () => {
    const result = raceRoutes([probe('relay', 120), probe('direct', 200)], clock);
    await vi.advanceTimersByTimeAsync(400);
    const settled = await result;
    expect(settled.relay?.rtt).toBe(120);
    expect(settled.direct?.rtt).toBe(200);
    expect(chooseRoute(settled.direct, settled.relay)).toEqual({ route: 'direct', address: ADDRESS });
  });

  it('gives up on a hung direct address after the relay window, not after the probe timeout', async () => {
    const result = raceRoutes([probe('relay', 150), probe('direct', 'hang')], clock);
    await vi.advanceTimersByTimeAsync(150 + FALLBACK_DIRECT_WAIT_MS + 10);
    const settled = await result;
    expect(settled.direct).toBeNull();
    expect(settled.relay?.rtt).toBe(150);
    expect(settled.took).toBeLessThan(1_100);
  });

  it('settles empty when every probe fails', async () => {
    const result = raceRoutes([probe('direct', 'fail'), probe('relay', 'fail')], clock);
    await vi.advanceTimersByTimeAsync(100);
    expect(await result).toMatchObject({ direct: null, relay: null });
  });
});

describe('a network change', () => {
  it('upgrades from the relay to a direct path within a debounce and one quick probe', async () => {
    const t = setup({ route: 'relay', direct: 30, relay: 150 });
    t.manager.signal({ t: 'network' });
    await vi.advanceTimersByTimeAsync(NETWORK_DEBOUNCE_MS - 1);
    expect(t.applied).toHaveLength(0); // still debouncing
    await vi.advanceTimersByTimeAsync(40);
    expect(t.applied).toHaveLength(1);
    expect(t.applied[0]).toMatchObject({ decision: { route: 'direct', address: ADDRESS }, reason: 'network', from: 'relay' });
  });

  it('hands a dead-slow tunnel over to a faster relay', async () => {
    const t = setup({ route: 'tailcat', direct: 'fail', relay: 120, tailcat: 400, hasTailcat: true });
    t.manager.signal({ t: 'network' });
    await vi.advanceTimersByTimeAsync(NETWORK_DEBOUNCE_MS + 600);
    expect(t.applied[0]).toMatchObject({ decision: { route: 'relay' }, reason: 'network', from: 'tailcat' });
  });

  it('hands a slow relay over to a faster tunnel', async () => {
    const t = setup({ route: 'relay', direct: 'fail', relay: 400, tailcat: 120, hasTailcat: true });
    t.manager.signal({ t: 'network' });
    await vi.advanceTimersByTimeAsync(NETWORK_DEBOUNCE_MS + 600);
    expect(t.applied[0]).toMatchObject({ decision: { route: 'tailcat' }, reason: 'network', from: 'relay' });
  });

  it('gives the relay probe the desktop-matched 8 s headroom', async () => {
    const t = setup({ route: 'relay', direct: 'fail', relay: 'fail' });
    t.manager.signal({ t: 'network' });
    await vi.advanceTimersByTimeAsync(NETWORK_DEBOUNCE_MS + 100);
    expect(t.timeouts.relay).toBe(RELAY_PROBE_TIMEOUT_MS);
  });

  it('folds a burst of network events into one race', async () => {
    const t = setup({ route: 'relay', direct: 30 });
    for (let i = 0; i < 5; i += 1) {
      t.manager.signal({ t: 'network' });
      await vi.advanceTimersByTimeAsync(50);
    }
    await vi.advanceTimersByTimeAsync(NETWORK_DEBOUNCE_MS + 100);
    expect(t.races()).toBe(1);
  });

  it('falls back from a dead direct route to the relay after active direct wait + confirm, not the full probe timeout', async () => {
    const t = setup({ route: 'direct', direct: 'hang', relay: 150 });
    t.manager.signal({ t: 'network' });
    await vi.advanceTimersByTimeAsync(NETWORK_DEBOUNCE_MS + 150 + ACTIVE_DIRECT_WAIT_MS + CONFIRM_PAUSE_MS + CONFIRM_DIRECT_TIMEOUT_MS + 100);
    expect(t.applied).toHaveLength(1);
    expect(t.applied[0]).toMatchObject({ decision: { route: 'relay' }, reason: 'network', from: 'direct' });
    expect(t.applied[0]!.took).toBeLessThan(PROBE_TIMEOUT_MS);
  });

  it('rebuilds the sockets when the route stays the same', async () => {
    const t = setup({ route: 'relay', direct: 'fail', relay: 100 });
    t.manager.signal({ t: 'network' });
    await vi.advanceTimersByTimeAsync(NETWORK_DEBOUNCE_MS + 600);
    expect(t.applied[0]).toMatchObject({ decision: { route: 'relay' } });
    expect(t.refreshed).toEqual([true]);
  });

  it('rebuilds on any trouble that leaves the route unchanged, not only on a network change', async () => {
    // A silent events socket (`failure`) or a returning app is exactly how a half-open P2P channel shows up; the provider leaves P2P on every refresh.
    const failure = setup({ route: 'relay', direct: 'fail', relay: 100 });
    failure.manager.signal({ t: 'failure' });
    await vi.advanceTimersByTimeAsync(MIN_GAP_MS + 600);
    expect(failure.refreshed).toEqual([true]);

    const foreground = setup({ route: 'relay', direct: 'fail', relay: 100 });
    foreground.manager.signal({ t: 'background' });
    await vi.advanceTimersByTimeAsync(6_000);
    foreground.manager.signal({ t: 'foreground' });
    await vi.advanceTimersByTimeAsync(600);
    expect(foreground.refreshed).toEqual([true]);
  });

  it('does not refresh when the route changed (the client is rebuilt by the new connection)', async () => {
    const t = setup({ route: 'relay', direct: 20 });
    t.manager.signal({ t: 'network' });
    await vi.advanceTimersByTimeAsync(NETWORK_DEBOUNCE_MS + 100);
    expect(t.refreshed).toEqual([]);
  });
});

describe('trouble signals', () => {
  it('holds direct on a single failure and only switches to relay after sustained degradation', async () => {
    const t = setup({ route: 'direct', direct: 'fail', relay: 100 });
    for (let i = 0; i < 4; i += 1) t.manager.signal({ t: 'failure' });
    await vi.advanceTimersByTimeAsync(600);
    expect(t.applied).toHaveLength(1);
    expect(t.applied[0]).toMatchObject({ decision: { route: 'direct' }, reason: 'failure' });

    await vi.advanceTimersByTimeAsync(DEGRADE_WINDOW_MS + 1_000);
    expect(t.applied.at(-1)).toMatchObject({ decision: { route: 'relay' }, reason: 'degrade' });
  });

  it('spaces two failure-driven races by the minimum gap instead of dropping the second', async () => {
    const t = setup({ route: 'relay', direct: 'fail', relay: 100 });
    t.manager.signal({ t: 'failure' });
    await vi.advanceTimersByTimeAsync(300); // first race done at ~100 ms
    expect(t.applied).toHaveLength(1);
    t.manager.signal({ t: 'failure' });
    await vi.advanceTimersByTimeAsync(300);
    expect(t.applied).toHaveLength(1); // held back by the gap
    await vi.advanceTimersByTimeAsync(MIN_GAP_MS);
    expect(t.applied).toHaveLength(2);
  });

  it('folds a failure that arrives mid-race into one follow-up race', async () => {
    const t = setup({ route: 'relay', direct: 'fail', relay: 400 });
    t.manager.signal({ t: 'failure' });
    await vi.advanceTimersByTimeAsync(100);
    t.manager.signal({ t: 'failure' });
    t.manager.signal({ t: 'failure' });
    await vi.advanceTimersByTimeAsync(MIN_GAP_MS + 1_500);
    expect(t.applied).toHaveLength(2);
  });
});

describe('nothing answers', () => {
  it('retries quickly at first, then backs off, and stops once something answers', async () => {
    const t = setup({ route: 'relay', direct: 'fail', relay: 'fail' });
    t.manager.signal({ t: 'failure' });
    await vi.advanceTimersByTimeAsync(100); // race 1 fails
    expect(t.races()).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000 + 100); // retry after 1 s
    expect(t.races()).toBe(2);
    await vi.advanceTimersByTimeAsync(2_000 + 100); // then 2 s
    expect(t.races()).toBe(3);
    t.state.relay = 100;
    await vi.advanceTimersByTimeAsync(4_000 + 300); // then 4 s — and now the relay answers
    expect(t.applied.at(-1)).toMatchObject({ decision: { route: 'relay' }, reason: 'retry' });
    const before = t.races();
    await vi.advanceTimersByTimeAsync(9_000);
    expect(t.races()).toBe(before); // settled: no further retry (only the upgrade ladder looks later)
  });

  it('is told by an alive signal to stop retrying', async () => {
    const t = setup({ route: 'relay', direct: 'fail', relay: 'fail' });
    t.manager.signal({ t: 'failure' });
    await vi.advanceTimersByTimeAsync(100);
    t.manager.signal({ t: 'alive' });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(t.races()).toBe(1);
  });
});

describe('looking for a faster path while on the relay', () => {
  it('first looks soon after the app starts on the relay, then on a widening ladder', async () => {
    const t = setup({ route: 'relay', direct: 'fail', relay: 100 });
    t.manager.reset();
    await vi.advanceTimersByTimeAsync(UPGRADE_FIRST_MS - 1);
    expect(t.races()).toBe(0);
    await vi.advanceTimersByTimeAsync(700);
    expect(t.races()).toBe(1);
    await vi.advanceTimersByTimeAsync(UPGRADE_LADDER_MS[0] + 700);
    expect(t.races()).toBe(2);
    await vi.advanceTimersByTimeAsync(UPGRADE_LADDER_MS[1] + 700);
    expect(t.races()).toBe(3);
  });

  it('moves to the direct path on the first win (no second confirming probe) when it is not slower', async () => {
    const t = setup({ route: 'relay', direct: 40, relay: 180 });
    t.manager.reset();
    await vi.advanceTimersByTimeAsync(UPGRADE_FIRST_MS + 200);
    expect(t.applied).toHaveLength(1);
    expect(t.applied[0]).toMatchObject({ decision: { route: 'direct' }, reason: 'upgrade' });
  });

  it('stays on the relay when the direct path answers but is severely degraded', async () => {
    const t = setup({ route: 'relay', direct: 2_400, relay: 100 });
    t.manager.reset();
    await vi.advanceTimersByTimeAsync(UPGRADE_FIRST_MS + UPGRADE_DIRECT_WAIT_MS + 200);
    expect(t.applied[0]).toMatchObject({ decision: { route: 'relay' } });
    expect(t.refreshed).toEqual([]); // an upgrade look that changes nothing must not disturb the sockets
  });

  it('does not look while the Mac has no relay or no direct address, and never on a direct route', async () => {
    const direct = setup({ route: 'direct', direct: 20 });
    direct.manager.reset();
    const noAddress = setup({ route: 'relay', addresses: [] });
    noAddress.manager.reset();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(direct.races()).toBe(0);
    expect(noAddress.races()).toBe(0);
  });
});

describe('the app in the background', () => {
  it('pauses the ladders and resumes with a race when it returns after a while', async () => {
    const t = setup({ route: 'relay', direct: 30 });
    t.manager.reset();
    t.manager.signal({ t: 'background' });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(t.races()).toBe(0);
    t.manager.signal({ t: 'foreground' });
    await vi.advanceTimersByTimeAsync(300);
    expect(t.races()).toBe(1);
    expect(t.applied[0]).toMatchObject({ reason: 'foreground' });
  });

  it('ignores a quick glance away (under five seconds)', async () => {
    const t = setup({ route: 'direct', direct: 30 });
    t.manager.signal({ t: 'background' });
    await vi.advanceTimersByTimeAsync(2_000);
    t.manager.signal({ t: 'foreground' });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(t.races()).toBe(0);
  });

  it('still reacts to a network change while backgrounded, but never retries there', async () => {
    const t = setup({ route: 'relay', direct: 'fail', relay: 'fail' });
    t.manager.signal({ t: 'background' });
    t.manager.signal({ t: 'network' });
    await vi.advanceTimersByTimeAsync(NETWORK_DEBOUNCE_MS + 200);
    expect(t.races()).toBe(1);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(t.races()).toBe(1);
  });
});

describe('dispose', () => {
  it('stops everything', async () => {
    const t = setup({ route: 'relay', direct: 30 });
    t.manager.reset();
    t.manager.dispose();
    t.manager.signal({ t: 'network' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.races()).toBe(0);
  });
});

describe('multi-direct and anti-flapping', () => {
  const LAN: DirectAddress = { host: '192.168.1.5', port: 7788 };
  const TS: DirectAddress = { host: '100.101.102.103', port: 7788 };

  it('prefers LAN over Tailscale when both answer, even if Tailscale resolved slightly sooner', async () => {
    const result = raceRoutes(
      [
        { kind: 'direct', address: TS, run: () => answer(12) },
        { kind: 'direct', address: LAN, run: () => answer(20) },
        { kind: 'relay', run: () => answer(120) },
      ],
      clock,
      TS.host,
    );
    await vi.advanceTimersByTimeAsync(30);
    const settled = await result;
    expect(settled.direct).toEqual({ address: LAN, rtt: 20 });
  });

  it('falls back quickly to Tailscale when LAN is unreachable', async () => {
    const result = raceRoutes(
      [
        { kind: 'direct', address: TS, run: () => answer(20) },
        { kind: 'direct', address: LAN, run: () => answer('hang') },
      ],
      clock,
    );
    await vi.advanceTimersByTimeAsync(150);
    const settled = await result;
    expect(settled.direct).toEqual({ address: TS, rtt: 20 });
    expect(settled.took).toBeLessThan(150);
  });

  it('does not ping-pong between relay and tailcat during upgrade jitter or active P2P', async () => {
    let p2pActive = false;
    const state = { route: 'relay' as RouteKind, relay: 110 as Behaviour, tailcat: 95 as Behaviour };
    const applied: Decision[] = [];
    const manager = createConnectionManager({
      ...clock,
      view: () => ({ id: 'mac', route: state.route, direct: [LAN], hasRelay: true, hasTailcat: true, p2pActive }),
      probeDirect: () => answer('fail'),
      probeRelay: () => answer(state.relay),
      probeTailcat: () => answer(state.tailcat),
      apply: async (_id, d) => {
        applied.push(d);
        const changed = d.route !== state.route;
        state.route = d.route;
        return changed;
      },
      refresh: () => undefined,
    });
    manager.reset();
    await vi.advanceTimersByTimeAsync(UPGRADE_FIRST_MS + 400);
    // Small jitter (95ms vs 110ms) must stay on relay, not ping-pong to tailcat.
    expect(applied[0]).toEqual({ route: 'relay' });
    expect(state.route).toBe('relay');

    // Even a large RTT difference does not flip sideways while P2P overlay is live.
    p2pActive = true;
    state.relay = 500;
    state.tailcat = 30;
    await vi.advanceTimersByTimeAsync(15_000 + 800);
    expect(applied[1]).toEqual({ route: 'relay' });
    expect(state.route).toBe('relay');

    // Without P2P, if current fallback is dead/timed out, upgrade fails over to the working fallback.
    p2pActive = false;
    state.relay = 'fail';
    state.tailcat = 40;
    await vi.advanceTimersByTimeAsync(30_000 + 800);
    expect(applied[2]).toEqual({ route: 'tailcat' });
    expect(state.route).toBe('tailcat');
    manager.dispose();
  });

  it('upgrades from Tailscale direct to LAN when LAN becomes reachable', async () => {
    const state = { route: 'direct' as RouteKind, current: TS, lan: 'fail' as Behaviour, ts: 25 as Behaviour };
    const applied: Decision[] = [];
    const manager = createConnectionManager({
      ...clock,
      view: () => ({
        id: 'mac',
        route: state.route,
        direct: state.current === TS ? [TS, LAN] : [LAN, TS],
        hasRelay: true,
        hasTailcat: false,
      }),
      probeDirect: (addr) => answer(addr.host === LAN.host ? state.lan : state.ts),
      probeRelay: () => answer(200),
      probeTailcat: () => answer('fail'),
      apply: async (_id, d) => {
        applied.push(d);
        if (d.route === 'direct') state.current = d.address;
        return true;
      },
      refresh: () => undefined,
    });
    manager.reset();
    await vi.advanceTimersByTimeAsync(UPGRADE_FIRST_MS + 150);
    expect(state.current).toEqual(TS);

    // Home Wi-Fi returns: next upgrade picks LAN and stops probing.
    state.lan = 10;
    await vi.advanceTimersByTimeAsync(UPGRADE_LADDER_MS[0] + 150);
    expect(state.current).toEqual(LAN);
    const countAfterLan = applied.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(applied.length).toBe(countAfterLan);
    manager.dispose();
  });

  it('never downgrades healthy Tailscale (e.g. 260-900 ms DERP) to faster warm Relay on failure or foreground', async () => {
    const state = { route: 'direct' as RouteKind, ts: 280 as Behaviour, relay: 90 as Behaviour, tailcat: 100 as Behaviour };
    const applied: { decision: Decision; reason: Reason }[] = [];
    const manager = createConnectionManager({
      ...clock,
      view: () => ({ id: 'mac', route: state.route, direct: [TS], hasRelay: true, hasTailcat: true }),
      probeDirect: () => answer(state.ts),
      probeRelay: () => answer(state.relay),
      probeTailcat: () => answer(state.tailcat),
      apply: async (_id, d, ctx) => {
        applied.push({ decision: d, reason: ctx.reason });
        const changed = d.route !== state.route;
        state.route = d.route;
        return changed;
      },
      refresh: () => undefined,
    });

    manager.signal({ t: 'failure' });
    await vi.advanceTimersByTimeAsync(MIN_GAP_MS + 1_000);
    expect(state.route).toBe('direct');
    expect(applied.at(-1)?.decision).toEqual({ route: 'direct', address: TS });

    manager.signal({ t: 'background' });
    await vi.advanceTimersByTimeAsync(6_000);
    manager.signal({ t: 'foreground' });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(state.route).toBe('direct');
    expect(applied.at(-1)).toMatchObject({ decision: { route: 'direct', address: TS }, reason: 'foreground' });
    manager.dispose();
  });

  it('gives active Tailscale up to ACTIVE_DIRECT_WAIT_MS and confirms once before downgrading on transient failure', async () => {
    let directCalls = 0;
    let resets = 0;
    let directSucceedsOnSecondTry = true;
    const state = { route: 'direct' as RouteKind };
    const applied: Decision[] = [];
    const refreshed: true[] = [];
    const manager = createConnectionManager({
      ...clock,
      view: () => ({ id: 'mac', route: state.route, direct: [TS], hasRelay: true, hasTailcat: false }),
      probeDirect: () => {
        directCalls += 1;
        // 1st probe times out / fails, confirm retry after pool eviction succeeds in 120 ms
        if (directSucceedsOnSecondTry && directCalls === 1) return answer('fail');
        if (directSucceedsOnSecondTry && directCalls >= 2) return answer(120);
        return answer('fail');
      },
      probeRelay: () => answer(90),
      probeTailcat: () => answer('fail'),
      resetDirectConnections: () => {
        resets += 1;
      },
      apply: async (_id, d) => {
        applied.push(d);
        const changed = d.route !== state.route;
        state.route = d.route;
        return changed;
      },
      refresh: () => refreshed.push(true),
    });

    manager.signal({ t: 'failure' });
    await vi.advanceTimersByTimeAsync(MIN_GAP_MS + CONFIRM_PAUSE_MS + 600);
    expect(directCalls).toBe(2);
    expect(resets).toBe(1);
    expect(state.route).toBe('direct');
    expect(refreshed).toEqual([true]);

    // When Tailscale stays genuinely dead across the degradation window, failover cleanly moves to relay.
    directSucceedsOnSecondTry = false;
    manager.signal({ t: 'failure' });
    await vi.advanceTimersByTimeAsync(MIN_GAP_MS + DEGRADE_WINDOW_MS + CONFIRM_PAUSE_MS + 1_000);
    expect(state.route).toBe('relay');
    expect(applied.at(-1)).toEqual({ route: 'relay' });
    manager.dispose();
  });

  it('never probes Relay or Tailcat during background LAN upgrade check while already on Tailscale', async () => {
    let relayCalls = 0;
    let tailcatCalls = 0;
    const manager = createConnectionManager({
      ...clock,
      view: () => ({ id: 'mac', route: 'direct', direct: [TS, LAN], hasRelay: true, hasTailcat: true }),
      probeDirect: (addr) => answer(addr.host === LAN.host ? 'fail' : 40),
      probeRelay: () => {
        relayCalls += 1;
        return answer(50);
      },
      probeTailcat: () => {
        tailcatCalls += 1;
        return answer(50);
      },
      apply: async () => false,
      refresh: () => undefined,
    });
    manager.reset();
    await vi.advanceTimersByTimeAsync(UPGRADE_FIRST_MS + UPGRADE_LADDER_MS[0] + 500);
    expect(relayCalls).toBe(0);
    expect(tailcatCalls).toBe(0);
    manager.dispose();
  });

  it('keeps relay vs tailcat sticky across failure and foreground races', async () => {
    const state = { route: 'relay' as RouteKind, relay: 110 as Behaviour, tailcat: 95 as Behaviour };
    const applied: Decision[] = [];
    const manager = createConnectionManager({
      ...clock,
      view: () => ({ id: 'mac', route: state.route, direct: [LAN], hasRelay: true, hasTailcat: true }),
      probeDirect: () => answer('fail'),
      probeRelay: () => answer(state.relay),
      probeTailcat: () => answer(state.tailcat),
      apply: async (_id, d) => {
        applied.push(d);
        const changed = d.route !== state.route;
        state.route = d.route;
        return changed;
      },
      refresh: () => undefined,
    });
    manager.signal({ t: 'foreground' });
    manager.signal({ t: 'background' });
    await vi.advanceTimersByTimeAsync(6_000);
    manager.signal({ t: 'foreground' });
    await vi.advanceTimersByTimeAsync(500);
    expect(applied.at(-1)).toEqual({ route: 'relay' });
    expect(state.route).toBe('relay');

    manager.signal({ t: 'failure' });
    await vi.advanceTimersByTimeAsync(MIN_GAP_MS + 500);
    expect(applied.at(-1)).toEqual({ route: 'relay' });
    expect(state.route).toBe('relay');
    manager.dispose();
  });

  it('dampens rapid flapping onto an unstable direct address and clears on network switch', async () => {
    const state = { route: 'relay' as RouteKind, ts: 40 as Behaviour, tsCalls: 0 };
    const manager = createConnectionManager({
      ...clock,
      view: () => ({ id: 'mac', route: state.route, direct: [TS], hasRelay: true, hasTailcat: false }),
      probeDirect: () => {
        state.tsCalls += 1;
        return answer(state.ts);
      },
      probeRelay: () => answer(100),
      probeTailcat: () => answer('fail'),
      apply: async (_id, d) => {
        const changed = d.route !== state.route;
        state.route = d.route;
        return changed;
      },
      refresh: () => undefined,
    });

    // Promote from relay → Tailscale via first upgrade check.
    manager.reset();
    await vi.advanceTimersByTimeAsync(UPGRADE_FIRST_MS + 200);
    expect(state.route).toBe('direct');

    // Drops quickly (< FLAP_STABLE_MS) within 10 s: stays on direct until DEGRADE_WINDOW_MS elapses, then records bounce and starts cooldown.
    await vi.advanceTimersByTimeAsync(10_000);
    state.ts = 'fail';
    manager.signal({ t: 'failure' });
    await vi.advanceTimersByTimeAsync(MIN_GAP_MS + DEGRADE_WINDOW_MS + CONFIRM_PAUSE_MS + 1_000);
    expect(state.route).toBe('relay');

    // Immediately make TS respond again: upgrade at 10 s must respect cooldown and NOT promote yet.
    state.ts = 40;
    const callsDuringCooldown = state.tsCalls;
    await vi.advanceTimersByTimeAsync(UPGRADE_LADDER_MS[0] + 200);
    expect(state.route).toBe('relay');
    expect(state.tsCalls).toBe(callsDuringCooldown); // skipped while in holdUntil

    // After cooldown expires (next upgrade step 15 s later, total > 15 s cooldown), confirm probe promotes it cleanly.
    await vi.advanceTimersByTimeAsync(UPGRADE_LADDER_MS[1] + CONFIRM_PAUSE_MS + 300);
    expect(state.route).toBe('direct');

    // Staying healthy >= FLAP_STABLE_MS wipes bounce history; or signal('network') clears it immediately.
    expect(FLAP_COOLDOWN_MS[0]).toBe(15_000);
    expect(ACTIVE_DIRECT_WAIT_MS).toBeGreaterThan(FALLBACK_DIRECT_WAIT_MS);
    expect(UPGRADE_DIRECT_WAIT_MS).toBeGreaterThan(ACTIVE_DIRECT_WAIT_MS);
    await vi.advanceTimersByTimeAsync(FLAP_STABLE_MS);
    manager.signal({ t: 'alive' });
    manager.dispose();
  });

  it('ignores a single slow direct spike and only switches when direct stays degraded across DEGRADE_WINDOW_MS', async () => {
    const state = { route: 'direct' as RouteKind, lan: 2_200 as Behaviour, relay: 90 as Behaviour };
    const refreshed: true[] = [];
    const manager = createConnectionManager({
      ...clock,
      view: () => ({ id: 'mac', route: state.route, direct: [LAN], hasRelay: true, hasTailcat: false }),
      probeDirect: (_addr, timeoutMs) => answer(typeof state.lan === 'number' && state.lan > timeoutMs ? 'hang' : state.lan, timeoutMs),
      probeRelay: () => answer(state.relay),
      probeTailcat: () => answer('fail'),
      apply: async (_id, d) => {
        const changed = d.route !== state.route;
        state.route = d.route;
        return changed;
      },
      refresh: () => refreshed.push(true),
    });

    // A single slow direct response (> DIRECT_USABLE_MS) does NOT switch to relay and does NOT tear down sockets.
    manager.signal({ t: 'foreground' });
    manager.signal({ t: 'background' });
    await vi.advanceTimersByTimeAsync(6_000);
    manager.signal({ t: 'foreground' });
    await vi.advanceTimersByTimeAsync(2_500);
    expect(state.route).toBe('direct');
    expect(refreshed).toEqual([]);

    // If LAN recovers before DEGRADE_WINDOW_MS completes, stay on direct.
    state.lan = 20;
    await vi.advanceTimersByTimeAsync(DEGRADE_WINDOW_MS);
    expect(state.route).toBe('direct');

    // If LAN stays persistently slow across the entire DEGRADE_WINDOW_MS, switch to the verified faster relay.
    state.lan = 2_200;
    manager.signal({ t: 'failure' });
    await vi.advanceTimersByTimeAsync(MIN_GAP_MS + 3_500);
    expect(state.route).toBe('direct');
    await vi.advanceTimersByTimeAsync(DEGRADE_WINDOW_MS + 6_000);
    expect(state.route).toBe('relay');
    manager.dispose();
  });

  it('emits connecting state and RTT/jitter telemetry without flashing connecting on background upgrades', async () => {
    const states: ManagerState[] = [];
    const manager = createConnectionManager({
      ...clock,
      view: () => ({ id: 'mac', route: 'direct', direct: [LAN], hasRelay: true, hasTailcat: false }),
      probeDirect: () => answer(20),
      probeRelay: () => answer(120),
      probeTailcat: () => answer('fail'),
      apply: async () => false,
      refresh: () => undefined,
      onStateChange: (s) => states.push(s),
    });

    const p = manager.launch();
    await vi.advanceTimersByTimeAsync(1);
    expect(states.some((s) => s.connecting)).toBe(true);
    await vi.advanceTimersByTimeAsync(100);
    await p;
    expect(manager.state().connecting).toBe(false);
    expect(manager.state().rttMs).toBe(20);
    expect(manager.state().jitterMs).toBeNull();

    manager.recordRtt(30);
    expect(manager.state().rttMs).toBe(30);
    expect(manager.state().jitterMs).toBe(10);
    manager.dispose();
  });
});

describe('the launch race (the app opens on a Mac)', () => {
  const LAN: DirectAddress = { host: '192.168.1.5', port: 7788 };
  const TS: DirectAddress = { host: '100.101.102.103', port: 7788 };

  function launchSetup(init: { route: RouteKind; lan?: Behaviour; ts?: Behaviour; relay?: Behaviour; addresses?: DirectAddress[] }) {
    const state = { route: init.route };
    const started = Date.now();
    const direct: { who: 'lan' | 'ts'; at: number; timeoutMs: number }[] = [];
    const applied: { decision: Decision; reason: Reason; from: RouteKind; took: number }[] = [];
    const refreshed: true[] = [];
    let relayProbes = 0;
    const manager = createConnectionManager({
      ...clock,
      view: () => ({ id: 'mac', route: state.route, direct: init.addresses ?? [LAN, TS], hasRelay: true, hasTailcat: false }),
      probeDirect: (address, timeoutMs) => {
        const who = address.host === LAN.host ? 'lan' : 'ts';
        direct.push({ who, at: Date.now() - started, timeoutMs });
        return answer(who === 'lan' ? (init.lan ?? 40) : (init.ts ?? 'fail'), timeoutMs);

describe('cellular LAN pruning', () => {
  it('skips RFC1918 LAN probes on cellular so relay settles immediately, while keeping Tailscale reachable', async () => {
    const probed: string[] = [];
    const applied: Decision[] = [];
    const manager = createConnectionManager({
      ...clock,
      view: () => ({
        id: 'mac',
        route: 'direct',
        direct: [
          { host: '192.168.1.5', port: 8756 },
          { host: '100.64.0.9', port: 8756 },
        ],
        hasRelay: true,
        hasTailcat: false,
        phoneNetwork: 'cellular',
      }),
      probeDirect: (addr) => {
        probed.push(addr.host);
        return answer(addr.host === '100.64.0.9' ? 60 : 'hang');
      },
      probeRelay: () => answer(120),
      probeTailcat: () => answer('fail'),
      apply: async (_id, decision) => {
        applied.push(decision);
        return true;
      },
      refresh: () => undefined,
    });
    manager.signal({ t: 'network', network: 'cellular' });
    await vi.advanceTimersByTimeAsync(NETWORK_DEBOUNCE_MS + 200);
    expect(probed).toEqual(['100.64.0.9']);
    expect(applied[0]).toEqual({ route: 'direct', address: { host: '100.64.0.9', port: 8756 } });
    manager.dispose();
  });

  it('does not schedule periodic LAN upgrade polls on cellular when only RFC1918 addresses exist', async () => {
    let directProbes = 0;
    const manager = createConnectionManager({
      ...clock,
      view: () => ({
        id: 'mac',
        route: 'relay',
        direct: [{ host: '192.168.1.5', port: 8756 }],
        hasRelay: true,
        hasTailcat: false,
        phoneNetwork: 'cellular',
      }),
      probeDirect: () => {
        directProbes += 1;
        return answer('hang');
      },
      probeRelay: () => answer(90),
      probeTailcat: () => answer('fail'),
      apply: async () => true,
      refresh: () => undefined,
    });
    manager.signal({ t: 'network', network: 'cellular' });
    await vi.advanceTimersByTimeAsync(NETWORK_DEBOUNCE_MS + UPGRADE_LADDER_MS[0] + 5_000);
    expect(directProbes).toBe(0);
    manager.dispose();
  });

  it('switches off an active LAN route immediately on cellular failure without confirmDirect or 5s degrade hold', async () => {
    let directProbes = 0;
    const applied: Decision[] = [];
    const manager = createConnectionManager({
      ...clock,
      view: () => ({
        id: 'mac',
        route: 'direct',
        direct: [{ host: '192.168.5.110', port: 7788 }],
        hasRelay: true,
        hasTailcat: false,
        phoneNetwork: 'cellular',
      }),
      probeDirect: () => {
        directProbes += 1;
        return answer('hang');
      },
      probeRelay: () => answer(80),
      probeTailcat: () => answer('fail'),
      apply: async (_id, decision) => {
        applied.push(decision);
        return true;
      },
      refresh: () => undefined,
    });
    manager.signal({ t: 'failure' });
    await vi.advanceTimersByTimeAsync(150);
    expect(directProbes).toBe(0);
    expect(applied[0]).toEqual({ route: 'relay' });
    manager.dispose();
  });
});
      },
      probeRelay: (timeoutMs) => {
        relayProbes += 1;
        return answer(init.relay ?? 150, timeoutMs);
      },
      probeTailcat: () => answer('fail'),
      apply: async (_id, decision, context) => {
        applied.push({ decision, ...context });
        const changed = decision.route !== state.route;
        state.route = decision.route;
        return changed;
      },
      refresh: () => refreshed.push(true),
    });
    return { manager, state, direct, applied, refreshed, relayProbes: () => relayProbes };
  }

  it('moves a Mac stored on the relay onto the LAN at once, not after the 3 s upgrade look', async () => {
    const t = launchSetup({ route: 'relay', lan: 40 });
    const settled = t.manager.launch();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.direct).toHaveLength(2); // LAN and Tailscale are asked in the same instant
    await vi.advanceTimersByTimeAsync(300);
    await settled;
    expect(t.applied).toHaveLength(1);
    expect(t.applied[0]).toMatchObject({ decision: { route: 'direct', address: LAN }, reason: 'launch', from: 'relay' });
    expect(t.applied[0]!.took).toBeLessThan(UPGRADE_FIRST_MS);
    expect(t.refreshed).toEqual([]); // nothing to rebuild: the first read has not run on the old route yet
    t.manager.dispose();
  });

  it('asks LAN and Tailscale together, so a Tailscale path that wakes slowly still wins when the LAN is not there', async () => {
    const t = launchSetup({ route: 'relay', lan: 'hang', ts: 500 });
    const settled = t.manager.launch();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.direct.map((p) => p.at)).toEqual([0, 0]);
    await vi.advanceTimersByTimeAsync(1_200);
    await settled;
    expect(t.applied[0]).toMatchObject({ decision: { route: 'direct', address: TS }, reason: 'launch' });
    t.manager.dispose();
  });

  it('gives each direct probe its launch budget: short for the LAN, longer for a cold Tailscale path', async () => {
    const t = launchSetup({ route: 'relay', lan: 'hang', ts: 'hang' });
    const settled = t.manager.launch();
    await vi.advanceTimersByTimeAsync(LAUNCH_DIRECT_PROBE_TIMEOUT_MS + 50);
    await settled;
    expect(t.direct.find((p) => p.who === 'lan')!.timeoutMs).toBe(LAUNCH_LAN_PROBE_TIMEOUT_MS);
    expect(t.direct.find((p) => p.who === 'ts')!.timeoutMs).toBe(LAUNCH_DIRECT_PROBE_TIMEOUT_MS);
    t.manager.dispose();
  });

  it('probes nothing but the direct addresses while a fallback serves', async () => {
    const t = launchSetup({ route: 'relay', lan: 40 });
    const settled = t.manager.launch();
    await vi.advanceTimersByTimeAsync(400);
    await settled;
    expect(t.relayProbes()).toBe(0);
    t.manager.dispose();
  });

  it('keeps the fallback quietly when nothing direct answers, and looks again after the first upgrade step', async () => {
    const t = launchSetup({ route: 'relay', lan: 'hang', ts: 'hang' });
    t.manager.reset();
    const settled = t.manager.launch();
    await vi.advanceTimersByTimeAsync(LAUNCH_DIRECT_PROBE_TIMEOUT_MS + 50);
    await settled;
    expect(t.applied).toEqual([]); // not a failure: no retry ladder, no route change
    const asked = t.direct.length;
    await vi.advanceTimersByTimeAsync(UPGRADE_FIRST_MS - 500); // a failure would have raced again on the 1 s retry ladder
    expect(t.direct.length).toBe(asked);
    await vi.advanceTimersByTimeAsync(600);
    expect(t.direct.length).toBeGreaterThan(asked); // the upgrade look
    t.manager.dispose();
  });

  it('does not wait for the first failed read when the stored direct address is no longer there', async () => {
    const t = launchSetup({ route: 'direct', lan: 'hang', ts: 'hang', relay: 120 });
    const settled = t.manager.launch();
    await vi.advanceTimersByTimeAsync(120 + ACTIVE_DIRECT_WAIT_MS + 100); // the relay's answer plus the direct wait window
    expect(t.applied).toHaveLength(1);
    expect(t.applied[0]).toMatchObject({ decision: { route: 'relay' }, reason: 'launch', from: 'direct' });
    expect(t.applied[0]!.took).toBeLessThan(PROBE_TIMEOUT_MS); // the old way: the first failure, after the probe timeout
    await vi.advanceTimersByTimeAsync(LAUNCH_DIRECT_PROBE_TIMEOUT_MS);
    await settled;
    t.manager.dispose();
  });

  it('confirms a stored direct route without rebuilding the sockets', async () => {
    const t = launchSetup({ route: 'direct', lan: 30, ts: 'fail', addresses: [LAN, TS] });
    const settled = t.manager.launch();
    await vi.advanceTimersByTimeAsync(300);
    await settled;
    expect(t.applied[0]).toMatchObject({ decision: { route: 'direct', address: LAN }, reason: 'launch' });
    expect(t.refreshed).toEqual([]);
    t.manager.dispose();
  });

  it('resolves at once when there is nothing to race, or the app is in the background', async () => {
    const none = launchSetup({ route: 'relay', addresses: [] });
    await expect(none.manager.launch()).resolves.toBeUndefined();
    expect(none.direct).toEqual([]);

    const away = launchSetup({ route: 'relay', lan: 40 });
    away.manager.signal({ t: 'background' });
    await expect(away.manager.launch()).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(away.direct).toEqual([]);
    none.manager.dispose();
    away.manager.dispose();
  });

  it('resolves a waiting caller when the manager is disposed mid-race', async () => {
    const t = launchSetup({ route: 'relay', lan: 'hang', ts: 'hang' });
    const settled = t.manager.launch();
    await vi.advanceTimersByTimeAsync(10);
    t.manager.dispose();
    await expect(settled).resolves.toBeUndefined();
  });

  it('uses per-(hostId, phoneNetwork) route history to trim direct wait window on repeat fallback network', async () => {
    let view: ManagerView = {
      id: 'h-hist',
      route: 'direct',
      direct: [TS],
      hasRelay: true,
      hasTailcat: false,
      phoneNetwork: 'cellular',
    };
    const applied: Array<{ decision: Decision; took: number; reason: string }> = [];
    const manager = createConnectionManager({
      now: () => Date.now(),
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
      view: () => view,
      probeDirect: () => new Promise(() => {}), // hangs (Tailscale down on cellular)
      probeRelay: () => new Promise((res) => setTimeout(res, 50)),
      probeTailcat: () => Promise.reject(new Error('none')),
      apply: async (_id, decision, meta) => {
        applied.push({ decision, took: meta.took, reason: meta.reason });
        view = { ...view, route: decision.route };
        return true;
      },
      refresh: () => {},
    });

    // First launch on cellular: no history yet, waits full ACTIVE_DIRECT_WAIT_MS after relay answers.
    const first = manager.launch();
    await vi.advanceTimersByTimeAsync(2000);
    await first;
    expect(applied[0]?.decision.route).toBe('relay');
    const firstTook = applied[0]!.took;

    // Simulate a second cold launch on the same (hostId, cellular) with direct stored again:
    // history remembers relay won here, so direct wait trims to 350ms after relay's 50ms answer (~400ms total).
    view = { ...view, route: 'direct' };
    const second = manager.launch();
    await vi.advanceTimersByTimeAsync(600);
    await second;
    expect(applied.length).toBeGreaterThanOrEqual(2);
    expect(applied[1]?.decision.route).toBe('relay');
    expect(applied[1]!.took).toBeLessThan(firstTook);
    expect(applied[1]!.took).toBeLessThanOrEqual(450);
    manager.dispose();
  });

  it('promotes a cold Tailscale path immediately via onLateDirect after Relay settles first on 4G/5G', async () => {
    let view: ManagerView = {
      id: 'h-ts-late',
      route: 'relay',
      direct: [LAN, TS],
      hasRelay: true,
      hasTailcat: false,
      phoneNetwork: 'cellular',
    };
    const applied: Array<{ decision: Decision; reason: string; took: number }> = [];
    const manager = createConnectionManager({
      now: () => Date.now(),
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
      view: () => view,
      // Tailscale wakes up over 4G/5G in 1.6s (after Relay settled the race at ~950ms)
      probeDirect: (addr) =>
        addr.host === TS.host
          ? new Promise((res) => setTimeout(res, 1_600))
          : Promise.reject(new Error('lan unreachable')),
      probeRelay: () => new Promise((res) => setTimeout(res, 150)),
      probeTailcat: () => Promise.reject(new Error('none')),
      apply: async (_id, decision, meta) => {
        applied.push({ decision, reason: meta.reason, took: meta.took });
        view = { ...view, route: decision.route };
        return true;
      },
      refresh: () => {},
    });

    // Network switch to cellular: Relay settles first so UI stays responsive (~950ms)
    manager.signal({ t: 'network', network: 'cellular' });
    await vi.advanceTimersByTimeAsync(NETWORK_DEBOUNCE_MS + 1_100);
    expect(applied).toHaveLength(1);
    expect(applied[0]?.decision.route).toBe('relay');

    // 600ms later (well before UPGRADE_LADDER_MS[0] = 4s), the in-flight Tailscale probe completes -> instant promotion!
    await vi.advanceTimersByTimeAsync(700);
    expect(applied).toHaveLength(2);
    expect(applied[1]?.decision).toEqual({ route: 'direct', address: TS });
    expect(applied[1]?.reason).toBe('upgrade');
    manager.dispose();
  });

  it('evicts stale pooled direct sockets on OS network switch even when previously on direct', async () => {
    let resets = 0;
    const manager = createConnectionManager({
      now: () => Date.now(),
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
      view: () => ({
        id: 'h-net-reset',
        route: 'direct',
        direct: [LAN, TS],
        hasRelay: true,
        hasTailcat: false,
        phoneNetwork: 'cellular',
      }),
      probeDirect: () => Promise.resolve(),
      probeRelay: () => Promise.resolve(),
      probeTailcat: () => Promise.reject(new Error('none')),
      resetDirectConnections: () => {
        resets += 1;
      },
      apply: async () => false,
      refresh: () => {},
    });

    manager.signal({ t: 'network', network: 'cellular' });
    await vi.advanceTimersByTimeAsync(NETWORK_DEBOUNCE_MS + 200);
    expect(resets).toBe(1);
    manager.dispose();
  });
});
