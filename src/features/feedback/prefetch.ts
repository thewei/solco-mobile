// [INPUT]: injected IO — `read` (the Host's Feedback snapshot), `load`/`save` of the saved copy (per paired Mac), the capabilities the
//          Host last advertised, and timers.
// [OUTPUT]: `createFeedbackPrefetch` — keeps the saved copy of the Feedback inbox fresh without the Feedback screen being open:
//           `poke()` reads once (at launch, on a new route, on return to the foreground, when a network appears) and, while the
//           Mac cannot be reached, tries again after 5 s, 15 s, then every 30 s until one read lands; `pause()` stops the retries.
//           After the list it also reads the timelines of the (at most two) threads that wait for an answer most, best effort,
//           so an offline open of the urgent question shows its words.
// [POS]: the "load it before they ask" half of the Feedback weak-network contract (2026-11-19): opening the screen shows the
//        newest copy at once (it is what the page shows while its own live read is on its way) instead of an empty page that
//        waits for the screen → bootstrap → page → first read chain. The Feedback screen's own controller owns the copy while
//        that screen is open (`skip`), so the two never write the file at the same time.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
// Invariants: no IO of its own; a newer read supersedes one still hanging on the old route (a network appearing must not
//             queue behind it) and the older answer is dropped; a Host refusal (anything with a `code`) stops the retries —
//             only an unreachable route is worth trying again; nothing from the snapshot is logged.
import { remember, type FeedbackCache, type FeedbackCaps } from '@/features/feedback/cache';
import { isUnreachable } from '@/features/feedback/controller';
import type { FeedbackSnapshot } from '@/contracts/host-v3';

export interface FeedbackPrefetchDeps {
  /** The inbox, or with `thread` the inbox plus that thread's timeline. */
  read(thread?: string): Promise<FeedbackSnapshot>;
  load(): Promise<FeedbackCache | null>;
  save(cache: FeedbackCache): void;
  /** What the Host advertised last (null = no bootstrap yet). */
  caps(): { served: boolean; caps: FeedbackCaps } | null;
  /** True while the Feedback screen is up and owns the copy. */
  skip?(): boolean;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

/** A read that landed this recently is not repeated by a `poke`. */
export const PREFETCH_MIN_GAP_MS = 10_000;
/** A `poke` this soon after a read started is the same moment seen twice (foreground and network events arrive together). */
export const PREFETCH_DEBOUNCE_MS = 1_000;
/** How many waiting threads get their timeline saved with the list. */
export const PREFETCH_DETAILS = 2;
/** The wait before the n-th retry of an unreachable route (the last one repeats). */
export const PREFETCH_RETRY_MS = [5_000, 15_000, 30_000] as const;

export function createFeedbackPrefetch(deps: FeedbackPrefetchDeps) {
  const now = deps.now ?? Date.now;
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  let disposed = false;
  let generation = 0;
  let lastStart = -Infinity;
  let lastOk = -Infinity;
  let failures = 0;
  let timer: unknown;

  const cancelTimer = () => {
    if (timer !== undefined) clearTimer(timer);
    timer = undefined;
  };

  const run = async (): Promise<void> => {
    if (disposed) return;
    const advertised = deps.caps();
    if (advertised && !advertised.served) return; // this Mac does not serve Feedback
    const mine = ++generation;
    lastStart = now();
    try {
      const snapshot = await deps.read();
      if (disposed || mine !== generation || deps.skip?.()) return;
      const prev = await deps.load();
      if (disposed || mine !== generation || deps.skip?.()) return;
      const caps = advertised?.caps ?? prev?.caps ?? { manage: false, context: false };
      let current = remember(prev, snapshot, '', caps, now());
      deps.save(current);
      lastOk = now();
      failures = 0;
      // Best effort: a failed timeline read leaves what is saved and does not start the retries.
      const urgent = snapshot.threads
        .filter((t) => t.waiting > 0)
        .sort((a, b) => b.waiting - a.waiting || b.lastAt - a.lastAt)
        .slice(0, PREFETCH_DETAILS);
      for (const thread of urgent) {
        const withDetail = await deps.read(thread.id).catch(() => null);
        if (!withDetail || disposed || mine !== generation || deps.skip?.()) return;
        current = remember(current, withDetail, '', caps, now());
        deps.save(current);
      }
    } catch (error) {
      if (disposed || mine !== generation || !isUnreachable(error)) return;
      const wait = PREFETCH_RETRY_MS[Math.min(failures, PREFETCH_RETRY_MS.length - 1)]!;
      failures++;
      cancelTimer();
      timer = setTimer(() => {
        timer = undefined;
        void run();
      }, wait);
    }
  };

  return {
    /** Read now, unless one landed a moment ago or one has only just started. */
    poke(): void {
      if (disposed || now() - lastOk < PREFETCH_MIN_GAP_MS || now() - lastStart < PREFETCH_DEBOUNCE_MS) return;
      cancelTimer();
      void run();
    },
    /** The app left the foreground: nothing is retried until the next `poke`. */
    pause(): void {
      cancelTimer();
    },
    dispose(): void {
      disposed = true;
      cancelTimer();
    },
  };
}
