// [INPUT]: the paired Host's Feedback endpoints (GET /api/v3/feedback, POST …/asks/{id}/answer|end; needs `capabilities.feedback`)
//          and the optional `thread` / `ask` params of a notification tap.
// [OUTPUT]: Feedback — a stack screen (Settings → Agents → Feedback, the Chats banner, or a tap on an Agent-question
//           notification) that is the desktop's own Feedback page: Agents' questions grouped into threads per project and
//           Agent, the answer form last in a thread's timeline.
// [POS]: Third client of the desktop Feedback inbox (2026-11-09 design). The WebView stays up once shown (a dead route never unmounts it). The Mac's broker owns every thread and Ask; this
//        screen embeds the shared page (the same bundle as Chat, `route: 'feedback'`) and `features/feedback/controller`
//        answers its `feedback.*` calls from the Host. No Mac path and no conversation reaches the phone: "Open project"
//        is a Mac action and is not drawn. The bar is the app's (2026-11-15): the page reports the open thread (`feedback.Nav`) for the
//        bar's title, Back goes thread → list inside the page before it leaves the screen, and an "open in browser" button opens the Mac's web entry.
// [PROTOCOL]: 变更时更新此头部，然后检查 ../CLAUDE.md
import { useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Linking, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ChatPageView } from '@/components/chat/chat-page-view';
import { EmptyState } from '@/components/empty-state';
import { KeyboardInset } from '@/components/keyboard-inset';
import { Fade } from '@/components/motion';
import { Screen } from '@/components/screen';
import { ListSkeleton } from '@/components/skeletons';
import type { FeedbackCache } from '@/features/feedback/cache';
import { createFeedbackController } from '@/features/feedback/controller';
import { feedbackOutbox } from '@/features/feedback/outbox-bridge';
import { useBootstrapV3 } from '@/features/host/queries-v3';
import { loadFeedbackCache, saveFeedbackCache } from '@/lib/feedback-cache-storage';
import { useHostV3 } from '@/lib/host-v3-provider';
import { useBackHandler } from '@/lib/use-back-handler';
import { IconExternalLink, IconInbox } from '@/theme/glyphs';
import { activeScheme, colors } from '@/theme/tokens';

export default function FeedbackScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { client, activeId } = useHostV3();
  const bootstrap = useBootstrapV3();
  const params = useLocalSearchParams<{ thread?: string; ask?: string }>();
  const [readyFor, setReadyFor] = useState<string | null>(null);
  // The saved copy of this Mac's inbox (undefined = still reading the file): what an open shows while the Mac cannot be
  // reached, with the capabilities it was last served under so the page keeps its buttons.
  const [saved, setSaved] = useState<FeedbackCache | null | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    setSaved(undefined);
    if (activeId) void loadFeedbackCache(activeId).then((copy) => alive && setSaved(copy));
    else setSaved(null);
    return () => {
      alive = false;
    };
  }, [activeId]);
  // The page opens at once, whatever the network: it does not wait for the bootstrap. A saved copy (kept fresh by
  // `FeedbackPrefetchBridge`) is what it shows until the Mac's own answer replaces it, and with none it shows its own
  // "can't reach your Mac" note and keeps reading. Only a Mac that says it has no Feedback ends that.
  const served = bootstrap.data ? bootstrap.data.capabilities.feedback === true : true;
  const manageable = bootstrap.data ? bootstrap.data.capabilities.feedbackManage === true : (saved?.caps.manage ?? false);
  const pickable = bootstrap.data ? bootstrap.data.capabilities.feedbackContext === true : (saved?.caps.context ?? false);
  // A landing is a link's thread + ask. Only a new link changes the params (moving inside the page never does), so a
  // link tapped while this screen is already open (a warm start from a Feishu message) re-seats it, nothing else does.
  const landingKey = params.thread ? `${params.thread}:${params.ask ?? ''}` : '';
  const landing = useMemo(() => (params.thread ? { thread: params.thread, ask: params.ask ?? '' } : undefined), [params.thread, params.ask]);
  const ready = readyFor === landingKey;
  // The landing a live read already delivered: a controller rebuilt by a network switch must not deliver it again, or the
  // page would jump back to the thread a notification once named.
  const landingDelivered = useRef('');
  // Whether the page has shown any read yet: only a page that has nothing may be given the saved copy for a slow first
  // read (a controller rebuilt by a network switch must not move a page that already shows live data back to the copy).
  const viewShown = useRef(false);
  // The Mac whose page has been up. Once it is, a dead route (a new client, a bootstrap retry, a failed read) never takes
  // the WebView down: it holds what the user is typing, and the page shows its own "can't reach your Mac" banner.
  const [pageFor, setPageFor] = useState<string | null>(null);
  const lastController = useRef<ReturnType<typeof createFeedbackController> | null>(null);
  // The bar belongs to the app: the page reports the open thread (`feedback.Nav`, narrow screens only while the thread screen
  // is up) for the bar's title, and the bar's Back goes to the page's list first (`backSignal`) before it leaves the screen.
  const [openThread, setOpenThread] = useState<{ id: string; title: string } | null>(null);
  const [backSignal, setBackSignal] = useState(0);
  useBackHandler(openThread !== null, () => setBackSignal((n) => n + 1));
  // The Mac's web entry, as its last live read named it: the bar's "open in browser" button.
  const [webUrl, setWebUrl] = useState('');
  useEffect(() => {
    setOpenThread(null);
    setWebUrl('');
    viewShown.current = false;
  }, [activeId]);

  const controller = useMemo(() => {
    if (!client) return null;
    return createFeedbackController(
      {
        snapshot: (thread, query) => client.feedback(thread || undefined, query || undefined),
        answer: async (askId, request) => {
          await client.feedbackAnswer(askId, request);
          void queryClient.invalidateQueries({ queryKey: ['v3', 'feedback'] });
        },
        end: async (askId) => {
          await client.feedbackEnd(askId);
          void queryClient.invalidateQueries({ queryKey: ['v3', 'feedback'] });
        },
        thumbnails: manageable ? (askId) => client.feedbackThumbnails(askId) : undefined,
        pick: pickable ? (thread, kind, query) => client.feedbackPick(thread, kind, query) : undefined,
        manage: manageable
          ? {
              deleteThreads: async (ids) => {
                const deleted = await client.feedbackDelete(ids);
                void queryClient.invalidateQueries({ queryKey: ['v3', 'feedback'] });
                return deleted;
              },
              cleanup: async (days, dryRun) => {
                const count = await client.feedbackCleanup(days, dryRun);
                if (!dryRun) void queryClient.invalidateQueries({ queryKey: ['v3', 'feedback'] });
                return count;
              },
              setRetention: (days) => client.feedbackRetention(days),
            }
          : undefined,
      },
      activeScheme,
      landingDelivered.current === landingKey ? undefined : landing,
      activeId ? { load: async () => saved ?? loadFeedbackCache(activeId), save: (copy) => void saveFeedbackCache(activeId, copy), caps: { manage: manageable, context: pickable } } : undefined,
      activeId ? feedbackOutbox(activeId) : undefined,
      { coldStart: () => !viewShown.current },
    );
    // `saved` only seeds the first read of the file; the controller keeps its own copy after that.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, queryClient, landing, manageable, pickable, activeId]);
  if (controller) lastController.current = controller;

  const refused = !!bootstrap.data && !served;
  const keepPage = pageFor === activeId && !refused;
  const pageController = controller ?? (keepPage ? lastController.current : null);
  const pageUp = !!controller && !refused;
  useEffect(() => {
    if (activeId && pageUp && pageFor !== activeId) setPageFor(activeId);
  }, [activeId, pageUp, pageFor]);

  let body: React.ReactNode;
  if (refused) {
    body = <EmptyState icon={IconInbox} title="No Feedback on this Mac" text="Update Solco on the computer to receive Agent questions here." action="Back" onAction={() => router.back()} />;
  } else if (!pageController) {
    body = <ListSkeleton />;
  } else {
    body = (
      <View key={landingKey} style={{ flex: 1 }}>
        <Fade style={StyleSheet.absoluteFill}>
          <ChatPageView
            route="feedback"
            state={null}
            conversationId="feedback"
            backSignal={backSignal}
            onCall={(method, args) => {
              if (method === 'feedback.Nav') {
                const [id, title] = args;
                setOpenThread(typeof id === 'string' && id ? { id, title: typeof title === 'string' ? title : '' } : null);
                return Promise.resolve(null);
              }
              return pageController.call(method, args).then((value) => {
                if (method === 'feedback.Snapshot') {
                  viewShown.current = true;
                  const read = value as { focus?: unknown; webUrl?: unknown } | null;
                  if (read?.focus) landingDelivered.current = landingKey;
                  if (typeof read?.webUrl === 'string') setWebUrl((prev) => (prev === read.webUrl ? prev : (read.webUrl as string)));
                }
                return value;
              });
            }}
            onReady={() => setReadyFor(landingKey)}
          />
        </Fade>
        {!ready ? (
          <Fade style={StyleSheet.absoluteFill}>
            <View accessibilityRole="progressbar" accessibilityLabel="Loading feedback" pointerEvents="none" style={{ flex: 1, backgroundColor: colors.canvas }}>
              <ListSkeleton />
            </View>
          </Fade>
        ) : null}
      </View>
    );
  }

  return (
    <Screen
      back={openThread ? () => setBackSignal((n) => n + 1) : true}
      title={openThread?.title || 'Feedback'}
      actions={webUrl ? [{ icon: IconExternalLink, label: 'Open in browser', onPress: () => void Linking.openURL(browserLink(webUrl, openThread?.id)) }] : undefined}>
      {/* Edge-to-edge Android never resizes the window: the answer field would sit under the keyboard (Chat does the same). */}
      <SafeAreaView edges={['bottom']} style={{ flex: 1, backgroundColor: colors.canvas }}>
        <KeyboardInset>{body}</KeyboardInset>
      </SafeAreaView>
    </Screen>
  );
}

/** The web entry's address for the thread that is open (ids ride in the fragment, like the Mac's own links). */
function browserLink(base: string, thread?: string): string {
  const root = base.replace(/\/+$/, '');
  return thread ? `${root}/#thread=${encodeURIComponent(thread)}` : `${root}/`;
}
