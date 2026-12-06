// [INPUT]: an RTCPeerConnection-shaped object (iceGatheringState + onicecandidate + onicegatheringstatechange).
// [OUTPUT]: waitForUsableOffer(pc, options) → a promise that settles when the offer is worth sending.
// [POS]: The non-trickle offer is sent once gathering is "good enough": complete, or `graceMs` after the first
//        server-reflexive candidate (a relayed one usually lands within that), or `timeoutMs` as the ceiling.
//        Waiting for a dead STUN/TURN server to time out used to hold every P2P attempt for the whole
//        ceiling. Candidate text is only inspected for its type; it is never stored or logged.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
import type { P2PIceServer } from '@/contracts/host-v3';

const MAX_STUN_HOSTS = 2;
const MAX_TURN_PER_KIND = 1;

function iceUrlHost(url: string): string {
  const idx = url.indexOf(':');
  let rest = idx >= 0 ? url.slice(idx + 1) : url;
  const q = rest.indexOf('?');
  if (q >= 0) rest = rest.slice(0, q);
  if (rest.startsWith('[')) {
    const end = rest.indexOf(']');
    if (end > 0) rest = rest.slice(1, end);
  } else {
    const colon = rest.lastIndexOf(':');
    if (colon > 0) rest = rest.slice(0, colon);
  }
  return rest.toLowerCase();
}

function turnTransportKind(url: string): 'tcp' | 'udp' {
  const lower = url.toLowerCase();
  return lower.startsWith('turns:') || lower.includes('transport=tcp') ? 'tcp' : 'udp';
}

/**
 * Symmetric counterpart to Mac's rtc/prune.go: cap phone-side gathering to at most 2 distinct STUN hosts
 * and 1 UDP + 1 TCP/TLS TURN URL (preserving server order), preventing candidate-pair explosions on
 * dual-stack Wi-Fi/cellular interfaces.
 */
export function pruneIceServers(servers: readonly P2PIceServer[]): P2PIceServer[] {
  const out: P2PIceServer[] = [];
  const stunHosts = new Set<string>();
  const turnKinds: Record<'udp' | 'tcp', number> = { udp: 0, tcp: 0 };
  for (const s of servers) {
    const urls: string[] = [];
    for (const u of s.urls) {
      const lower = u.toLowerCase();
      if (lower.startsWith('stun:') || lower.startsWith('stuns:')) {
        const host = iceUrlHost(u);
        if (stunHosts.size >= MAX_STUN_HOSTS || stunHosts.has(host)) continue;
        stunHosts.add(host);
        urls.push(u);
      } else if (lower.startsWith('turn:') || lower.startsWith('turns:')) {
        const kind = turnTransportKind(u);
        if (turnKinds[kind] >= MAX_TURN_PER_KIND) continue;
        turnKinds[kind] += 1;
        urls.push(u);
      }
    }
    if (urls.length > 0) out.push({ urls, username: s.username, credential: s.credential });
  }
  return out;
}

export interface GatheringPeer {
  iceGatheringState: string;
  onicecandidate: ((event: { candidate: { candidate: string } | null }) => void) | null;
  onicegatheringstatechange: (() => void) | null;
}

export function waitForUsableOffer(
  pc: GatheringPeer,
  { timeoutMs, graceMs, hostGraceMs }: { timeoutMs: number; graceMs: number; hostGraceMs?: number },
): Promise<void> {
  // Hermes has no Promise.withResolvers.
  return new Promise<void>((resolve) => {
    let grace: ReturnType<typeof setTimeout> | undefined;
    const ceiling = setTimeout(finish, timeoutMs); // half-gathered is still usable
    function finish() {
      clearTimeout(ceiling);
      clearTimeout(grace);
      resolve();
    }
    pc.onicecandidate = (event) => {
      if (event.candidate === null) return finish();
      if (grace !== undefined) return;
      if (hostGraceMs !== undefined && event.candidate.candidate.includes(' typ host')) {
        grace = setTimeout(finish, hostGraceMs);
        return;
      }
      if (event.candidate.candidate.includes(' typ srflx') || event.candidate.candidate.includes(' typ relay')) {
        grace = setTimeout(finish, graceMs);
      }
    };
    pc.onicegatheringstatechange = () => {
      if (pc.iceGatheringState === 'complete') finish();
    };
  });
}
