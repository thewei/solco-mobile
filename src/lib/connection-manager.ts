// [INPUT]: injected deps only — a clock, timers, the active Mac's view (current route, direct addresses, relay),
//          bootstrap probes per route, `apply` (adopt a route) and `refresh` (rebuild the client). No React,
//          no sockets, no storage: the whole policy runs under fake timers in vitest.
// [OUTPUT]: createConnectionManager(deps) → { signal, reset, dispose }, plus the two pure pieces it is built
//           from: raceRoutes (probe every route at once, measure each one's round trip, settle early) and
//           chooseRoute (the fastest answer wins: a direct route keeps a small bias, and between the relay
//           and the Mac's tunnel — on Wi-Fi or off it — the faster one serves).
// [POS]: The one owner of "which way in is the Mac reached, and is it still alive". It replaces the three
//        separate pieces that used to guess: a recovery that only a failed bootstrap could trigger (then
//        throttled for 30 s), an upgrade loop that only ran on the relay, and a 2.5 s grace before a relay
//        answer counted. Now every sign of trouble (the phone's network changed, a request failed, the
//        events socket went silent) triggers the same race at once, and while on the relay a ladder keeps
//        looking for a faster direct path.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
// Invariants: `refresh()` (route unchanged after a non-upgrade race) always also leaves a P2P link; one race at a time (signals during a race are folded into one follow-up); the race never
// changes the route unless a probe really answered; a direct route is preferred while it is not clearly
// slower than the best fallback (≤ 1.5× + 40 ms), and between the relay and the Mac's tunnel the faster
// answer serves (the tunnel's old unconditional rank is gone); nothing runs while the app is in the
// background; no token, address or body is ever passed through here except the address a probe dials.

import { classifyDirectHost } from '@/lib/route-optimizer';

export type RouteKind = 'direct' | 'relay' | 'tailcat';
export interface DirectAddress {
  host: string;
  port: number;
}

/** What the manager needs to know about the active Mac, read fresh before every race. */
export interface ManagerView {
  id: string;
  route: RouteKind;
  /** Direct addresses to try (empty when the phone has no pinned transport); first entry is current. */
  direct: DirectAddress[];
  hasRelay: boolean;
  /** The Mac advertises its built-in tunnel (and a native bridge exists to probe it). */
  hasTailcat: boolean;
  /** True while a P2P DataChannel overlay is live over the fallback route. */
  p2pActive?: boolean;
}

export type Reason = 'network' | 'failure' | 'foreground' | 'retry' | 'upgrade';
export type Signal = { t: 'network' } | { t: 'failure' } | { t: 'alive' } | { t: 'foreground' } | { t: 'background' };
export type Decision = { route: 'direct'; address: DirectAddress } | { route: 'relay' } | { route: 'tailcat' };

export interface ManagerDeps {
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  view(): ManagerView | null;
  probeDirect(address: DirectAddress, timeoutMs: number): Promise<void>;
  probeRelay(timeoutMs: number): Promise<void>;
  probeTailcat(timeoutMs: number): Promise<void>;
  /** Adopt the decision. Resolves true when the connection (route or address) really changed. */
  apply(id: string, decision: Decision, context: { reason: Reason; from: RouteKind; took: number }): Promise<boolean>;
  /** The route stayed but its sockets may be dead: leave any P2P link, rebuild the client and refetch. */
  refresh(): void;
}

/** The phone's network flaps (several events per switch): act once, shortly after the last. */
export const NETWORK_DEBOUNCE_MS = 300;
/** Between two races started by trouble signals (a network change ignores it). */
export const MIN_GAP_MS = 1_500;
/** Pause before the next race while nothing answers: quick first, then settling at 10 s, then 30 s. */
export const RETRY_LADDER_MS = [1_000, 2_000, 4_000, 8_000, 10_000] as const;
export const RETRY_IDLE_MS = 30_000;
export const RETRY_IDLE_AFTER = 8;
/** While on the relay, how long until the next look for a direct path. */
export const UPGRADE_LADDER_MS = [15_000, 30_000, 60_000, 120_000] as const;
/** First look after the app starts on the relay. */
export const UPGRADE_FIRST_MS = 3_000;
export const PROBE_TIMEOUT_MS = 5_000;
/** The relay's TLS handshake through a proxy can take seconds (the desktop's dial cap is 8 s for the same reason): the probe gets the same headroom. */
export const RELAY_PROBE_TIMEOUT_MS = 8_000;
/** A cold tunnel needs its handshake (and often a DERP hop) before the first answer, so it gets longer than a LAN/relay probe. */
export const TAILCAT_PROBE_TIMEOUT_MS = 15_000;
/** The app has to have been away this long before coming back counts as a reason to re-check. */
export const FOREGROUND_AFTER_MS = 5_000;
/** A direct route wins unless it is slower than the best fallback × FACTOR + SLACK. */
export const DIRECT_FACTOR = 1.5;
export const DIRECT_SLACK_MS = 40;
/** A direct answer this quick ends the race at once. */
const DIRECT_INSTANT_MS = 150;

export interface RouteProbe {
  kind: RouteKind;
  address?: DirectAddress;
  run(): Promise<void>;
}

export interface RaceResult {
  direct: { address: DirectAddress; rtt: number } | null;
  relay: { rtt: number } | null;
  tailcat: { rtt: number } | null;
  /** Wall time until the race settled. */
  took: number;
}

interface RaceClock {
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

function directTierRank(host: string): number {
  const tier = classifyDirectHost(host);
  if (tier === 'lan' || tier === 'usb') return 0;
  if (tier === 'tailscale') return 1;
  return 2;
}

/**
 * Pick the winning direct candidate: LAN/USB outranks Tailscale as long as it is not
 * clearly slower (≤ ×1.5 + 40 ms), and within the same tier the current address stays
 * sticky unless a sibling is substantially faster.
 */
function pickDirect(
  candidates: readonly { address: DirectAddress; rtt: number }[],
  preferredHost?: string,
): RaceResult['direct'] {
  if (candidates.length === 0) return null;
  let best = candidates[0]!;
  for (let i = 1; i < candidates.length; i += 1) {
    const next = candidates[i]!;
    const bestRank = directTierRank(best.address.host);
    const nextRank = directTierRank(next.address.host);
    if (nextRank < bestRank) {
      if (next.rtt <= best.rtt * DIRECT_FACTOR + DIRECT_SLACK_MS) best = next;
    } else if (bestRank < nextRank) {
      if (next.rtt * DIRECT_FACTOR + DIRECT_SLACK_MS < best.rtt) best = next;
    } else if (preferredHost && best.address.host === preferredHost) {
      if (next.rtt * 1.3 + 25 < best.rtt) best = next;
    } else if (preferredHost && next.address.host === preferredHost) {
      if (best.rtt > next.rtt * 1.3 + 25) best = next;
    } else if (next.rtt < best.rtt) {
      best = next;
    }
  }
  return best;
}

/**
 * Start every probe together and measure each one's round trip. The race settles when all have answered
 * or failed, or early once the first answer has had its comparison window: a quick direct answer ends it
 * at once (once any sibling direct probes have settled or had a brief 60–150 ms look), a slow direct one
 * waits (up to 600 ms) for the relay, a relay answer waits (300–800 ms) for a direct one — Happy Eyeballs
 * with a measured preference instead of a fixed grace.
 */
export function raceRoutes(probes: RouteProbe[], clock: RaceClock, preferredDirectHost?: string): Promise<RaceResult> {
  return new Promise((resolve) => {
    const start = clock.now();
    let pending = probes.length;
    let pendingDirect = probes.filter((p) => p.kind === 'direct').length;
    let done = false;
    let timer: unknown = null;
    const directCandidates: { address: DirectAddress; rtt: number }[] = [];
    let relay: RaceResult['relay'] = null;
    let tailcat: RaceResult['tailcat'] = null;
    const finish = () => {
      if (done) return;
      done = true;
      if (timer !== null) clock.clearTimer(timer);
      resolve({ direct: pickDirect(directCandidates, preferredDirectHost), relay, tailcat, took: clock.now() - start });
    };
    if (pending === 0) {
      finish();
      return;
    }
    const answered = (probe: RouteProbe) => {
      if (done) return;
      const rtt = clock.now() - start;
      if (probe.kind === 'direct') {
        directCandidates.push({ address: probe.address!, rtt });
      } else if (probe.kind === 'tailcat') {
        if (!tailcat || rtt < tailcat.rtt) tailcat = { rtt };
      } else if (!relay || rtt < relay.rtt) relay = { rtt };
      const bestDirect = pickDirect(directCandidates, preferredDirectHost);
      if (bestDirect && bestDirect.rtt <= DIRECT_INSTANT_MS && pendingDirect === 0) return finish();
      if (timer === null) {
        const wait =
          probe.kind === 'direct'
            ? bestDirect && bestDirect.rtt <= DIRECT_INSTANT_MS
              ? Math.min(Math.max(rtt + 40, 60), DIRECT_INSTANT_MS)
              : Math.min(rtt, 600)
            : Math.min(Math.max(rtt, 300), 800);
        timer = clock.setTimer(finish, wait);
      }
    };
    const settleDirect = () => {
      if (done) return;
      const bestDirect = pickDirect(directCandidates, preferredDirectHost);
      if (bestDirect && bestDirect.rtt <= DIRECT_INSTANT_MS && pendingDirect === 0) finish();
    };
    for (const probe of probes) {
      probe
        .run()
        .then(
          () => {
            if (probe.kind === 'direct') pendingDirect -= 1;
            answered(probe);
          },
          () => {
            if (probe.kind === 'direct') {
              pendingDirect -= 1;
              settleDirect();
            }
          },
        )
        .finally(() => {
          pending -= 1;
          if (pending === 0) finish();
        });
    }
  });
}

/**
 * The fastest way in, with a small preference for a private direct path: a direct route keeps the route
 * while it is not clearly slower than the best fallback (≤ ×1.5 + 40 ms). Between the two fallbacks the
 * race alone decides — a relay that answers before the Mac's own tunnel serves, and vice versa: outside
 * the home Wi-Fi the tunnel's DERP hop often loses to the registered relay, and must not outrank it.
 */
export function chooseRoute(
  direct: RaceResult['direct'],
  relay: RaceResult['relay'],
  tailcat: RaceResult['tailcat'] = null,
): Decision | null {
  const fallback: Decision | null =
    relay !== null && (tailcat === null || relay.rtt <= tailcat.rtt)
      ? { route: 'relay' }
      : tailcat !== null
        ? { route: 'tailcat' }
        : null;
  const fallbackRtt = fallback?.route === 'relay' ? relay?.rtt ?? null : tailcat?.rtt ?? null;
  if (direct && fallbackRtt !== null) {
    return direct.rtt <= fallbackRtt * DIRECT_FACTOR + DIRECT_SLACK_MS
      ? { route: 'direct', address: direct.address }
      : fallback;
  }
  if (direct) return { route: 'direct', address: direct.address };
  return fallback;
}

const PRIORITY: Record<Reason, number> = { upgrade: 0, retry: 1, foreground: 2, failure: 3, network: 4 };

export interface ConnectionManager {
  signal(signal: Signal): void;
  /** The active Mac (or its route) changed: forget the ladders and, on the relay, look for a direct path soon. */
  reset(): void;
  dispose(): void;
}

export function createConnectionManager(deps: ManagerDeps): ConnectionManager {
  let foreground = true;
  let backgroundedAt: number | null = null;
  let inflight = false;
  let queued: Reason | null = null;
  let timer: unknown = null;
  let timerAt = Number.POSITIVE_INFINITY;
  let timerReason: Reason = 'upgrade';
  let lastRaceAt = Number.NEGATIVE_INFINITY;
  let failures = 0;
  let upgradeStep = 0;
  let disposed = false;

  const clear = () => {
    if (timer !== null) deps.clearTimer(timer);
    timer = null;
    timerAt = Number.POSITIVE_INFINITY;
  };

  /** One pending run at a time: the earliest time wins, the strongest reason names it. */
  const schedule = (reason: Reason, delay: number) => {
    if (disposed) return;
    const at = deps.now() + delay;
    if (timer !== null) {
      if (PRIORITY[reason] > PRIORITY[timerReason]) timerReason = reason;
      if (at >= timerAt) return;
      deps.clearTimer(timer);
    } else timerReason = reason;
    timerAt = at;
    timer = deps.setTimer(() => {
      timer = null;
      timerAt = Number.POSITIVE_INFINITY;
      void run(timerReason);
    }, delay);
  };

  const retryDelay = (): number =>
    failures >= RETRY_IDLE_AFTER ? RETRY_IDLE_MS : (RETRY_LADDER_MS[Math.min(failures - 1, RETRY_LADDER_MS.length - 1)] ?? RETRY_IDLE_MS);

  const hasLocalLanCandidate = (view: ManagerView): boolean =>
    view.direct.some((a) => {
      const tier = classifyDirectHost(a.host);
      return tier === 'lan' || tier === 'usb';
    });

  const scheduleUpgrade = (view: ManagerView, decision: Decision) => {
    const onFallback = decision.route === 'relay' || decision.route === 'tailcat';
    const onTailscaleWithLan =
      decision.route === 'direct' &&
      classifyDirectHost(decision.address.host) === 'tailscale' &&
      hasLocalLanCandidate(view);
    if ((onFallback || onTailscaleWithLan) && view.direct.length > 0) {
      schedule('upgrade', UPGRADE_LADDER_MS[Math.min(upgradeStep, UPGRADE_LADDER_MS.length - 1)] ?? UPGRADE_LADDER_MS[0]);
      upgradeStep += 1;
    } else upgradeStep = 0;
  };

  const run = async (reason: Reason): Promise<void> => {
    if (disposed) return;
    if (!foreground && (reason === 'upgrade' || reason === 'retry')) return; // resumed by the next foreground
    if (inflight) {
      if (!queued || PRIORITY[reason] > PRIORITY[queued]) queued = reason;
      return;
    }
    const view = deps.view();
    if (!view) return;
    inflight = true;
    lastRaceAt = deps.now();
    try {
      const probes: RouteProbe[] =
        reason === 'upgrade' && view.p2pActive
          ? view.direct.map((address): RouteProbe => ({ kind: 'direct', address, run: () => deps.probeDirect(address, PROBE_TIMEOUT_MS) }))
          : [
              ...view.direct.map((address): RouteProbe => ({ kind: 'direct', address, run: () => deps.probeDirect(address, PROBE_TIMEOUT_MS) })),
              ...(view.hasRelay ? [{ kind: 'relay', run: () => deps.probeRelay(RELAY_PROBE_TIMEOUT_MS) } satisfies RouteProbe] : []),
              ...(view.hasTailcat ? [{ kind: 'tailcat', run: () => deps.probeTailcat(TAILCAT_PROBE_TIMEOUT_MS) } satisfies RouteProbe] : []),
            ];
      const result = await raceRoutes(probes, deps, view.direct[0]?.host);
      if (reason === 'upgrade' && view.p2pActive && (view.route === 'relay' || view.route === 'tailcat') && !result.direct) {
        failures = 0;
        const keep: Decision = { route: view.route };
        await deps.apply(view.id, keep, { reason, from: view.route, took: result.took });
        scheduleUpgrade(view, keep);
        return;
      }
      const rawDecision = chooseRoute(result.direct, result.relay, result.tailcat);
      if (!rawDecision) {
        failures += 1;
        schedule('retry', retryDelay());
        return;
      }
      let decision: Decision = rawDecision;
      // Background upgrade probes exist to find a direct path (or rescue a dead fallback), never to
      // ping-pong between relay and tailcat over small RTT jitter or tear down an active P2P session.
      if (reason === 'upgrade' && (view.route === 'relay' || view.route === 'tailcat') && decision.route !== 'direct') {
        const currentAnswered = view.route === 'relay' ? result.relay : result.tailcat;
        const otherAnswered = view.route === 'relay' ? result.tailcat : result.relay;
        if (currentAnswered !== null) {
          const dramaticallyFaster =
            !view.p2pActive &&
            otherAnswered !== null &&
            otherAnswered.rtt * 2 + 150 < currentAnswered.rtt;
          if (!dramaticallyFaster) {
            decision = { route: view.route };
          }
        }
      }
      failures = 0;
      const changed = await deps.apply(view.id, decision, { reason, from: view.route, took: result.took });
      if (!changed && reason !== 'upgrade') deps.refresh();
      scheduleUpgrade(view, decision);
    } catch {
      failures += 1;
      schedule('retry', retryDelay());
    } finally {
      inflight = false;
      const next = queued;
      queued = null;
      if (next && failures === 0) schedule(next, Math.max(0, MIN_GAP_MS - (deps.now() - lastRaceAt)));
    }
  };

  return {
    signal(signal) {
      if (disposed) return;
      switch (signal.t) {
        case 'network':
          failures = 0;
          upgradeStep = 0;
          schedule('network', NETWORK_DEBOUNCE_MS);
          return;
        case 'failure': {
          // Already recovering: the retry ladder owns the pace; every reconnect attempt failing must not add races.
          if (failures > 0) return;
          if (inflight) {
            if (!queued || PRIORITY.failure > PRIORITY[queued]) queued = 'failure';
            return;
          }
          schedule('failure', Math.max(0, MIN_GAP_MS - (deps.now() - lastRaceAt)));
          return;
        }
        case 'alive':
          failures = 0;
          if (timer !== null && timerReason === 'retry') clear();
          return;
        case 'background':
          foreground = false;
          backgroundedAt = deps.now();
          clear();
          return;
        case 'foreground': {
          const away = backgroundedAt === null ? 0 : deps.now() - backgroundedAt;
          foreground = true;
          backgroundedAt = null;
          if (away >= FOREGROUND_AFTER_MS || failures > 0) schedule('foreground', 0);
          return;
        }
      }
    },
    reset() {
      failures = 0;
      upgradeStep = 0;
      clear();
      const view = deps.view();
      if (!view || !foreground || view.direct.length === 0) return;
      const onFallback = view.route === 'relay' || view.route === 'tailcat';
      const onTailscaleWithLan =
        view.route === 'direct' &&
        view.direct[0] !== undefined &&
        classifyDirectHost(view.direct[0].host) === 'tailscale' &&
        hasLocalLanCandidate(view);
      if (onFallback || onTailscaleWithLan) schedule('upgrade', UPGRADE_FIRST_MS);
    },
    dispose() {
      disposed = true;
      clear();
    },
  };
}
