// [INPUT]: injected IO — `load`/`save` of the queue (per paired Mac, on disk) and `send` (the Host's answer endpoint).
// [OUTPUT]: `createFeedbackOutbox` — the phone's queue of Feedback answers the Mac could not be reached for: `enqueue`,
//           `cancel`, `list`, `flush` (oldest first; stops at the first unreachable route), `takeUnsent` (one-shot
//           notices of answers the Host refused), `subscribe`.
// [POS]: owner of "an answer pressed Send on must not be lost to a network change". It lives above any screen: the root
//        layout's `FeedbackOutboxBridge` flushes it whenever the route answers, the Feedback page only shows it (the
//        controller adds `queued` / `unsent` to the page's snapshot and takes `CancelQueued`).
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
// Invariants: no IO of its own; one entry per Ask (a second Send replaces the first); an entry leaves the queue only
//             when the Host took it (delivered) or refused it (unsent) — an unreachable route keeps it; resending is safe
//             because an Ask that already took an answer refuses a second (`feedback_final`); nothing is logged.
import { feedbackAnswerRequestSchema, type FeedbackAnswerRequest } from '@/contracts/host-v3';
import { feedbackFailureText, isUnreachable } from '@/features/feedback/controller';

export interface QueuedAnswer {
  askId: string;
  request: FeedbackAnswerRequest;
  /** Unix ms of the Send that queued it. */
  at: number;
}

/** An answer the Host refused (the Ask closed, or is gone): dropped from the queue, reported once. */
export interface UnsentAnswer {
  askId: string;
  reason: string;
}

export interface FeedbackOutboxIO {
  load(): Promise<QueuedAnswer[]>;
  save(items: QueuedAnswer[]): void;
  send(askId: string, request: FeedbackAnswerRequest): Promise<void>;
  now?: () => number;
}

export type FeedbackOutbox = ReturnType<typeof createFeedbackOutbox>;

/** A queued answer older than this is dropped on load: the Agent that asked has long stopped waiting. */
export const OUTBOX_KEEP_MS = 3 * 24 * 3600_000;

export function createFeedbackOutbox(io: FeedbackOutboxIO) {
  const now = io.now ?? Date.now;
  let items: QueuedAnswer[] = [];
  let unsent: UnsentAnswer[] = [];
  let flushing: Promise<string[]> | null = null;
  let loaded = false;
  const cancelledBeforeReady = new Set<string>();
  const listeners = new Set<() => void>();
  const changed = () => {
    io.save(items);
    listeners.forEach((l) => l());
  };
  const ready = io
    .load()
    .then((saved) => {
      loaded = true;
      const fresh = saved.filter((q) => now() - q.at <= OUTBOX_KEEP_MS);
      // Whatever was queued or cancelled before the file was read wins over stale disk records.
      const known = new Set(items.map((q) => q.askId));
      const kept = fresh.filter((q) => !known.has(q.askId) && !cancelledBeforeReady.has(q.askId));
      cancelledBeforeReady.clear();
      items = [...kept, ...items];
      if (kept.length !== saved.length) changed();
      else listeners.forEach((l) => l());
    })
    .catch(() => {
      loaded = true;
      cancelledBeforeReady.clear();
    });

  const flushOnce = async (): Promise<string[]> => {
    await ready;
    const delivered: string[] = [];
    while (items.length > 0) {
      const item = items[0];
      if (!item) break;
      try {
        await io.send(item.askId, item.request);
        items = items.filter((q) => q !== item);
        delivered.push(item.askId);
        changed();
      } catch (error) {
        if (isUnreachable(error)) break; // still no route: the next trigger tries again
        // A Host refusal (closed, gone, not allowed) will not change by waiting: report it once and let go.
        items = items.filter((q) => q !== item);
        unsent.push({ askId: item.askId, reason: feedbackFailureText(error) });
        changed();
      }
    }
    return delivered;
  };

  return {
    ready,
    /** Queue (or replace) the answer for an Ask. */
    enqueue(askId: string, request: FeedbackAnswerRequest) {
      cancelledBeforeReady.delete(askId);
      items = [...items.filter((q) => q.askId !== askId), { askId, request, at: now() }];
      changed();
    },
    /** Take an answer back out (the page's "Edit"); false when it was not queued (already sent, or never was). */
    cancel(askId: string): boolean {
      if (!loaded) cancelledBeforeReady.add(askId);
      if (!items.some((q) => q.askId === askId)) return false;
      items = items.filter((q) => q.askId !== askId);
      changed();
      return true;
    },
    /** What is waiting, oldest first (no answer text: ids and times only). */
    list: (): { askId: string; at: number }[] => items.map((q) => ({ askId: q.askId, at: q.at })),
    size: () => items.length,
    /** Send what is queued; resolves with the Ask ids the Host took. Overlapping calls share one run. */
    flush(): Promise<string[]> {
      flushing ??= flushOnce().finally(() => {
        flushing = null;
      });
      return flushing;
    },
    /** How many refusals wait to be reported (a peek: the Feedback page's read is what takes them). */
    unsentCount: () => unsent.length,
    /** The refusals since the last call (each reported once). */
    takeUnsent(): UnsentAnswer[] {
      const out = unsent;
      unsent = [];
      return out;
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

/** The queue as the file holds it: anything that is not a well-formed entry is left out (never throws). */
export function parseQueue(raw: string | null | undefined): QueuedAnswer[] {
  try {
    const parsed: unknown = JSON.parse(raw ?? 'null');
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((entry): QueuedAnswer[] => {
      const e = entry as { askId?: unknown; at?: unknown; request?: unknown } | null;
      if (!e || typeof e.askId !== 'string' || e.askId === '' || typeof e.at !== 'number') return [];
      const request = feedbackAnswerRequestSchema.safeParse(e.request);
      return request.success ? [{ askId: e.askId, at: e.at, request: request.data }] : [];
    });
  } catch {
    return [];
  }
}

export const serializeQueue = (items: QueuedAnswer[]): string => JSON.stringify(items);
