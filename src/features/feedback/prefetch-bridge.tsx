// [INPUT]: the active Host client (`useHostV3`), the v3 query cache (the last bootstrap's capabilities), the app's foreground
//          state, the system network state, and the per-Mac saved copy of `lib/feedback-cache-storage`.
// [OUTPUT]: `FeedbackPrefetchBridge` (mounted once in the root layout).
// [POS]: loads the Feedback inbox before the person opens it: on launch, on every new route (a network switch builds a new
//        client), on return to the foreground and when the system reports a network, it reads the inbox once and saves it as
//        the Mac's copy (`features/feedback/prefetch`); on a dead route it keeps trying (5 s, 15 s, then every 30 s) so the
//        data is there the moment the network is. While the Feedback screen is open its own controller does this.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
// Invariants: a no-op until a Mac is paired and its Host advertises Feedback (or has not been asked yet); one copy per Mac,
//             written only through the Mac's own client; no content is logged.
import { useQueryClient } from '@tanstack/react-query';
import { usePathname } from 'expo-router';
import { useEffect, useRef } from 'react';
import { AppState, Platform } from 'react-native';

import { createFeedbackPrefetch } from '@/features/feedback/prefetch';
import { loadFeedbackCache, saveFeedbackCache } from '@/lib/feedback-cache-storage';
import { useHostV3 } from '@/lib/host-v3-provider';

interface BootstrapCaps {
  capabilities?: { feedback?: boolean; feedbackManage?: boolean; feedbackContext?: boolean };
}

export function FeedbackPrefetchBridge() {
  const { client, activeId } = useHostV3();
  const queryClient = useQueryClient();
  const pathname = usePathname();
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;

  useEffect(() => {
    if (!client || !activeId) return;
    const prefetch = createFeedbackPrefetch({
      read: (thread) => client.feedback(thread),
      load: () => loadFeedbackCache(activeId),
      save: (copy) => void saveFeedbackCache(activeId, copy),
      caps: () => {
        const capabilities = queryClient.getQueryData<BootstrapCaps>(['v3', 'bootstrap'])?.capabilities;
        return capabilities ? { served: capabilities.feedback === true, caps: { manage: capabilities.feedbackManage === true, context: capabilities.feedbackContext === true } } : null;
      },
      skip: () => pathnameRef.current === '/feedback',
    });
    prefetch.poke();
    const foreground = AppState.addEventListener('change', (state) => (state === 'active' ? prefetch.poke() : prefetch.pause()));
    let stopped = false;
    let network: { remove(): void } | undefined;
    if (Platform.OS !== 'web') {
      void import('expo-network')
        .then((Network) => {
          if (!stopped) network = Network.addNetworkStateListener((state) => state.isConnected !== false && prefetch.poke());
        })
        .catch(() => undefined);
    }
    return () => {
      stopped = true;
      network?.remove();
      foreground.remove();
      prefetch.dispose();
    };
  }, [client, activeId, queryClient]);

  return null;
}
