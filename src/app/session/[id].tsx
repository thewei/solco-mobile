// [INPUT]: a cataloged session's id (+ title, agent, project from the Sessions row), `GET /sessions/{id}/conversation`
//          (`capabilities.sessionConversation`), the sessions list (to know whether an Agent runs it now), `POST /sessions/{id}/continue`
//          (`capabilities.sessionContinue`) and the Trash (`capabilities.sessionTrash`).
// [OUTPUT]: the history page of an ended session — its transcript through the shared Chat view, read-only (no composer), "Earlier
//           messages" widening the Host's window — with Continue in the top-right and again in ⋮ (Open chat when an Agent
//           runs it now; Move to Trash, with a confirmation, when it does not), a search in the bar (narrows to the messages that say the
//           word), Copy conversation and Share as Markdown (`features/chat/session-export`: only what was said, never tool output).
// [POS]: What a tap on an ended session opens (desktop sidebar parity: running → the pane's Chat, ended → its conversation, then Continue).
//        The Mac states the facts (the transcript, whether it runs); this page only shows them and forwards the two actions through the
//        same paths the Sessions row sheet uses (`useContinueSession`, `trashSession`). Nothing here writes to the session.
// [PROTOCOL]: 变更时更新此头部，然后检查 ../CLAUDE.md
import { useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import * as Clipboard from 'expo-clipboard';
import { Share, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { NativeChatView } from '@/components/chat/native-chat-view';
import { EmptyState } from '@/components/empty-state';
import { Menu, MenuItem, MenuRule } from '@/components/menu';
import { Fade, Skeleton } from '@/components/motion';
import { Screen, type BarAction } from '@/components/screen';
import { SearchField } from '@/components/search-field';
import { useToast } from '@/components/toast';
import { createNativeChatController } from '@/features/chat/chat-controller';
import type { ChatViewModel } from '@/features/chat/chat-view-model';
import { asSessionHistory, nextSessionLimit, sessionChatId, sessionHistoryFrame, sessionHistoryOps } from '@/features/chat/session-history';
import { conversationMarkdown, searchTurns } from '@/features/chat/session-export';
import { flattenPanes, paneRoute } from '@/features/host/pane-model';
import { useHostInstance, useHostSessions, useSessionConversation, useTreeV3 } from '@/features/host/queries-v3';
import { sessionAgentName, sessionTitle, trashFailureMessage } from '@/features/host/sessions-model';
import { useContinueSession } from '@/features/host/use-continue-session';
import { confirmAction, showNotice } from '@/lib/confirm-action';
import { HostV3Error } from '@/lib/host-client-v3';
import { useHostV3 } from '@/lib/host-v3-provider';
import { IconAlertTriangle, IconDotsVertical, IconHistory, IconMessage, IconPlayerPlay, IconSearch, IconWifiOff } from '@/theme/glyphs';
import { colors, radii, spacing } from '@/theme/tokens';

export default function SessionHistoryScreen() {
  const params = useLocalSearchParams<{ id: string; title?: string; agent?: string; project?: string }>();
  const id = params.id ?? '';
  const router = useRouter();
  const queryClient = useQueryClient();
  const { client, connection } = useHostV3();
  const { bootstrap, instance } = useHostInstance();
  const tree = useTreeV3(instance);
  const caps = bootstrap.data?.capabilities;
  const conversationServed = caps?.sessionConversation === true;
  const trashServed = caps?.sessionTrash === true;
  const chatServed = caps?.chat === true;
  const hostName = connection?.name || bootstrap.data?.hostName || 'your computer';

  // The list answers "does an Agent run it now" (the desktop's exact-identity match); it is shared with the Sessions tab's cache.
  const listed = useHostSessions(true, '').data?.sessions.find((row) => row.id === id);
  const running = listed?.running;
  const title = sessionTitle({ title: listed?.title ?? params.title ?? '' });
  const agent = listed?.agent ?? params.agent ?? '';
  const project = listed?.project ?? params.project;

  const [limit, setLimit] = useState<number | undefined>(undefined);
  const conversation = useSessionConversation(id, conversationServed, limit);
  const [model, setModel] = useState<ChatViewModel | null>(null);
  const [pageReady, setPageReady] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [trashing, setTrashing] = useState(false);
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState('');
  const { toast, show } = useToast();

  const controller = useMemo(() => createNativeChatController(sessionChatId(id), sessionHistoryOps(() => setLimit(nextSessionLimit)), setModel), [id]);
  useEffect(() => () => controller.dispose(), [controller]);
  const data = conversation.data;
  useEffect(() => {
    if (data) controller.feed({ phase: 'live', frame: sessionHistoryFrame(data) });
  }, [controller, data]);

  const { served: continueServed, continuing, resume } = useContinueSession((message) => showNotice('Can’t continue', message));

  const openRunning = () => {
    if (!running || !chatServed) return;
    const pane = tree.data?.instance === running.instance ? flattenPanes(tree.data.workspaces).find((item) => item.pane.paneId === running.paneId)?.pane : undefined;
    router.replace(pane ? paneRoute(pane, running.instance, true) : { pathname: '/chat/[paneId]', params: { paneId: running.paneId, instance: running.instance, title } });
  };

  const moveToTrash = () => {
    confirmAction({
      title: 'Move to Trash?',
      message: 'The conversation leaves the Sessions list. Put it back from Sessions › Trash.',
      confirmLabel: 'Move to Trash',
      destructive: true,
      onConfirm: () => {
        if (!client || trashing) return;
        setTrashing(true);
        client
          .trashSession(id)
          .then(() => {
            void queryClient.invalidateQueries({ queryKey: ['v3', 'sessions'] });
            void queryClient.invalidateQueries({ queryKey: ['v3', 'sessions-trash'] });
            if (router.canGoBack()) router.back();
            else router.replace('/');
          })
          .catch((cause: unknown) => showNotice('Can’t move to Trash', trashFailureMessage(cause)))
          .finally(() => setTrashing(false));
      },
    });
  };

  // A search narrows the transcript to the messages that say the word; the Host's window is what is searched.
  const words = query.trim();
  const shownModel = useMemo(() => {
    if (!model) return null;
    if (!searching || words === '') return asSessionHistory(model);
    const { hasOlder, ...rest } = model;
    void hasOlder;
    return asSessionHistory({ ...rest, turns: searchTurns(model.turns, words) });
  }, [model, searching, words]);
  const closeSearch = () => {
    setSearching(false);
    setQuery('');
  };
  const copyAll = () => {
    if (!data) return;
    void Clipboard.setStringAsync(conversationMarkdown(title, data.turns)).then(() => show('Conversation copied'));
  };
  const shareAll = () => {
    if (!data) return;
    void Share.share({ title, message: conversationMarkdown(title, data.turns) }).catch(() => undefined);
  };

  const failure = conversation.error instanceof HostV3Error ? conversation.error : conversation.error ? new HostV3Error('transport', String(conversation.error)) : null;
  const canContinue = continueServed && !running;
  const canOpenRunning = running !== undefined && chatServed;
  const choose = (action: () => void) => () => {
    setMenuOpen(false);
    action();
  };

  let body: React.ReactNode;
  if (!conversationServed && bootstrap.data !== undefined) {
    body = <EmptyState icon={IconAlertTriangle} title="History isn’t available here" text="Update Solco on the computer." action="Back" onAction={() => router.back()} />;
  } else if (failure && data === undefined) {
    body =
      failure.code === 'unknown_session' ? (
        <EmptyState icon={IconHistory} title="This session is no longer listed" text="It was moved or deleted." action="Back" onAction={() => router.back()} />
      ) : failure.code === 'no_conversation' ? (
        <EmptyState icon={IconAlertTriangle} title="Can’t read this conversation" text="Its file is missing." action="Back" onAction={() => router.back()} />
      ) : (
        <EmptyState icon={IconWifiOff} title="Can’t read this conversation" text="Check the connection." action="Try again" onAction={() => void conversation.refetch()} />
      );
  } else if (searching && words !== '' && shownModel && shownModel.turns.length === 0) {
    body = <EmptyState icon={IconSearch} title="No message says that" />;
  } else if (data && data.turns.length === 0) {
    body = <EmptyState icon={IconHistory} title="Nothing was said" />;
  } else {
    body = (
      <View style={{ flex: 1 }}>
        {model && data ? (
          <Fade style={StyleSheet.absoluteFill}>
            <NativeChatView state={shownModel ?? asSessionHistory(model)} controller={controller} conversationId={sessionChatId(id)} onReady={() => setPageReady(true)} />
          </Fade>
        ) : null}
        {!pageReady ? (
          <Fade style={StyleSheet.absoluteFill}>
            <View accessibilityRole="progressbar" accessibilityLabel="Loading conversation" pointerEvents="none" style={{ flex: 1, padding: spacing.screen, gap: 14, backgroundColor: colors.canvas }}>
              <View style={{ alignSelf: 'flex-end', width: '72%' }}>
                <Skeleton height={64} radius={radii.bubble} />
              </View>
              <Skeleton width="90%" height={16} />
              <Skeleton width="76%" height={16} />
              <Skeleton width="58%" height={16} />
            </View>
          </Fade>
        ) : null}
      </View>
    );
  }

  const actions: BarAction[] = [];
  if (canContinue) actions.push({ icon: IconPlayerPlay, label: continuing === id ? 'Continuing…' : 'Continue', onPress: () => void resume({ id, title }) });
  else if (canOpenRunning) actions.push({ icon: IconMessage, label: 'Open chat', onPress: openRunning });
  if (data && !searching) actions.push({ icon: IconSearch, label: 'Search in conversation', onPress: () => setSearching(true) });
  if (canContinue || canOpenRunning || data || (trashServed && !running)) actions.push({ icon: IconDotsVertical, label: 'More', onPress: () => setMenuOpen(true) });

  const subtitle = [agent ? sessionAgentName(agent) : '', project ?? ''].filter(Boolean).join(' · ');
  const bodyEdges = body && failure && data === undefined ? [] : (['bottom'] as const);

  return (
    <Screen back={searching ? closeSearch : true} title={title} subtitle={subtitle || undefined} bar={searching ? <SearchField value={query} onChangeText={setQuery} placeholder="Search this conversation" /> : undefined} actions={searching ? [] : actions}>
      <SafeAreaView edges={bodyEdges} style={{ flex: 1, backgroundColor: colors.canvas }}>
        <Fade style={{ flex: 1 }}>{body}</Fade>
      </SafeAreaView>
      <Menu visible={menuOpen} onClose={() => setMenuOpen(false)}>
        {canContinue ? <MenuItem label={continuing === id ? `Starting on ${hostName}…` : 'Continue'} onPress={choose(() => void resume({ id, title }))} /> : null}
        {canOpenRunning ? <MenuItem label="Open chat" onPress={choose(openRunning)} /> : null}
        {data ? <MenuItem label="Copy conversation" onPress={choose(copyAll)} /> : null}
        {data ? <MenuItem label="Share as Markdown" onPress={choose(shareAll)} /> : null}
        {trashServed && !running ? <MenuRule /> : null}
        {trashServed && !running ? <MenuItem label="Move to Trash" danger onPress={choose(moveToTrash)} /> : null}
      </Menu>
      {toast}
    </Screen>
  );
}
