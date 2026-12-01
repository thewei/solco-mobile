// [INPUT]: the paired Macs and the active Host client (`useHostV3`), the v3 query cache, the app's foreground state, and the
//          per-Mac file storage of `lib/feedback-outbox-storage`.
// [OUTPUT]: `FeedbackOutboxBridge` (mounted once in the root layout) and `feedbackOutbox(hostId)` — the one queue of Feedback
//           answers per paired Mac, shared by the bridge and the Feedback screen's controller.
// [POS]: the app-level owner of "an answer pressed Send on is delivered once the Mac answers", whatever screen is open. It
//        flushes the active Mac's queue when the client changes (a network switch builds a new one), when the system
//        reports a network, when the app returns to the foreground, 3 s after an answer is queued and every 15 s while one
//        waits; a delivery refreshes the Feedback queries and — unless the person is looking at Feedback — raises a fixed
//        notification (`outbox-notice.ts`: sent / refused). `useFeedbackQueued` is the Chats banner's number. No OS-level
//        background task: while the app process is alive (the keep-alive service holds it) it delivers.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
// Invariants: a queue only ever sends through the client of its own Mac, never another's; unpairing a Mac deletes its queue;
//             everything here is a no-op until a Mac is paired; no answer text is logged.
import { useQueryClient } from '@tanstack/react-query';
import { usePathname } from 'expo-router';
import * as Notifications from 'expo-notifications';
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { AppState, Platform } from 'react-native';

import { createFeedbackOutbox, type FeedbackOutbox } from '@/features/feedback/outbox';
import { outboxNotices } from '@/features/feedback/outbox-notice';
import { ATTENTION_CHANNEL } from '@/features/host/attention';
import { HostV3Error, type HostClientV3 } from '@/lib/host-client-v3';
import { hostId } from '@/lib/host-book';
import { forgetFeedbackOutbox, loadFeedbackOutbox, saveFeedbackOutbox } from '@/lib/feedback-outbox-storage';
import { useHostV3 } from '@/lib/host-v3-provider';

interface Entry {
  outbox: FeedbackOutbox;
  client: HostClientV3 | null;
}

const entries = new Map<string, Entry>();

/** The queue of a paired Mac (created, and read from disk, on first use). */
export function feedbackOutbox(id: string): FeedbackOutbox {
  let entry = entries.get(id);
  if (!entry) {
    const created: Entry = { client: null, outbox: undefined as unknown as FeedbackOutbox };
    created.outbox = createFeedbackOutbox({
      load: () => loadFeedbackOutbox(id),
      save: (items) => void saveFeedbackOutbox(id, items),
      // The current client at the moment of sending: a network switch replaces it, the queue must follow.
      send: (askId, request) => (created.client ? created.client.feedbackAnswer(askId, request) : Promise.reject(new HostV3Error('transport', 'Not connected'))),
    });
    entries.set(id, created);
    entry = created;
  }
  return entry.outbox;
}

/** How many answers wait on this phone for the active Mac (the Chats banner's number; re-renders as the queue changes). */
export function useFeedbackQueued(): number {
  const { activeId } = useHostV3();
  const subscribe = useCallback((listener: () => void) => (activeId ? feedbackOutbox(activeId).subscribe(listener) : () => {}), [activeId]);
  return useSyncExternalStore(subscribe, () => (activeId ? feedbackOutbox(activeId).size() : 0));
}

const QUEUED_RETRY_MS = 3_000;
const WAITING_RETRY_MS = 15_000;

export function FeedbackOutboxBridge() {
  const { client, activeId, hosts } = useHostV3();
  const queryClient = useQueryClient();
  // Who left the Feedback screen is told by a notification that an answer went out (or could not); who is looking is not.
  const pathname = usePathname();
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;

  // Unpairing a Mac deletes its queue with it.
  const paired = hosts.map(hostId).join('\n');
  useEffect(() => {
    const ids = new Set(paired.split('\n'));
    for (const id of [...entries.keys()]) {
      if (ids.has(id)) continue;
      const entry = entries.get(id);
      entries.delete(id);
      if (entry) for (const item of entry.outbox.list()) entry.outbox.cancel(item.askId);
      void forgetFeedbackOutbox(id);
    }
  }, [paired]);

  useEffect(() => {
    if (!activeId || !client) return;
    const outbox = feedbackOutbox(activeId);
    const entry = entries.get(activeId)!;
    entry.client = client;
    let soon: ReturnType<typeof setTimeout> | undefined;
    let running = false;
    const run = () => {
      if (running || outbox.size() === 0) return;
      running = true;
      const refusedBefore = outbox.unsentCount();
      void outbox
        .flush()
        .then((delivered) => {
          if (delivered.length > 0) void queryClient.invalidateQueries({ queryKey: ['v3', 'feedback'] });
          if (Platform.OS === 'web' || (AppState.currentState === 'active' && pathnameRef.current === '/feedback')) return;
          for (const { identifier, title, body, data } of outboxNotices(delivered.length, Math.max(0, outbox.unsentCount() - refusedBefore))) {
            void Notifications.scheduleNotificationAsync({ identifier, content: { title, body, data }, trigger: { channelId: ATTENTION_CHANNEL } }).catch(() => undefined);
          }
        })
        .finally(() => {
          running = false;
        });
    };
    void outbox.ready.then(run); // a new client (a network switch) or a fresh launch: whatever waits is tried at once
    const off = outbox.subscribe(() => {
      if (outbox.size() > 0 && soon === undefined) soon = setTimeout(() => { soon = undefined; run(); }, QUEUED_RETRY_MS);
    });
    const foreground = AppState.addEventListener('change', (state) => state === 'active' && run());
    const timer = setInterval(run, WAITING_RETRY_MS);
    // Coming back on a network is the moment to send, not the next 15 s tick (going offline is not: nothing can answer).
    let stopped = false;
    let network: { remove(): void } | undefined;
    if (Platform.OS !== 'web') {
      void import('expo-network')
        .then((Network) => {
          if (!stopped) network = Network.addNetworkStateListener((state) => state.isConnected !== false && run());
        })
        .catch(() => undefined);
    }
    return () => {
      stopped = true;
      network?.remove();
      if (entry.client === client) entry.client = null;
      if (soon) clearTimeout(soon);
      clearInterval(timer);
      foreground.remove();
      off();
    };
  }, [client, activeId, queryClient]);

  return null;
}
