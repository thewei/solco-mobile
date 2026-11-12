// [INPUT]: the browser's localStorage.
// [OUTPUT]: `loadFeedbackOutbox(hostId)` / `saveFeedbackOutbox(hostId, items)` / `forgetFeedbackOutbox(hostId)` — same contract as the native module.
// [POS]: Web/PWA twin of `feedback-outbox-storage.ts`.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
import { parseQueue, serializeQueue, type QueuedAnswer } from '@/features/feedback/outbox';

const key = (hostId: string) => `solco.feedbackOutbox.${hostId.slice(0, 64)}`;

export async function loadFeedbackOutbox(hostId: string): Promise<QueuedAnswer[]> {
  try {
    return parseQueue(globalThis.localStorage?.getItem(key(hostId)));
  } catch {
    return [];
  }
}

export async function forgetFeedbackOutbox(hostId: string): Promise<void> {
  try {
    globalThis.localStorage?.removeItem(key(hostId));
  } catch {
    // nothing to remove
  }
}

export async function saveFeedbackOutbox(hostId: string, items: QueuedAnswer[]): Promise<void> {
  try {
    if (items.length === 0) return await forgetFeedbackOutbox(hostId);
    globalThis.localStorage?.setItem(key(hostId), serializeQueue(items));
  } catch {
    // private mode / quota: nothing to keep
  }
}
