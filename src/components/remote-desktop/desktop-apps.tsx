// [INPUT]: a live RdSession in window mode (subscribed via fine-grained selectors so 2 s pong/stats and individual icons/thumbs never re-render the list).
// [OUTPUT]: DesktopApps — the Apps page, a phone's home screen for the Mac: a Running / All switch over a pre-indexed
//           search box; Running renders each app as a flattened virtualized header + 2-column windowPair rows (collapsed
//           past 4 windows with an expand toggle), All is the 4-column icon grid, plus the "Opening …" page and actions sheet.
// [POS]: Where a window session begins and where it comes back to ("Apps" in the dock, a window that left, an app
//        opened from here). Pure presentation over `features/remote-desktop/apps-library` and `apps-search`.
//        Thumbnails use SWR over an O(1) LRU cache and adaptive physical-pixel width; unmounting a card cancels only
//        in-flight fetches so scroll-back is instant. Icons and thumbnails stay in memory and are never logged.
// [PROTOCOL]: 变更时更新此头部
import * as Haptics from 'expo-haptics';
import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Image, PixelRatio, useWindowDimensions, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Text, XStack, YStack } from 'tamagui';

import { Banner } from '@/components/banner';
import { EmptyState } from '@/components/empty-state';
import { Icon } from '@/components/icon';
import { OptionSheet } from '@/components/option-sheet';
import { PillButton } from '@/components/pill-button';
import { Screen } from '@/components/screen';
import { SearchField } from '@/components/search-field';
import { Segmented } from '@/components/segmented';
import { Tap } from '@/components/tap';
import { RD_LIMITS, type RdApp, type RdWindow } from '@/contracts/host-v3';
import {
  APP_ROW_HEIGHT,
  allApps,
  buildAppRows,
  computeRowLayouts,
  GRID_COLS,
  keepRunningOrder,
  runningApps,
  type AppListRow,
  type RunningApp,
} from '@/features/remote-desktop/apps-library';
import { createCatalogSearchIndex, GONE_COPY, OPEN_FAILURE_COPY, windowTag } from '@/features/remote-desktop/apps-search';
import { hydrateRdPrefs, useRdPrefs } from '@/features/remote-desktop/prefs-store';
import { ActionRow, Group } from '@/components/remote-desktop/remote-controls';
import type { RdSession, RdSnapshot } from '@/features/remote-desktop/session';
import { useRdIcon, useRdSelector, useRdThumb } from '@/features/remote-desktop/use-remote-desktop';
import {
  IconAlertTriangle,
  IconAppWindow,
  IconBookmark,
  IconChevronRight,
  IconDeviceDesktop,
  IconDotsVertical,
  IconPower,
  IconSquarePlus,
  IconSquareX,
} from '@/theme/glyphs';
import { colors, radii } from '@/theme/tokens';

/** The list of open windows is re-read while Running is on screen (names only; the Mac answers in milliseconds). */
const REFRESH_MS = 4_000;
const THUMB_HEIGHT = 112;
const LIST_PADDING = 12;
const LIST_GAP = 10;

const AppIcon = memo(function AppIcon({ session, bundleId, size }: { session: RdSession; bundleId?: string; size: number }) {
  const png = useRdIcon(session, bundleId);
  useEffect(() => {
    if (bundleId) session.requestIcon(bundleId);
  }, [session, bundleId]);
  return png ? (
    <Image source={{ uri: `data:image/png;base64,${png}` }} style={{ width: size, height: size, borderRadius: size * 0.22 }} accessibilityIgnoresInvertColors />
  ) : (
    <View style={{ width: size, height: size, borderRadius: size * 0.22, backgroundColor: colors.surfaceRaised, alignItems: 'center', justifyContent: 'center' }}>
      <Icon as={IconAppWindow} size="md" tone="subtle" />
    </View>
  );
});

const tick = () => void Haptics.selectionAsync().catch(() => {});

const WindowCard = memo(function WindowCard({
  session,
  w,
  isActive,
  thumbMaxWidth,
  onPick,
  onActions,
}: {
  session: RdSession;
  w: RdWindow;
  isActive: boolean;
  thumbMaxWidth: number;
  onPick: (windowId: string) => void;
  onActions: (target: Target) => void;
}) {
  const thumb = useRdThumb(session, w.id);
  useEffect(() => {
    session.requestThumb(w.id, thumbMaxWidth);
    return () => session.cancelThumb(w.id);
  }, [session, w.id, thumbMaxWidth]);
  const tag = windowTag(w);
  const name = w.title ? `${w.app} — ${w.title}` : w.app;
  const handlePress = useCallback(() => {
    tick();
    onPick(w.id);
  }, [onPick, w.id]);
  const handleActions = useCallback(
    () => (tick(), onActions({ kind: 'window', windowId: w.id, app: w.app, bundleId: w.bundleId })),
    [onActions, w.id, w.app, w.bundleId],
  );
  return (
    <Tap
      flex={1}
      height={APP_ROW_HEIGHT.windowPair}
      role="button"
      accessibilityLabel={isActive ? `${name}, currently viewing` : tag ? `${name}, ${tag}` : name}
      onPress={handlePress}
      borderRadius={radii.lg}
      backgroundColor={colors.surface}
      borderWidth={isActive ? 2 : 1}
      borderColor={isActive ? colors.accent : colors.border}
      overflow="hidden">
      <View style={{ height: THUMB_HEIGHT, backgroundColor: colors.surfaceRaised, alignItems: 'center', justifyContent: 'center' }}>
        {thumb ? (
          <Image
            source={{ uri: `data:image/jpeg;base64,${thumb}` }}
            resizeMode="cover"
            style={{ width: '100%', height: THUMB_HEIGHT, opacity: tag ? 0.55 : 1 }}
            accessibilityIgnoresInvertColors
          />
        ) : (
          <ActivityIndicator color={colors.textSubtle} />
        )}
        {isActive ? (
          <View style={{ position: 'absolute', top: 8, left: 8, flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 8, paddingVertical: 3, borderRadius: radii.pill, backgroundColor: 'rgba(18, 20, 26, 0.82)' }}>
            <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: '#30D158' }} />
            <Text color="#fff" fontSize={10} fontWeight="700">Live</Text>
          </View>
        ) : null}
        {tag ? (
          <View style={{ position: 'absolute', top: 8, right: 8, paddingHorizontal: 8, paddingVertical: 3, borderRadius: radii.pill, backgroundColor: colors.glass }}>
            <Text color={colors.text} fontSize={11} fontWeight="600">{tag}</Text>
          </View>
        ) : null}
      </View>
      <XStack alignItems="center" gap="$2" paddingHorizontal="$2.5" flex={1}>
        <AppIcon session={session} bundleId={w.bundleId} size={28} />
        <YStack flex={1} minWidth={0}>
          <Text color={colors.text} fontSize={13} fontWeight="650" numberOfLines={1}>{w.title || w.app}</Text>
          <Text color={colors.textMuted} fontSize={11} numberOfLines={1}>{w.app}</Text>
        </YStack>
        <Tap role="button" accessibilityLabel={`Actions for ${name}`} onPress={handleActions} width={44} height={44} marginRight={-8} borderRadius={22} alignItems="center" justifyContent="center">
          <Icon as={IconDotsVertical} size="sm" tone="subtle" />
        </Tap>
      </XStack>
    </Tap>
  );
});

const WindowPairRow = memo(function WindowPairRow({
  session,
  items,
  activeWindowId,
  thumbMaxWidth,
  onPick,
  onActions,
}: {
  session: RdSession;
  items: RdWindow[];
  activeWindowId: string | undefined;
  thumbMaxWidth: number;
  onPick: (windowId: string) => void;
  onActions: (target: Target) => void;
}) {
  return (
    <XStack gap="$2.5" height={APP_ROW_HEIGHT.windowPair}>
      {items.map((w) => (
        <WindowCard key={w.id} session={session} w={w} isActive={activeWindowId === w.id} thumbMaxWidth={thumbMaxWidth} onPick={onPick} onActions={onActions} />
      ))}
      {items.length === 1 ? <View style={{ flex: 1 }} /> : null}
    </XStack>
  );
});

const AppHeaderRow = memo(function AppHeaderRow({
  session,
  running,
  firstWindowId,
  windowCount,
  full,
  pinned,
  hasNewWindow,
  onTogglePin,
  onNewWindow,
  onActions,
}: {
  session: RdSession;
  running: RunningApp;
  firstWindowId: string;
  windowCount: number;
  full: boolean;
  pinned: boolean;
  hasNewWindow: boolean;
  onTogglePin: (bundleId: string) => void;
  onNewWindow: (bundleId: string) => void;
  onActions: (t: Target) => void;
}) {
  const bundleId = running.bundleId;
  const handlePin = useCallback(() => {
    if (bundleId) onTogglePin(bundleId);
  }, [bundleId, onTogglePin]);
  const handleNew = useCallback(() => {
    if (bundleId) onNewWindow(bundleId);
  }, [bundleId, onNewWindow]);
  const handleActions = useCallback(
    () => onActions({ kind: 'window', windowId: firstWindowId, app: running.app, bundleId }),
    [onActions, firstWindowId, running.app, bundleId],
  );
  return (
    <XStack alignItems="center" gap="$2.5" height={APP_ROW_HEIGHT.appHeader}>
      <AppIcon session={session} bundleId={bundleId} size={30} />
      <Text color={colors.text} fontSize={15} fontWeight="700" flex={1} numberOfLines={1}>{running.app}</Text>
      <Text color={colors.textSubtle} fontSize={12}>{windowCount === 1 ? '1 window' : `${windowCount} windows`}</Text>
      {bundleId ? (
        <Tap role="button" accessibilityLabel={pinned ? `Unpin ${running.app}` : `Pin ${running.app}`} onPress={handlePin} width={40} height={40} borderRadius={20} alignItems="center" justifyContent="center">
          <Icon as={IconBookmark} size="sm" tone={pinned ? 'accent' : 'subtle'} />
        </Tap>
      ) : null}
      {full && bundleId && hasNewWindow ? (
        <Tap role="button" accessibilityLabel={`New window in ${running.app}`} onPress={handleNew} width={40} height={40} borderRadius={20} alignItems="center" justifyContent="center">
          <Icon as={IconSquarePlus} size="sm" tone="subtle" />
        </Tap>
      ) : null}
      {full && bundleId ? (
        <Tap role="button" accessibilityLabel={`Actions for ${running.app}`} onPress={handleActions} width={40} height={40} marginRight={-10} borderRadius={20} alignItems="center" justifyContent="center">
          <Icon as={IconDotsVertical} size="sm" tone="subtle" />
        </Tap>
      ) : null}
    </XStack>
  );
});

const AppExpandRow = memo(function AppExpandRow({
  appKey,
  appName,
  expanded,
  hiddenCount,
  onToggleExpand,
}: {
  appKey: string;
  appName: string;
  expanded: boolean;
  hiddenCount: number;
  onToggleExpand: (appKey: string) => void;
}) {
  const handlePress = useCallback(() => onToggleExpand(appKey), [onToggleExpand, appKey]);
  const label = expanded ? 'Show fewer windows' : `Show ${hiddenCount} more window${hiddenCount === 1 ? '' : 's'}`;
  return (
    <Tap
      role="button"
      accessibilityLabel={`${label} in ${appName}`}
      onPress={handlePress}
      height={APP_ROW_HEIGHT.appExpand}
      borderRadius={radii.md}
      backgroundColor={colors.surfaceRaised}
      alignItems="center"
      justifyContent="center">
      <Text color={colors.accentText} fontSize={12} fontWeight="650">{label}</Text>
    </Tap>
  );
});

const AppOffscreenRow = memo(function AppOffscreenRow({ appName, onDesktop }: { appName: string; onDesktop: () => void }) {
  return (
    <Tap role="button" accessibilityLabel={`Look at the whole desktop to find ${appName}`} onPress={onDesktop} height={APP_ROW_HEIGHT.appOffscreen} justifyContent="center">
      <Text color={colors.textMuted} fontSize={12} numberOfLines={2}>Not on any screen right now — pick it and bring it forward, or look at the whole desktop.</Text>
    </Tap>
  );
});

const ShelfRow = memo(function ShelfRow({ title, count }: { title: string; count: string }) {
  return (
    <XStack alignItems="center" gap="$2" height={APP_ROW_HEIGHT.shelf} paddingHorizontal="$1">
      <Text accessibilityRole="header" color={colors.textSubtle} fontSize={11} fontWeight="700" letterSpacing={0.6}>{title.toUpperCase()}</Text>
      <Text color={colors.textSubtle} fontSize={11}>{count}</Text>
    </XStack>
  );
});

const AppRow = memo(function AppRow({
  session,
  app,
  openable,
  onOpen,
  onActions,
}: {
  session: RdSession;
  app: RdApp;
  openable: boolean;
  onOpen: (bundleId: string) => void;
  onActions: (t: Target) => void;
}) {
  const handleOpen = useCallback(() => onOpen(app.bundleId), [onOpen, app.bundleId]);
  const handleActions = useCallback(() => onActions({ kind: 'app', app: app.name, bundleId: app.bundleId }), [onActions, app.name, app.bundleId]);
  return (
    <Tap
      role="button"
      accessibilityLabel={openable ? `Open ${app.name}` : app.name}
      onPress={openable ? handleOpen : undefined}
      disabled={!openable}
      height={APP_ROW_HEIGHT.searchApp}
      flexDirection="row"
      alignItems="center"
      gap="$3"
      paddingHorizontal="$3">
      <AppIcon session={session} bundleId={app.bundleId} size={40} />
      <YStack flex={1} minWidth={0}>
        <Text color={colors.text} fontSize={15} fontWeight="600" numberOfLines={1}>{app.name}</Text>
        <Text color={colors.textMuted} fontSize={12}>{app.running ? 'Running · no window' : 'Not running'}</Text>
      </YStack>
      {openable ? (
        <View style={{ paddingHorizontal: 14, height: 32, borderRadius: radii.pill, backgroundColor: colors.accentSoft, alignItems: 'center', justifyContent: 'center' }}>
          <Text color={colors.accentText} fontSize={13} fontWeight="650">Open</Text>
        </View>
      ) : null}
      {openable && app.running ? (
        <Tap role="button" accessibilityLabel={`Actions for ${app.name}`} onPress={handleActions} width={44} height={44} marginRight={-8} borderRadius={22} alignItems="center" justifyContent="center">
          <Icon as={IconDotsVertical} size="sm" tone="subtle" />
        </Tap>
      ) : (
        <Icon as={IconChevronRight} tone="subtle" />
      )}
    </Tap>
  );
});

/** The icon grid: four apps to a row, a tap opening it (Snug's "All" page). */
const AppGrid = memo(function AppGrid({
  session,
  apps,
  openable,
  onOpen,
  onActions,
}: {
  session: RdSession;
  apps: RdApp[];
  openable: boolean;
  onOpen: (bundleId: string) => void;
  onActions: (t: Target) => void;
}) {
  return (
    <XStack gap="$2" height={APP_ROW_HEIGHT.grid}>
      {apps.map((a) => (
        <Tap
          key={a.bundleId}
          role="button"
          accessibilityLabel={a.running ? `Open ${a.name}` : a.name}
          onPress={openable ? () => onOpen(a.bundleId) : undefined}
          onLongPress={openable && a.running ? () => onActions({ kind: 'app', app: a.name, bundleId: a.bundleId }) : undefined}
          flex={1}
          alignItems="center"
          justifyContent="center"
          gap={6}
          borderRadius={radii.md}
          opacity={openable ? 1 : 0.6}>
          <AppIcon session={session} bundleId={a.bundleId} size={52} />
          <Text color={colors.text} fontSize={12} fontWeight="600" numberOfLines={1} textAlign="center" maxWidth={78}>{a.name}</Text>
        </Tap>
      ))}
      {Array.from({ length: (GRID_COLS - apps.length) % GRID_COLS }, (_, i) => <View key={`gap-${i}`} style={{ flex: 1 }} />)}
    </XStack>
  );
});

/** What the actions sheet is about: one window (its app and id) or an app on its own. */
type Target = { kind: 'window'; windowId: string; app: string; bundleId?: string } | { kind: 'app'; app: string; bundleId: string };
/** A destructive step waited for: the person tapped once, the sheet asks once more (Snug's own rule, and the Mac asks the app). */
type Confirm = 'close' | 'quit' | 'force';

interface ActionsSlice {
  windows: RdWindow[] | null;
  quitPending: string | null;
  quitting: string | null;
  noNewWindow: string[];
}

const selectActionsSlice = (s: RdSnapshot): ActionsSlice => ({
  windows: s.windows.windows,
  quitPending: s.windows.quitPending,
  quitting: s.windows.quitting,
  noNewWindow: s.windows.noNewWindow,
});

const equalActionsSlice = (a: ActionsSlice, b: ActionsSlice): boolean =>
  a.windows === b.windows && a.quitPending === b.quitPending && a.quitting === b.quitting && a.noNewWindow === b.noNewWindow;

function ActionsSheet({ session, target, onClose }: { session: RdSession; target: Target; onClose: () => void }) {
  const slice = useRdSelector(session, selectActionsSlice, equalActionsSlice);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const name = target.app;
  const bundleId = target.bundleId;
  const pendingForce = bundleId != null && slice.quitPending === bundleId;
  const quitting = bundleId != null && slice.quitting === bundleId;
  const hasNewWindow = bundleId != null && !slice.noNewWindow.includes(bundleId);
  const dialogWindow =
    (slice.windows ?? []).find((w) => w.bundleId != null && w.bundleId === bundleId && (w.onScreen || w.minimized)) ??
    (slice.windows ?? []).find((w) => w.bundleId === bundleId);
  const once = (what: Confirm, act: () => void) => () => (confirm === what ? act() : setConfirm(what));
  const again = (what: Confirm) => (confirm === what ? ' Tap once more to confirm.' : undefined);
  return (
    <OptionSheet visible title={name} subtitle={target.kind === 'window' ? 'This window, or the whole app' : 'The app'} onClose={onClose}>
      {hasNewWindow ? (
        <Group>
          <ActionRow icon={IconSquarePlus} title="New window" hint={target.kind === 'window' ? `Through ${name}'s own New Window item.` : 'Opens the app first when it is not running.'} onPress={() => (session.newWindow(bundleId!), onClose())} />
        </Group>
      ) : null}
      <Group title={target.kind === 'window' ? 'This window and its app' : 'This app'}>
        {target.kind === 'window' ? (
          <ActionRow
            icon={IconSquareX}
            tone={confirm === 'close' ? 'danger' : 'plain'}
            title="Close this window"
            hint={(confirm === 'close' ? 'It closes now.' : "Presses the window's own close button.") + (again('close') ?? '')}
            onPress={once('close', () => (session.closeWindow(target.windowId), onClose()))}
          />
        ) : null}
        <ActionRow
          icon={IconPower}
          tone={confirm === 'quit' ? 'danger' : 'plain'}
          title={`Quit ${name}`}
          hint={(confirm === 'quit' ? 'It quits now; unsaved work is the Mac app’s own question.' : 'The app is asked to quit, as ⌘Q does.') + (again('quit') ?? '')}
          onPress={once('quit', () => (session.quitApp(bundleId!), onClose()))}
        />
        {pendingForce ? (
          <ActionRow
            icon={IconAlertTriangle}
            tone="danger"
            title={`Force quit ${name}`}
            hint={(confirm === 'force' ? 'Unsaved work is lost.' : `${name} did not quit — it may be waiting on a save dialog on the Mac.`) + (again('force') ?? '')}
            onPress={once('force', () => (session.quitApp(bundleId!, true), onClose()))}
          />
        ) : null}
      </Group>
      {pendingForce && dialogWindow ? (
        <Group>
          <ActionRow
            icon={IconAppWindow}
            title="Show what the Mac is asking"
            hint="The dialog appears in the window — answer it there, then quit."
            onPress={() => (session.selectWindow(dialogWindow.id), onClose())}
          />
        </Group>
      ) : null}
      {quitting ? <Banner text={`Asking ${name} to quit…`} /> : null}
    </OptionSheet>
  );
}

function Launching({
  session,
  opening,
  openFailed,
  apps,
  onBack,
  onDesktop,
}: {
  session: RdSession;
  opening: string | null;
  openFailed: RdSnapshot['windows']['openFailed'];
  apps: RdApp[] | null;
  onBack: () => void;
  onDesktop: () => void;
}) {
  const bundleId = openFailed?.bundleId ?? opening ?? '';
  const name = apps?.find((a) => a.bundleId === bundleId)?.name ?? 'the app';
  const failure = openFailed ? (OPEN_FAILURE_COPY[openFailed.reason] ?? OPEN_FAILURE_COPY.failed!) : null;
  return (
    <Screen back={onBack} title={name} subtitle="Opening on the Mac">
      <SafeAreaView style={{ flex: 1 }} edges={['bottom']}>
        <YStack flex={1} alignItems="center" justifyContent="center" gap="$3" padding="$6">
          <AppIcon session={session} bundleId={bundleId} size={72} />
          {failure ? (
            <>
              <Text color={colors.text} fontSize={18} fontWeight="700" textAlign="center">{failure.title(name)}</Text>
              <Text color={colors.textMuted} fontSize={13} lineHeight={19} textAlign="center">{failure.body}</Text>
              <YStack gap="$2" alignSelf="stretch" marginTop="$2">
                <PillButton label="Look at the desktop" icon={IconDeviceDesktop} fill onPress={onDesktop} />
                <PillButton tone="soft" label="Back to apps" fill onPress={() => session.dismissOpenFailure()} />
              </YStack>
            </>
          ) : (
            <>
              <ActivityIndicator color={colors.textMuted} />
              <Text color={colors.text} fontSize={18} fontWeight="700" textAlign="center">{`Opening ${name}…`}</Text>
              <Text color={colors.textMuted} fontSize={13} lineHeight={19} textAlign="center">Waiting for its first window. Up to 10 seconds.</Text>
              <PillButton tone="soft" label="Cancel" onPress={() => session.dismissOpenFailure()} />
            </>
          )}
        </YStack>
      </SafeAreaView>
    </Screen>
  );
}

interface CatalogSlice {
  mode: RdSnapshot['mode'];
  reconnecting: boolean;
  currentBundleId: string | undefined;
  activeWindowId: string | undefined;
  windows: RdWindow[] | null;
  apps: RdApp[] | null;
  opening: string | null;
  openFailed: RdSnapshot['windows']['openFailed'];
  gone: RdSnapshot['windows']['gone'];
  noNewWindow: string[];
}

const selectCatalogSlice = (s: RdSnapshot): CatalogSlice => ({
  mode: s.mode,
  reconnecting: s.reconnecting !== null,
  currentBundleId: s.state?.target === 'window' ? s.state.window?.bundleId : undefined,
  activeWindowId: s.state?.target === 'window' ? s.state.window?.id : undefined,
  windows: s.windows.windows,
  apps: s.windows.apps,
  opening: s.windows.opening,
  openFailed: s.windows.openFailed,
  gone: s.windows.gone,
  noNewWindow: s.windows.noNewWindow,
});

const equalCatalogSlice = (a: CatalogSlice, b: CatalogSlice): boolean =>
  a.mode === b.mode &&
  a.reconnecting === b.reconnecting &&
  a.currentBundleId === b.currentBundleId &&
  a.activeWindowId === b.activeWindowId &&
  a.windows === b.windows &&
  a.apps === b.apps &&
  a.opening === b.opening &&
  a.openFailed === b.openFailed &&
  a.gone === b.gone &&
  a.noNewWindow === b.noNewWindow;

const keyExtractor = (r: AppListRow) => r.key;

export const DesktopApps = memo(function DesktopApps({
  session,
  computer,
  onBack,
  onDesktop,
  onPicked,
}: {
  session: RdSession;
  computer: string;
  onBack: () => void;
  onDesktop: () => void;
  onPicked: () => void;
}) {
  const slice = useRdSelector(session, selectCatalogSlice, equalCatalogSlice);
  const { width: screenWidth } = useWindowDimensions();
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<'running' | 'all'>('running');
  const [actions, setActions] = useState<Target | null>(null);
  const [expandedApps, setExpandedApps] = useState<ReadonlySet<string>>(() => new Set());
  const pinnedApps = useRdPrefs((p) => p.pinnedApps);
  const togglePinApp = useRdPrefs((p) => p.togglePinApp);
  useEffect(() => void hydrateRdPrefs(), []);

  const full = slice.mode === 'full';
  const live = !slice.reconnecting;
  const { windows, apps, opening, openFailed, gone, currentBundleId, activeWindowId, noNewWindow } = slice;

  // Request thumbnails sized to the actual 2-column card width in physical pixels (~320-360 px vs 640 px = ~70% fewer pixels).
  const thumbMaxWidth = useMemo(() => {
    const cardPt = Math.max(120, (screenWidth - LIST_PADDING * 2 - LIST_GAP) / 2);
    return Math.min(RD_LIMITS.maxThumbWidth, Math.max(240, Math.round(cardPt * PixelRatio.get())));
  }, [screenWidth]);

  useEffect(() => {
    session.refreshCatalog();
  }, [session]);

  // Only poll open windows while the Running tab is visible and connected.
  useEffect(() => {
    if (!live || tab !== 'running') return undefined;
    const id = setInterval(() => session.send.windowsList(), REFRESH_MS);
    return () => clearInterval(id);
  }, [session, live, tab]);

  // Freeze relative order while the page stays open so a refresh never jumps a card under a thumb.
  // Tracks only key order and returns prev when unchanged so refreshes never cause extra renders.
  const fresh = useMemo(() => runningApps(windows ?? []), [windows]);
  const [orderKeys, setOrderKeys] = useState<string[] | null>(null);
  const running = useMemo(() => {
    if (!orderKeys) return fresh;
    return keepRunningOrder(
      orderKeys.map((key) => ({ key, app: '', windows: [] })),
      fresh,
    );
  }, [orderKeys, fresh]);
  useEffect(() => {
    if (fresh.length === 0) return;
    setOrderKeys((prev) => {
      const next = prev
        ? keepRunningOrder(
            prev.map((key) => ({ key, app: '', windows: [] })),
            fresh,
          ).map((r) => r.key)
        : fresh.map((r) => r.key);
      if (prev && prev.length === next.length && prev.every((k, i) => k === next[i])) return prev;
      return next;
    });
  }, [fresh]);

  const installed = useMemo(() => allApps(apps ?? []), [apps]);
  const searchIndex = useMemo(
    () => createCatalogSearchIndex(running.flatMap((r) => r.windows), full ? installed : []),
    [running, installed, full],
  );
  const searching = query.trim().length > 0;
  const hits = useMemo(() => (searching ? searchIndex.search(query) : null), [searching, searchIndex, query]);

  const rows = useMemo(
    () =>
      buildAppRows({
        running,
        apps: full ? installed : [],
        hits,
        tab,
        currentBundleId,
        pinnedApps,
        expandedApps,
        full,
      }),
    [running, installed, hits, tab, currentBundleId, pinnedApps, expandedApps, full],
  );

  const rowLayouts = useMemo(() => computeRowLayouts(rows, LIST_GAP, LIST_PADDING), [rows]);
  const getItemLayout = useCallback(
    (_data: ArrayLike<AppListRow> | null | undefined, index: number) => {
      const l = rowLayouts[index];
      return l ? { length: l.length, offset: l.offset, index } : { length: 0, offset: 0, index };
    },
    [rowLayouts],
  );

  const pinnedSet = useMemo(() => new Set(pinnedApps), [pinnedApps]);
  const noNewWindowSet = useMemo(() => new Set(noNewWindow), [noNewWindow]);

  const handlePick = useCallback(
    (id: string) => {
      session.selectWindow(id);
      onPicked();
    },
    [session, onPicked],
  );
  const handleTogglePin = useCallback((bundleId: string) => (tick(), togglePinApp(bundleId)), [togglePinApp]);
  const handleNewWindow = useCallback((bundleId: string) => (tick(), session.newWindow(bundleId)), [session]);
  const handleOpenApp = useCallback((bundleId: string) => (tick(), session.openApp(bundleId)), [session]);
  const handleToggleExpand = useCallback((appKey: string) => {
    setExpandedApps((prev) => {
      const next = new Set(prev);
      if (next.has(appKey)) next.delete(appKey);
      else next.add(appKey);
      return next;
    });
  }, []);
  const handleCloseActions = useCallback(() => setActions(null), []);

  const renderItem = useCallback(
    ({ item }: { item: AppListRow }) => {
      switch (item.kind) {
        case 'shelf':
          return <ShelfRow title={item.title} count={item.count} />;
        case 'appHeader': {
          const bid = item.running.bundleId;
          return (
            <AppHeaderRow
              session={session}
              running={item.running}
              firstWindowId={item.firstWindowId}
              windowCount={item.windowCount}
              full={full}
              pinned={bid != null && pinnedSet.has(bid)}
              hasNewWindow={bid != null && !noNewWindowSet.has(bid)}
              onTogglePin={handleTogglePin}
              onNewWindow={handleNewWindow}
              onActions={setActions}
            />
          );
        }
        case 'windowPair':
        case 'hits':
          return <WindowPairRow session={session} items={item.items} activeWindowId={activeWindowId} thumbMaxWidth={thumbMaxWidth} onPick={handlePick} onActions={setActions} />;
        case 'appExpand':
          return (
            <AppExpandRow
              appKey={item.appKey}
              appName={item.appName}
              expanded={item.expanded}
              hiddenCount={item.hiddenCount}
              onToggleExpand={handleToggleExpand}
            />
          );
        case 'appOffscreen':
          return <AppOffscreenRow appName={item.appName} onDesktop={onDesktop} />;
        case 'grid':
          return <AppGrid session={session} apps={item.apps} openable={full} onOpen={handleOpenApp} onActions={setActions} />;
        case 'searchApp':
          return <AppRow session={session} app={item.app} openable={full} onOpen={handleOpenApp} onActions={setActions} />;
      }
    },
    [session, full, pinnedSet, noNewWindowSet, handleTogglePin, handleNewWindow, activeWindowId, thumbMaxWidth, handlePick, handleToggleExpand, onDesktop, handleOpenApp],
  );

  if (opening || openFailed) {
    return (
      <Launching
        session={session}
        opening={opening}
        openFailed={openFailed}
        apps={apps}
        onBack={() => session.dismissOpenFailure()}
        onDesktop={onDesktop}
      />
    );
  }

  const goneText = gone ? GONE_COPY[gone.reason]?.(gone.app ?? 'The window') : null;
  return (
    <Screen
      back={onBack}
      title="Apps"
      subtitle={windows ? `${computer} · ${windows.length} window${windows.length === 1 ? '' : 's'}` : computer}
      actions={[{ icon: IconDeviceDesktop, label: 'Whole desktop', onPress: onDesktop }]}>
      <SafeAreaView style={{ flex: 1 }} edges={['bottom']}>
        <View style={{ flexDirection: 'row', paddingHorizontal: 12, paddingTop: 8 }}>
          <SearchField value={query} onChangeText={setQuery} placeholder={full ? 'Search windows and apps' : 'Search windows'} autoFocus={false} />
        </View>
        {searching ? null : (
          <View style={{ paddingTop: 4 }}>
            <Segmented
              options={[
                { id: 'running' as const, label: `Running${running.length > 0 ? ` (${running.length})` : ''}` },
                { id: 'all' as const, label: `All${installed.length > 0 ? ` (${installed.length})` : ''}` },
              ]}
              value={tab}
              onChange={setTab}
            />
          </View>
        )}
        {slice.reconnecting ? <Banner text="Reconnecting to your Mac…" /> : null}
        {goneText ? <Banner text={goneText} /> : null}
        {!full ? <Banner text="View only: you can watch any window, but opening apps needs Control." icon={IconAppWindow} /> : null}
        {windows === null ? (
          <YStack flex={1} alignItems="center" justifyContent="center" gap="$2">
            <ActivityIndicator color={colors.textMuted} />
            <Text color={colors.textMuted} fontSize={13}>Loading windows…</Text>
          </YStack>
        ) : rows.length === 0 ? (
          <EmptyState
            top
            icon={IconAppWindow}
            title={searching ? 'Nothing matches' : tab === 'all' ? 'No apps listed yet' : 'Nothing is open'}
            text={
              searching
                ? 'No open window or app has that name.'
                : tab === 'all'
                  ? 'The Mac has not answered its app list yet. Pull the list again in a moment.'
                  : full
                    ? 'No window is open on the Mac right now. Switch to All to open an app.'
                    : 'Nothing is open on the Mac right now.'
            }
            action="Whole desktop"
            onAction={onDesktop}
          />
        ) : (
          <FlatList
            data={rows}
            keyExtractor={keyExtractor}
            getItemLayout={getItemLayout}
            keyboardShouldPersistTaps="handled"
            removeClippedSubviews
            initialNumToRender={8}
            maxToRenderPerBatch={8}
            windowSize={5}
            contentContainerStyle={{ padding: LIST_PADDING, gap: LIST_GAP }}
            renderItem={renderItem}
          />
        )}
      </SafeAreaView>
      {actions && actions.bundleId ? <ActionsSheet session={session} target={actions} onClose={handleCloseActions} /> : null}
    </Screen>
  );
});
