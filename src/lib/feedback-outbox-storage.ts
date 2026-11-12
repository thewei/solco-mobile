// [INPUT]: expo-file-system (the app's private document folder), imported lazily so nothing here needs a native module at test time.
// [OUTPUT]: `loadFeedbackOutbox(hostId)` / `saveFeedbackOutbox(hostId, items)` / `forgetFeedbackOutbox(hostId)` (unpairing a Mac) — the Feedback answers waiting for the Mac, per paired Mac, across app restarts.
// [POS]: native twin (`feedback-outbox-storage.web.ts` is the browser one). The answer text the person typed, in the app's
//        private folder, until the Host takes it; not SecureStore (too large, not a credential).
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
// Invariants: every failure is swallowed (an unreadable file means an empty queue; a failed write keeps the in-memory queue);
//             nothing here is logged; an empty queue deletes the file.
import { parseQueue, serializeQueue, type QueuedAnswer } from '@/features/feedback/outbox';

const fileName = (hostId: string) => `feedback-outbox-${hostId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64)}.json`;

async function file(hostId: string) {
  const { File, Paths } = await import('expo-file-system');
  return new File(Paths.document, fileName(hostId));
}

export async function loadFeedbackOutbox(hostId: string): Promise<QueuedAnswer[]> {
  try {
    const f = await file(hostId);
    return f.exists ? parseQueue(await f.text()) : [];
  } catch {
    return [];
  }
}

export async function forgetFeedbackOutbox(hostId: string): Promise<void> {
  try {
    const f = await file(hostId);
    if (f.exists) f.delete();
  } catch {
    // an unreadable file only means an old queue stays until the app data is cleared
  }
}

export async function saveFeedbackOutbox(hostId: string, items: QueuedAnswer[]): Promise<void> {
  try {
    if (items.length === 0) return await forgetFeedbackOutbox(hostId);
    const f = await file(hostId);
    if (!f.exists) f.create();
    f.write(serializeQueue(items));
  } catch {
    // keep going; the next change saves again
  }
}
