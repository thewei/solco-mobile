// [INPUT]: useHostV3().signal, AppState, expo-network's change listener, the TanStack query cache (every
//          ['v3', …] query) and the P2P hooks of the provider.
// [OUTPUT]: useConnectionHealth() — mount once; no return value.
// [POS]: The wiring of the ConnectionManager to the phone: the phone's network changed (Wi-Fi switched,
//        cellular took over), the app left or returned, a v3 request failed on the way in, or answered.
//        All of it is a signal — what to do about it (race every route, take the fastest, rebuild the sockets,
//        keep looking for a direct path while on the relay) is the manager's, not this file's. Also keeps the
//        P2P overlay's own retry ladder (15 s → 5 min while on relay/tunnel and in the foreground).
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';

import { isConnectivityFailure } from '@/features/host/connect-failure';
import { useHostV3 } from '@/lib/host-v3-provider';
import { nextP2PDelayMs, withTimeout } from '@/lib/route-optimizer';

const P2P_SETTLE_DELAY_MS = 3_500;
const TELEMETRY_DIRECT_SAMPLE_MS = 4_000;
const TELEMETRY_FALLBACK_SAMPLE_MS = 12_000;
const TELEMETRY_TIMEOUT_MS = 3_500;

export function useConnectionHealth(): void {
  const { activeId, client, connection, signal, connectP2P, p2pActive, route, recordRtt } = useHostV3();
  const queryClient = useQueryClient();
  const onFallback = route ? (route.route === 'relay' || route.route === 'tailcat') : (Boolean(connection?.relay) || Boolean(connection?.tailcat));
  const p2p = useRef(connectP2P);
  p2p.current = connectP2P;

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => signal({ t: state === 'active' ? 'foreground' : 'background' }));
    let netSub: { remove(): void } | undefined;
    let stopped = false;
    void import('expo-network')
      .then((Network) => {
        if (stopped) return;
        // Going offline is not a cue to race (nothing can answer); coming back on a network is.
        netSub = Network.addNetworkStateListener((state) => {
          if (state.isConnected === false) return;
          const network =
            state.type === Network.NetworkStateType.WIFI
              ? 'wifi'
              : state.type === Network.NetworkStateType.CELLULAR
                ? 'cellular'
                : state.type === Network.NetworkStateType.NONE || state.type === Network.NetworkStateType.UNKNOWN || state.type === undefined
                  ? 'unknown'
                  : 'other';
          signal({ t: 'network', network });
        });
      })
      .catch(() => undefined);
    return () => {
      stopped = true;
      sub.remove();
      netSub?.remove();
    };
  }, [signal]);

  // Any v3 read answering is proof of life; any failing on the way in is a cue. One place instead of one per screen.
  useEffect(
    () =>
      queryClient.getQueryCache().subscribe((event) => {
        if (event.type !== 'updated' || event.query.queryKey[0] !== 'v3') return;
        if (event.action.type === 'success') signal({ t: 'alive' });
        else if (event.action.type === 'error' && isConnectivityFailure(event.action.error)) signal({ t: 'failure' });
      }),
    [queryClient, signal],
  );

  // Periodic lightweight RTT/jitter sampling while in the foreground so latency & fluctuation stay live.
  // Uses zero-payload /ping and relaxes cadence on relayed/tunneled links to save bandwidth and battery.
  const sampleIntervalMs = onFallback && !p2pActive ? TELEMETRY_FALLBACK_SAMPLE_MS : TELEMETRY_DIRECT_SAMPLE_MS;
  useEffect(() => {
    if (!client) return undefined;
    let stopped = false;
    let inflight = false;
    const sample = async () => {
      if (stopped || inflight || AppState.currentState !== 'active') return;
      inflight = true;
      const startedAt = Date.now();
      try {
        await withTimeout(client.ping(), TELEMETRY_TIMEOUT_MS);
        if (!stopped) recordRtt(Date.now() - startedAt);
      } catch {
        // Telemetry-only: connectivity failures are owned by query/socket signals.
      } finally {
        inflight = false;
      }
    };
    const timer = setInterval(() => void sample(), sampleIntervalMs);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [client, recordRtt, sampleIntervalMs]);

  const prevP2PActive = useRef(false);

  // Reached through the relay or tunnel with no P2P link yet: try to open one at once (then on its own ladder).
  // the fastest answering route serves (direct keeps a small bias; P2P is kept only when it answers as fast as the fallback), so this runs beside the manager's race, never instead of it.
  useEffect(() => {
    const justLostP2P = prevP2PActive.current && !p2pActive;
    prevP2PActive.current = p2pActive;
    if (!activeId || !onFallback || p2pActive) return undefined;
    let stopped = false;
    let misses = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = (delay: number) => {
      clearTimeout(timer);
      if (!stopped && AppState.currentState === 'active') timer = setTimeout(() => void attempt(), delay);
    };
    const attempt = async () => {
      if (stopped) return;
      try {
        const result = await p2p.current(activeId);
        if (result === 'connected' || result === 'unavailable') return; // unavailable: held for ten minutes by the provider
        misses += 1;
        schedule(nextP2PDelayMs(misses - 1));
      } catch {
        misses += 1;
        schedule(nextP2PDelayMs(misses - 1));
      }
    };
    schedule(justLostP2P ? nextP2PDelayMs(0) : P2P_SETTLE_DELAY_MS); // let the first upgrade probe test direct/Tailscale before starting ICE
    const appSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        misses = 0;
        schedule(1_000);
      } else clearTimeout(timer);
    });
    return () => {
      stopped = true;
      clearTimeout(timer);
      appSub.remove();
    };
  }, [activeId, onFallback, p2pActive]);
}
