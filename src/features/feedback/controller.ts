// [INPUT]: the paired Host client's Feedback operations (and, when the Host offers them, the inbox management ones), the app's colour scheme, and an optional landing (a
//          notification tap or link naming a thread and an Ask).
// [OUTPUT]: `createFeedbackController` — answers the shared Feedback page's `feedback.*` bridge calls
//           (Snapshot/Answer[+context refs]/PickContext/Thumbnails/End/DeleteThreads/Cleanup/SetRetention/OpenProject), and `feedbackFailureText` (a Host refusal in the sentence the page shows).
// [POS]: the phone's counterpart of the desktop `FeedbackBridge` Go service (solco internal/nativeui/feedback_bridge.go),
//        minus "Open project" (a Mac action). The Host's `GET /feedback` already is the page's snapshot; this only adds the
//        page's theme, the one-shot landing and the phone's `canOpenGit: false`.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
// Invariants: no IO of its own (operations are injected); the landing is handed out once, with the first snapshot that
//             actually arrives; a failed write changes nothing but the rejection the page shows.
import { remember, replay, type FeedbackCache, type FeedbackCaps } from '@/features/feedback/cache';
import type { FeedbackOutbox } from '@/features/feedback/outbox';
import { HostV3Error, RELAY_OFFLINE_CODE } from '@/lib/host-client-v3';
import { feedbackContextRefSchema, type FeedbackAnswer, type FeedbackAnswerRequest, type FeedbackPick, type FeedbackSnapshot, type FeedbackThumbnails } from '@/contracts/host-v3';

export interface FeedbackOps {
  snapshot(thread: string, query: string): Promise<FeedbackSnapshot>;
  answer(askId: string, request: FeedbackAnswerRequest): Promise<void>;
  end(askId: string): Promise<void>;
  /** The answer form's file / Skill picker; present only when the Host advertises `capabilities.feedbackContext`. */
  pick?(thread: string, kind: 'files' | 'skills', query: string): Promise<FeedbackPick['items']>;
  /** The small JPEGs of an answered Ask's attached images; present only when the Host advertises `capabilities.feedbackManage`. */
  thumbnails?(askId: string): Promise<FeedbackThumbnails['thumbnails']>;
  /** Present only when the Host advertises `capabilities.feedbackManage`; without it the page hides every management control. */
  manage?: {
    deleteThreads(ids: string[]): Promise<number>;
    cleanup(days: number, dryRun: boolean): Promise<number>;
    setRetention(days: number): Promise<void>;
  };
}

/** The saved copy of the inbox (IO injected): what the page shows while the Host cannot be reached. */
export interface FeedbackStore {
  load(): Promise<FeedbackCache | null>;
  save(cache: FeedbackCache): void;
  caps: FeedbackCaps;
  now?: () => number;
}

export interface FeedbackLanding {
  thread: string;
  ask: string;
}

/**
 * The prefix of the error a Send gets when the Mac could not be reached and the phone kept the answer instead: the page
 * keeps the form frozen (its `queued` list names the Ask) rather than reporting a failure.
 */
export const QUEUED_MARK = 'queued: ';

/** What the Feedback page reads: the Host's snapshot plus its theme, the landing and what this client cannot do. */
export interface FeedbackPageView extends FeedbackSnapshot {
  theme: 'light' | 'dark';
  focus?: FeedbackLanding;
  canOpenGit: false;
  canManage: boolean;
  canPick: boolean;
  /** Unix ms of the saved copy this read comes from: the Host could not be reached. Absent = live. */
  stale?: number;
  /**
   * The saved copy is shown only while the live read is still on its way (the first read of an open that took longer than a
   * moment): the page reads again at once, draws no "can't reach your Mac" banner and keeps its write buttons.
   */
  refreshing?: true;
  /** The Asks whose answer waits on this phone for the Mac (ids and times; the page freezes those forms). Absent = none. */
  queued?: { ask: string; at: number }[];
  /** Answers the Host refused since the last read (the Ask closed or gone): each is reported once. */
  unsent?: { ask: string; reason: string }[];
}

/**
 * The prefix the page recognises (and strips for display) as "the Mac could not be reached": its Send then queues the
 * answer instead of failing. Only a dead route counts, never a refusal the Host stated.
 */
export const OFFLINE_MARK = 'offline: ';

/** The route is dead (no answer, or the relay has no Mac behind the code): the Host said nothing. */
export function isUnreachable(error: unknown): boolean {
  return error instanceof HostV3Error && (error.kind === 'transport' || error.code === RELAY_OFFLINE_CODE);
}

/** The sentence the page shows for a refused write or a failed read. */
export function feedbackFailureText(error: unknown): string {
  if (isUnreachable(error)) return `${OFFLINE_MARK}Can't reach your Mac right now.`;
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  switch (code) {
    case 'feedback_final':
      return 'That question is already closed.';
    case 'feedback_not_found':
      return 'That question is no longer there.';
    case 'feedback_offline':
      return "The feedback service is not running on the Mac, so the Agent cannot receive this yet.";
    case 'feedback_unavailable':
      return 'This Mac does not serve Feedback.';
  }
  return error instanceof Error && error.message ? error.message : 'Something went wrong.';
}

/** A copy is written at most this often while reads keep succeeding. */
const SAVE_EVERY_MS = 4_000;
/** The first read of an open that has not come back in this long is answered with the saved copy (marked `refreshing`) while it goes on. */
export const REFRESH_AFTER_MS = 300;
/** A read of the same thread and query started this recently is joined, not repeated (the page's follow-up to a `refreshing` view). */
const JOIN_WITHIN_MS = 2_500;

export interface FeedbackControllerOptions {
  /** True while the page has shown nothing yet: only then may the saved copy stand in for a slow first read. */
  coldStart?: () => boolean;
}

export function createFeedbackController(ops: FeedbackOps, scheme: () => 'light' | 'dark', landing?: FeedbackLanding, saved?: FeedbackStore, outbox?: FeedbackOutbox, options?: FeedbackControllerOptions) {
  let pending = landing;
  const now = saved?.now ?? Date.now;
  let copy: FeedbackCache | null = null;
  const copyLoaded = saved ? saved.load().then((c) => { copy ??= c; }) : Promise.resolve();
  let lastSave = -Infinity;
  const read = async (selected: string, query: string): Promise<{ snapshot: FeedbackSnapshot; stale?: number }> => {
    try {
      const snapshot = await ops.snapshot(selected, query);
      if (saved) {
        copy = remember(copy, snapshot, query, saved.caps, now());
        if (now() - lastSave >= SAVE_EVERY_MS) {
          lastSave = now();
          saved.save(copy);
        }
      }
      return { snapshot };
    } catch (error) {
      await copyLoaded;
      // A refusal the Host stated (unauthorized, not found, …) is shown as it is; only an unreachable Host falls back.
      if (!copy || (typeof error === 'object' && error !== null && typeof (error as { code?: unknown }).code === 'string')) throw error;
      return { snapshot: replay(copy, selected), stale: copy.savedAt };
    }
  };
  type Read = { snapshot: FeedbackSnapshot; stale?: number };
  let inflight: { key: string; at: number; promise: Promise<Read> } | null = null;
  const readShared = (selected: string, query: string): Promise<Read> => {
    const key = `${selected}\n${query}`;
    if (inflight && inflight.key === key && now() - inflight.at < JOIN_WITHIN_MS) return inflight.promise;
    const entry = { key, at: now(), promise: read(selected, query) };
    inflight = entry;
    const clear = () => {
      if (inflight === entry) inflight = null;
    };
    entry.promise.then(clear, clear);
    return entry.promise;
  };
  /** The page's read: live, except that a cold open whose live read is slow gets the saved copy first. */
  const readForPage = async (selected: string, query: string): Promise<Read & { refreshing?: true }> => {
    const live = readShared(selected, query);
    const settled = live.then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    let outcome: Awaited<typeof settled> | null;
    if (options?.coldStart?.()) {
      outcome = await Promise.race([settled, new Promise<null>((resolve) => setTimeout(() => resolve(null), REFRESH_AFTER_MS))]);
      if (outcome === null) {
        await copyLoaded;
        if (copy) return { snapshot: replay(copy, selected), stale: copy.savedAt, refreshing: true };
        outcome = await settled;
      }
    } else {
      outcome = await settled;
    }
    if ('error' in outcome) throw outcome.error;
    return outcome.value;
  };
  return {
    async call(method: string, args: readonly unknown[]): Promise<unknown> {
      try {
        switch (method) {
          case 'feedback.Snapshot': {
            // A pending landing names the thread to read, whatever the page last had open.
            const selected = pending?.thread ?? (typeof args[0] === 'string' ? args[0] : '');
            const query = pending ? '' : typeof args[1] === 'string' ? args[1].trim() : '';
            const { snapshot, stale, refreshing } = await readForPage(selected, query);
            const view: FeedbackPageView = { ...snapshot, theme: scheme(), canOpenGit: false, canManage: !!ops.manage, canPick: !!ops.pick };
            if (outbox) {
              await outbox.ready;
              if (outbox.size() > 0) view.queued = outbox.list().map((q) => ({ ask: q.askId, at: q.at }));
              const refused = outbox.takeUnsent();
              if (refused.length > 0) view.unsent = refused.map((u) => ({ ask: u.askId, reason: u.reason }));
              // A live read proves the Mac answers: what waits for it goes now (the root bridge also tries on its own).
              if (!stale && outbox.size() > 0) void outbox.flush();
            }
            if (stale) {
              view.stale = stale;
              if (refreshing) view.refreshing = true;
              return view; // the landing stays pending until a live read can honour it
            }
            if (pending) {
              view.focus = pending;
              pending = undefined;
            }
            return view;
          }
          case 'feedback.Answer': {
            const [askId, answers, attachments, context] = args;
            if (typeof askId !== 'string' || typeof answers !== 'object' || answers === null) throw new Error('Bad request.');
            const request: FeedbackAnswerRequest = { answers: answers as Record<string, FeedbackAnswer> };
            if (Array.isArray(attachments) && attachments.length > 0) request.attachments = attachments as NonNullable<FeedbackAnswerRequest['attachments']>;
            if (Array.isArray(context) && context.length > 0) {
              const refs = context.map((ref) => feedbackContextRefSchema.safeParse({ kind: (ref as { kind?: unknown })?.kind, name: (ref as { name?: unknown })?.name }));
              if (refs.some((r) => !r.success)) throw new Error('Bad request.');
              request.context = refs.flatMap((r) => (r.success ? [r.data] : []));
            }
            try {
              await ops.answer(askId, request);
            } catch (error) {
              // No route to the Mac: keep the answer here and let the page know, instead of losing what was typed.
              if (outbox && isUnreachable(error)) {
                outbox.enqueue(askId, request);
                throw new Error(`${QUEUED_MARK}Saved on this phone. It goes out when your Mac is reachable.`);
              }
              throw error;
            }
            return null;
          }
          case 'feedback.End': {
            if (typeof args[0] !== 'string') throw new Error('Bad request.');
            await ops.end(args[0]);
            outbox?.cancel(args[0]);
            return null;
          }
          case 'feedback.CancelQueued': {
            if (typeof args[0] !== 'string') throw new Error('Bad request.');
            outbox?.cancel(args[0]);
            return null;
          }
          case 'feedback.PickContext': {
            const [thread, kind, query] = args;
            if (!ops.pick) throw new Error('This Mac does not offer the file picker to the phone.');
            if (typeof thread !== 'string' || (kind !== 'files' && kind !== 'skills') || typeof query !== 'string') throw new Error('Bad request.');
            return ops.pick(thread, kind, query);
          }
          case 'feedback.Thumbnails': {
            // No thumbnails (an older Host, a failed read) is no tiles, not an error: the page keeps its image count.
            if (!ops.thumbnails || typeof args[0] !== 'string') return [];
            return ops.thumbnails(args[0]).catch(() => []);
          }
          case 'feedback.DeleteThreads': {
            const ids = args[0];
            if (!ops.manage) throw new Error('This Mac does not manage Feedback from the phone.');
            if (!Array.isArray(ids) || ids.length === 0 || ids.some((id) => typeof id !== 'string')) throw new Error('Bad request.');
            return ops.manage.deleteThreads(ids as string[]);
          }
          case 'feedback.Cleanup': {
            const [days, dryRun] = args;
            if (!ops.manage) throw new Error('This Mac does not manage Feedback from the phone.');
            if (typeof days !== 'number' || !Number.isInteger(days) || days < 1) throw new Error('Bad request.');
            return ops.manage.cleanup(days, dryRun === true);
          }
          case 'feedback.SetRetention': {
            const days = args[0];
            if (!ops.manage) throw new Error('This Mac does not manage Feedback from the phone.');
            if (typeof days !== 'number' || !Number.isInteger(days) || days < 0) throw new Error('Bad request.');
            await ops.manage.setRetention(days);
            return null;
          }
          case 'feedback.OpenProject':
            throw new Error('Open the project on the Mac.');
          default:
            throw new Error(`${method} is not available on the phone.`);
        }
      } catch (error) {
        throw new Error(feedbackFailureText(error));
      }
    },
  };
}
