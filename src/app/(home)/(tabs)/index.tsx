// [INPUT]: the paired Go Host's tree (events-hinted through BackgroundBridge's shared socket), the Assistants overview (the Primary
//          row) and the client-local search words and Workspace filter.
// [OUTPUT]: Chats — the home tab: the bar (wordmark, search, filter) over the list in three groups: the pinned Primary Assistant and
//           what needs you (two-line card rows), `Working` (cards) and `Earlier` (one-line rows, fifteen first, the desktop sidebar's own first page; a chat that never ran a turn leads it, marked `New`; it also lists the sessions that ended with no pane left, newest first among the open ones, a tap opening their history page), with the search
//           hit marked in the title, the Type / Host / Workspace filter (Type swaps the list for the plain terminals or the services, the phone's twin of
//           the desktop sidebar's Agents / Terminal / Services views), the extended "New chat" FAB, and the loading / empty / offline /
//           no-match states of designs/mobile-t3-redesign. An agent row opens its Chat (when the Host serves it), any other its terminal.
// [POS]: The Chats tab of the bottom bar and the mobile root screen. Navigation is client-local and never moves the Mac's focus.
//        The old Home's connection line, peek previews, sub-agent fold and inline composer are gone: the FAB opens the New chat
//        screen, the Chat's own drawer lists sub-agents, and a lasting failure is the banner above the last list.
// [PROTOCOL]: 变更时更新此头部，然后检查 ../CLAUDE.md
import { useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { ActivityIndicator, ScrollView, View } from 'react-native';
import { Text } from 'tamagui';

import { Banner } from '@/components/banner';
import { ChatsFilterMenu } from '@/components/chats-filter-menu';
import { EmptyState } from '@/components/empty-state';
import { Fab, useFabCollapse } from '@/components/fab';
import { Fade } from '@/components/motion';
import { OptionSheet } from '@/components/option-sheet';
import { ListRow, MoreButton, Shelf } from '@/components/list-group';
import { pullRefresh } from '@/components/pull-refresh';
import { Screen } from '@/components/screen';
import { SearchField } from '@/components/search-field';
import { ListSkeleton } from '@/components/skeletons';
import { GlyphBadge, ThreadRow } from '@/components/thread-row';
import { useFeedbackQueued } from '@/features/feedback/outbox-bridge';
import { describeConnectFailure } from '@/features/host/connect-failure';
import { blocksScreen, useFailureGrace } from '@/features/host/failure-grace';
import { agoLabel } from '@/features/host/host-card-model';
import { agentAge, flattenPanes, paneRoute, paneTitle, reportsAges, workingAge, type FlatPane } from '@/features/host/pane-model';
import { formatAgoShort } from '@/lib/format-time';
import { useToast } from '@/components/toast';
import { useContinueSession } from '@/features/host/use-continue-session';
import { useClosePane } from '@/features/host/use-close-pane';
import { useTrashSession } from '@/features/host/use-trash-session';
import type { SessionRow } from '@/contracts/host-v3';
import { useHostFeedback, useHostInstance, useHostSessions, usePersonalAgentOverview, useTreeV3 } from '@/features/host/queries-v3';
import { nextSessionsLimit, sessionTitle } from '@/features/host/sessions-model';
import { earlierEntries, earlierWorkspace, sessionInWorkspace, threadMatch, threadSections } from '@/features/host/thread-model';
import { groupByWorkspace, HOME_KIND_LABEL, kindEmptyText, serviceRows, terminalRows, type HomeKind, type ServiceRow } from '@/features/host/home-kind';
import { HostV3Error } from '@/lib/host-client-v3';
import { useHostV3 } from '@/lib/host-v3-provider';
import type { RouteLabel } from '@/lib/route-optimizer';
import { useBackHandler } from '@/lib/use-back-handler';
import { useDebounced } from '@/lib/use-debounced';
import { usePhoneNetwork } from '@/lib/use-phone-network';
import { useNow } from '@/lib/use-now';
import { useChatPrefsStore } from '@/state/chat-prefs-store';
import { IconEdit, IconFilter, IconInbox, IconFilterFilled, IconMessageCircle, IconPlayerPlay, IconSearch, IconServer, IconSparkles, IconSquareX, IconTerminal2, IconTrash, IconWifiOff } from '@/theme/glyphs';
import { colors, type as typeScale } from '@/theme/tokens';

/** How many settled chats the `Earlier` shelf shows before "Show more", and how many each tap adds. */
const EARLIER_PAGE = 15;
const EARLIER_STEP = 20;
/** The list keeps this much clear under its last row so the FAB never covers it. */
const FAB_TAIL = 96;

function shortRouteName(route: RouteLabel | null): string {
  if (!route) return '';
  if (route.route === 'relay') return 'Relay';
  if (route.route === 'tailcat') return 'Tunnel';
  if (route.route === 'p2p') return 'P2P';
  return route.via ?? 'Direct';
}

function ConnectingChip() {
  return (
    <View
      accessibilityLabel="Connecting"
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        height: 18,
        paddingHorizontal: 6,
        borderRadius: 9,
        backgroundColor: colors.surface,
        borderWidth: 1,
        borderColor: colors.border,
        marginLeft: 8,
        flexShrink: 0,
      }}>
      <View style={{ width: 10, height: 10, alignItems: 'center', justifyContent: 'center' }}>
        <ActivityIndicator size="small" color={colors.accentText} style={{ transform: [{ scale: 0.5 }] }} />
      </View>
      <Text color={colors.textMuted} fontSize={10} lineHeight={12} fontWeight="500" numberOfLines={1}>
        Connecting
      </Text>
    </View>
  );
}

function NetworkMeta({
  blocked,
  route,
}: {
  blocked: boolean;
  route: RouteLabel | null;
}) {
  const relayed = route?.route === 'relay' || route?.route === 'tailcat';
  if (!blocked && !relayed) return null;

  const dotColor = blocked ? colors.danger : colors.attention;
  const label = blocked ? 'Offline' : shortRouteName(route) || 'Relay';

  return (
    <View accessibilityLabel={label} style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 1 }}>
      <View style={{ width: 5, height: 5, borderRadius: 2.5, backgroundColor: dotColor }} />
      <Text color={colors.textMuted} fontSize={11} lineHeight={13} fontWeight="400" numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

function Wordmark({
  connecting,
  blocked,
  route,
}: {
  connecting: boolean;
  blocked: boolean;
  route: RouteLabel | null;
}) {
  return (
    <View style={{ flex: 1, minWidth: 0, paddingLeft: 17, paddingRight: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <Text color={colors.text} fontSize={typeScale.appbar.fontSize} lineHeight={typeScale.appbar.lineHeight} fontWeight="700" letterSpacing={-0.2} numberOfLines={1} style={{ flexShrink: 0 }}>
          Solco
        </Text>
        {connecting ? <ConnectingChip /> : null}
      </View>
      <NetworkMeta blocked={blocked} route={route} />
    </View>
  );
}

export default function ChatsScreen() {
  const router = useRouter();
  const { status, connection, route, connectionState } = useHostV3();
  const { bootstrap, instance } = useHostInstance();
  const tree = useTreeV3(instance);
  const now = useNow();
  const network = usePhoneNetwork();
  const fab = useFabCollapse();
  const showAssistants = useChatPrefsStore((state) => state.showAssistants);
  const caps = bootstrap.data?.capabilities;
  const overview = usePersonalAgentOverview(showAssistants && caps?.personalAgent === true);
  // The one Feedback line of Chats: only while an Agent's question waits for an answer (zero resident space otherwise).
  const feedbackWaiting = useHostFeedback(caps?.feedback === true).data?.waiting ?? 0;
  // Answers pressed Send on while the Mac was unreachable, still on this phone: one line until they are delivered.
  const answersQueued = useFeedbackQueued();

  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState('');
  const [filterOpen, setFilterOpen] = useState(false);
  const [kind, setKind] = useState<HomeKind>('agents');
  const [chosenWorkspace, setWorkspaceId] = useState<string | undefined>(undefined);
  // Workspaces folded in the Terminal / Service lists (`kind:workspaceId`); a search or a single chosen Workspace shows everything.
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set());
  const toggleFold = (key: string) =>
    setFolded((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const [earlierShown, setEarlierShown] = useState(EARLIER_PAGE);
  // Ended sessions (no pane any more) join the Earlier shelf, as the desktop sidebar's History rows do; read on demand, never polled.
  const historyServed = caps?.sessions === true && caps?.sessionConversation === true && kind === 'agents';
  const [sessionLimit, setSessionLimit] = useState<number | undefined>(undefined);
  const sessionList = useHostSessions(historyServed, useDebounced(query), sessionLimit);
  // A long-press on a row opens its sheet: an open agent can be closed, an ended session continued or trashed.
  type RowSheet = { pane: FlatPane['pane']; title: string } | { session: SessionRow };
  const [rowSheet, setRowSheet] = useState<RowSheet | null>(null);
  const { toast, show } = useToast();
  const { served: closeServed, close } = useClosePane();
  const { served: continueServed, continuing, resume } = useContinueSession(show, () => setRowSheet(null));
  const { served: trashServed, busy: trashing, trash } = useTrashSession(show);
  // Pull-to-refresh owns the visible spinner; event-driven background refetches stay silent.
  const [refreshing, setRefreshing] = useState(false);
  const refresh = () => {
    setRefreshing(true);
    void Promise.all([bootstrap.refetch(), tree.refetch(), historyServed ? sessionList.refetch() : null]).finally(() => setRefreshing(false));
  };

  const hostName = connection?.name || bootstrap.data?.hostName || 'Solco';
  const error = (bootstrap.error ?? tree.error) as unknown;
  const failure = error ? (error instanceof HostV3Error ? error : new HostV3Error('transport', String(error))) : null;
  // A network change breaks the reads in flight for a moment: the list stays as it was and refills when the new route
  // answers; only a lasting or non-network failure draws the banner (or, with nothing to show, the whole screen).
  const hasData = bootstrap.data !== undefined && (instance === null || tree.data !== undefined);
  const graceElapsed = useFailureGrace(failure !== null && hasData);
  const blocked = failure !== null && blocksScreen({ failure, hasData, graceElapsed });
  const loading = !blocked && (bootstrap.isLoading || (instance !== null && tree.isLoading));
  const failureView = blocked && failure && connection ? describeConnectFailure(failure, { host: connection.host, port: connection.port, network, tunnel: Boolean(connection.tailcat) }) : null;
  const retry = () => {
    void bootstrap.refetch();
    void tree.refetch();
  };

  const workspaces = useMemo(() => tree.data?.workspaces ?? [], [tree.data]);
  // The choice dies with its Workspace (another computer or session was picked).
  const workspaceId = workspaces.some((workspace) => workspace.id === chosenWorkspace) ? chosenWorkspace : undefined;
  const panes = useMemo(() => flattenPanes(workspaces), [workspaces]);
  const agesKnown = useMemo(() => reportsAges(panes), [panes]);
  const sections = useMemo(() => threadSections(panes, { workspaceId, query }), [panes, workspaceId, query]);
  const terminals = useMemo(() => terminalRows(panes, { workspaceId, query }), [panes, workspaceId, query]);
  const services = useMemo(() => serviceRows(panes, { workspaceId, query }), [panes, workspaceId, query]);
  const chatServed = caps?.chat === true;
  const launchKinds = caps?.launch ? (bootstrap.data?.launchKinds ?? []) : [];
  const filtered = workspaceId !== undefined || query.trim() !== '';

  // The Primary Assistant is pinned first (Assistants live in their own page since 2026-11-07); a workspace filter hides it, a search keeps it when its name matches.
  const primary = showAssistants ? overview.data?.assistants.find((row) => row.primary === true) : undefined;
  const showPrimary = showAssistants && primary !== undefined && workspaceId === undefined && (query.trim() === '' || threadMatch(primary.name, query) !== null);
  const asking = primary ? primary.needsYou + primary.approvals : 0;

  const open = (pane: FlatPane['pane']) => {
    if (instance) router.push(paneRoute(pane, instance, chatServed));
  };
  const closeSearch = () => {
    setSearching(false);
    setQuery('');
  };
  useBackHandler(searching, closeSearch);

  const topCount = (showPrimary ? 1 : 0) + sections.needsYou.length;
  // The catalog has no Workspace of its own: a chosen Workspace keeps the sessions whose project folder is its folder (or inside it).
  const history = useMemo(() => {
    const rows = historyServed ? (sessionList.data?.sessions ?? []) : [];
    const chosen = workspaceId === undefined ? undefined : workspaces.find((workspace) => workspace.id === workspaceId);
    return chosen ? rows.filter((row) => sessionInWorkspace(row, chosen)) : rows;
  }, [historyServed, workspaceId, workspaces, sessionList.data]);
  const earlierAll = useMemo(() => earlierEntries(sections.earlier, history), [sections.earlier, history]);
  const earlier = filtered ? earlierAll : earlierAll.slice(0, earlierShown);
  const hidden = earlierAll.length - earlier.length;
  // Show more also widens the Mac's window once the rows already fetched are on screen.
  const widerLimit = historyServed ? nextSessionsLimit(sessionLimit, sessionList.data?.sessions.length ?? 0) : null;
  const showMore = () => {
    setEarlierShown((count) => count + EARLIER_STEP);
    if (widerLimit !== null && hidden <= EARLIER_STEP) setSessionLimit(widerLimit);
  };
  const total = topCount + sections.working.length + earlierAll.length;
  const empty = kind === 'agents' && !loading && !blocked && panes.every((item) => !item.pane.agent) && primary === undefined && earlierAll.length === 0;

  const card = (item: FlatPane, status: 'needs' | 'working') => (
    <ThreadRow
      key={item.pane.paneId}
      workspace={item.workspace.label}
      title={paneTitle(item.pane)}
      status={status}
      statusExtra={status === 'working' ? workingAge(item.pane, now) : undefined}
      host={hostName}
      provider={item.pane.agent?.provider}
      query={query}
      onPress={() => open(item.pane)}
      onLongPress={() => setRowSheet({ pane: item.pane, title: paneTitle(item.pane) })}
    />
  );

  const filter = { icon: workspaceId === undefined && kind === 'agents' ? IconFilter : IconFilterFilled, label: 'Filter chats', onPress: () => setFilterOpen(true) };

  const banners = (
    <>
      {feedbackWaiting > 0 && !blocked ? (
        <Banner icon={IconInbox} text={feedbackWaiting === 1 ? 'An Agent is waiting for your reply.' : `${feedbackWaiting} Agent questions are waiting for you.`} action="Answer" onAction={() => router.push('/feedback')} />
      ) : null}
      {answersQueued > 0 ? (
        <Banner icon={IconInbox} text={answersQueued === 1 ? 'An answer is waiting to be sent to your Mac.' : `${answersQueued} answers are waiting to be sent to your Mac.`} action="View" onAction={() => router.push('/feedback')} />
      ) : null}
      {blocked ? <Banner text={`Can’t reach ${hostName}. Showing the last list from ${agoLabel(tree.dataUpdatedAt, now)}.`} action="Retry" onAction={retry} /> : null}
    </>
  );
  const scroller = (children: React.ReactNode, tail: number) => (
    <ScrollView
      style={{ flex: 1 }}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ flexGrow: 1, paddingBottom: tail }}
      scrollEventThrottle={16}
      onScroll={fab.onScroll}
      refreshControl={pullRefresh(refreshing, refresh)}>
      {banners}
      {children}
    </ScrollView>
  );
  // Terminal and Service rows open the pane's terminal (a service lives in a shell, an agent pane's too): never its Chat.
  const openTerminal = (pane: FlatPane['pane']) => {
    if (instance) router.push(paneRoute(pane, instance, false));
  };
  const kindList = (): React.ReactNode => {
    const rows = kind === 'terminal' ? terminals : services;
    if (rows.length === 0) {
      const text = kindEmptyText(kind, filtered);
      return <EmptyState flush icon={kind === 'terminal' ? IconTerminal2 : IconServer} title={text.title} text={text.text} />;
    }
    const grouped = workspaceId === undefined;
    const searching = query.trim() !== '';
    const renderRow = (row: FlatPane | ServiceRow) =>
      'service' in row ? (
        <ThreadRow
          key={row.service.id}
          workspace={row.item.workspace.label}
          title={row.service.title}
          status="running"
          caption={[row.service.detail, row.item.workspace.label].filter(Boolean).join(' · ')}
          query={query}
          onPress={() => openTerminal(row.item.pane)}
        />
      ) : (
        <ThreadRow
          key={row.pane.paneId}
          workspace={row.workspace.label}
          title={paneTitle(row.pane)}
          caption={row.pane.cwd ?? row.workspace.label}
          query={query}
          onPress={() => openTerminal(row.pane)}
        />
      );
    const groups = groupByWorkspace<FlatPane | ServiceRow>(rows, (row) => ('service' in row ? row.item.workspace : row.workspace));
    return (
      <Fade>
        {groups.map(({ workspace, rows: inGroup }, index) => {
          const key = `${kind}:${workspace.id}`;
          const isFolded = grouped && !searching && folded.has(key);
          return (
            <View key={key}>
              {grouped ? <Shelf label={workspace.label} count={String(inGroup.length)} after={index === 0 && blocked ? 'banner' : undefined} folded={isFolded} onToggle={searching ? undefined : () => toggleFold(key)} /> : null}
              {isFolded ? null : inGroup.map(renderRow)}
            </View>
          );
        })}
      </Fade>
    );
  };

  let body: React.ReactNode;
  if (loading) {
    body = (
      <View style={{ flex: 1 }}>
        <ListSkeleton shelf rows={8} inset />
      </View>
    );
  } else if (blocked && !hasData) {
    body = <EmptyState icon={IconWifiOff} title={failureView?.title ?? 'Can’t reach your computer'} text={failureView ? `${failureView.hint} (${failureView.detail})` : 'Check the connection and try again.'} action="Try again" onAction={retry} />;
  } else if (kind !== 'agents') {
    body = scroller(kindList(), 24);
  } else if (empty) {
    body = (
      <EmptyState
        flush
        icon={IconMessageCircle}
        title="No chats yet"
        text="Tap New chat to start one."
        action={instance && launchKinds.length > 0 ? 'New chat' : undefined}
        onAction={() => router.push('/compose')}
      />
    );
  } else {
    body = scroller(
      <>
        {total === 0 ? (
          <EmptyState flush icon={IconSearch} title="No chats match" text="Try another word." />
        ) : (
          <Fade>
            {topCount > 0 ? (
              <View>
                {showPrimary && primary ? (
                  <ThreadRow
                    badge={<GlyphBadge glyph={IconSparkles} />}
                    title={primary.name}
                    status={asking > 0 ? 'needs' : undefined}
                    time={asking > 0 ? undefined : formatAgoShort(primary.updatedAt, now)}
                    pinned
                    host={hostName}
                    query={query}
                    onPress={() => router.push({ pathname: '/assistants/[id]', params: { id: primary.id } })}
                  />
                ) : null}
                {sections.needsYou.map((item) => card(item, 'needs'))}
              </View>
            ) : null}
            {sections.working.length > 0 ? (
              <View>
                <Shelf label="Working" after={blocked && topCount === 0 ? 'banner' : undefined} />
                {sections.working.map((item) => card(item, 'working'))}
              </View>
            ) : null}
            {earlier.length > 0 ? (
              <View>
                <Shelf label="Earlier" after={blocked && topCount === 0 && sections.working.length === 0 ? 'banner' : undefined} />
                {earlier.map((entry, index) => {
                  const label = earlierWorkspace(entry);
                  const previous = earlier[index - 1];
                  const same = previous !== undefined && earlierWorkspace(previous) === label;
                  return 'pane' in entry ? (
                    <ThreadRow
                      key={entry.key}
                      slim
                      sameWorkspace={same}
                      workspace={entry.pane.workspace.label}
                      title={paneTitle(entry.pane.pane)}
                      time={agentAge(entry.pane.pane, now, agesKnown)}
                      query={query}
                      onPress={() => open(entry.pane.pane)}
                      onLongPress={() => setRowSheet({ pane: entry.pane.pane, title: paneTitle(entry.pane.pane) })}
                    />
                  ) : (
                    <ThreadRow
                      key={entry.key}
                      slim
                      sameWorkspace={same}
                      workspace={label}
                      title={sessionTitle(entry.session)}
                      time={entry.session.updatedMs ? formatAgoShort(entry.session.updatedMs, now) : undefined}
                      query={query}
                      onPress={() => router.push({ pathname: '/session/[id]', params: { id: entry.session.id, title: sessionTitle(entry.session), agent: entry.session.agent, ...(entry.session.project ? { project: entry.session.project } : {}) } })}
                      onLongPress={continueServed || trashServed ? () => setRowSheet({ session: entry.session }) : undefined}
                    />
                  );
                })}
                {hidden > 0 || widerLimit !== null ? <MoreButton label="Show more" onPress={showMore} /> : null}
              </View>
            ) : null}
          </Fade>
        )}
      </>,
      launchKinds.length > 0 ? FAB_TAIL : 24,
    );
  }

  return (
    <Screen
      back={searching ? closeSearch : undefined}
      bar={
        searching ? (
          <SearchField value={query} onChangeText={setQuery} placeholder={kind === 'agents' ? 'Search chats' : `Search ${HOME_KIND_LABEL[kind].toLowerCase()}s`} />
        ) : (
          <Wordmark
            connecting={status === 'loading' || connectionState.connecting}
            blocked={blocked}
            route={route}
          />
        )
      }
      actions={searching ? [filter] : [{ icon: IconSearch, label: 'Search chats', onPress: () => setSearching(true) }, filter]}>
      {body}
      {kind === 'agents' && instance && launchKinds.length > 0 && !loading && !empty && !(blocked && !hasData) ? (
        <Fab label="New chat" icon={IconEdit} collapsed={fab.collapsed} onPress={() => router.push('/compose')} />
      ) : null}
      {toast}
      <OptionSheet visible={rowSheet !== null} title={rowSheet ? ('pane' in rowSheet ? rowSheet.title : sessionTitle(rowSheet.session)) : ''} onClose={() => setRowSheet(null)}>
        {rowSheet && 'pane' in rowSheet ? (
          <>
            <ListRow icon={IconTerminal2} label="Open terminal" chevron={false} onPress={() => { const { pane } = rowSheet; setRowSheet(null); openTerminal(pane); }} />
            {closeServed && instance ? (
              <ListRow icon={IconSquareX} label="Close agent" danger chevron={false} onPress={() => { const { pane } = rowSheet; setRowSheet(null); close(instance, pane.paneId); }} />
            ) : null}
          </>
        ) : null}
        {rowSheet && 'session' in rowSheet ? (
          <>
            {continueServed ? (
              <ListRow icon={IconPlayerPlay} label="Continue" description={continuing === rowSheet.session.id ? `Starting on ${hostName}…` : undefined} chevron={false} disabled={continuing !== null} onPress={() => void resume({ id: rowSheet.session.id, title: sessionTitle(rowSheet.session) })} />
            ) : null}
            {trashServed ? (
              <ListRow icon={IconTrash} label="Move to Trash" danger chevron={false} disabled={continuing !== null || trashing} onPress={() => { const { session } = rowSheet; setRowSheet(null); void trash(session); }} />
            ) : null}
          </>
        ) : null}
      </OptionSheet>
      <ChatsFilterMenu visible={filterOpen} onClose={() => setFilterOpen(false)} workspaces={workspaces} workspaceId={workspaceId} onWorkspace={setWorkspaceId} kind={kind} onKind={setKind} />
    </Screen>
  );
}
