// [INPUT]: a list of async route probes for one paired Mac (LAN/Tailscale direct, Relay, Tailcat) and a timeout.
// [OUTPUT]: raceHostProbe(probes, timeoutMs) → resolves as soon as ANY route succeeds; rejects with unauthorized
//           if a route reached the Mac and got 401 (re-pair needed), else rejects with the last error.
// [POS]: Used by HostV3Provider.probe(id) so the device list checks every viable route in parallel (with cellular
//        LAN pruning) instead of stalling on a stale lastRoute from another network.
// [PROTOCOL]: 变更时更新此头部
import { routeAnswered } from '@/lib/host-client-v3';
import { withTimeout } from '@/lib/route-optimizer';

export const HOST_PROBE_TIMEOUT_MS = 4_000;

export async function raceHostProbe(
  probes: readonly (() => Promise<void>)[],
  timeoutMs = HOST_PROBE_TIMEOUT_MS,
): Promise<void> {
  if (probes.length === 0) throw new Error('no reachable route');
  return new Promise<void>((resolve, reject) => {
    let remaining = probes.length;
    let settled = false;
    let unauthorizedError: unknown = null;
    let lastError: unknown = null;

    for (const run of probes) {
      void withTimeout(run(), timeoutMs).then(
        () => {
          if (settled) return;
          settled = true;
          resolve();
        },
        (err: unknown) => {
          if (settled) return;
          if (routeAnswered(err) && unauthorizedError === null) unauthorizedError = err;
          lastError = err;
          remaining -= 1;
          if (remaining === 0) {
            settled = true;
            reject(unauthorizedError ?? lastError ?? new Error('unreachable'));
          }
        },
      );
    }
  });
}
