// [INPUT]: a live RdSession in window mode and its snapshot (the Mac's window list, app list, icons, thumbnails, launch state).
// [OUTPUT]: DesktopApps — the Apps page: a search box, the open windows as thumbnail cards and, while searching,
//           the applications that can be opened; plus the "Opening …" page while the Mac launches one, and the
//           window / app actions sheet (new window, close window, quit, force quit).
// [POS]: Where a window session begins and where it comes back to ("Apps" in the dock, a window that left, an app
//        opened from here). Pure presentation over `features/remote-desktop/apps-search` and the session's
//        catalog; thumbnails are asked for only while their card is mounted and dropped when it scrolls away
//        (FlatList windowing is the lifecycle), icons once per app. View-only sessions can watch any window but
//        are not offered to open apps or to change any (2026-11-16). Window titles and app names are screen content:
//        shown, never logged; every action goes through the app's own menu bar or close button on the Mac, so a
//        "save changes?" dialog still appears there, and a quit that waits on one offers a force quit (unsaved work
//        is lost: asked twice).
// [PROTOCOL]: 变更时更新此头部
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Image, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Text, XStack, YStack } from 'tamagui';

import { Banner } from '@/components/banner';
import { EmptyState } from '@/components/empty-state';
import { Icon } from '@/components/icon';
import { OptionSheet } from '@/components/option-sheet';
import { PillButton } from '@/components/pill-button';
import { Screen } from '@/components/screen';
import { SearchField } from '@/components/search-field';
import { Tap } from '@/components/tap';
import type { RdApp, RdWindow } from '@/contracts/host-v3';
import { GONE_COPY, OPEN_FAILURE_COPY, searchCatalog, windowTag } from '@/features/remote-desktop/apps-search';
import { ActionRow, Group } from '@/components/remote-desktop/remote-controls';
import type { RdSession, RdSnapshot } from '@/features/remote-desktop/session';
import { IconAlertTriangle, IconAppWindow, IconChevronRight, IconDeviceDesktop, IconDotsVertical, IconPower, IconSquarePlus, IconSquareX } from '@/theme/glyphs';
import { colors, radii } from '@/theme/tokens';

/** The list of open windows is re-read while the page is on screen (names only; the Mac answers in milliseconds). */
const REFRESH_MS = 4_000;
const THUMB_HEIGHT = 112;

function AppIcon({ session, bundleId, png, size }: { session: RdSession; bundleId?: string; png?: string; size: number }) {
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
}

function WindowCard({ session, w, thumb, icon, onPress, onActions }: { session: RdSession; w: RdWindow; thumb?: string; icon?: string; onPress: () => void; onActions: () => void }) {
  // The card being mounted is what asks for its picture; scrolling it out of the list's window drops it.
  useEffect(() => {
    session.requestThumb(w.id);
    return () => session.forgetThumb(w.id);
  }, [session, w.id]);
  const tag = windowTag(w);
  const name = w.title ? `${w.app} — ${w.title}` : w.app;
  return (
    <Tap flex={1} role="button" accessibilityLabel={tag ? `${name}, ${tag}` : name} onPress={onPress} borderRadius={radii.lg} backgroundColor={colors.surface} borderWidth={1} borderColor={colors.border} overflow="hidden">
      <View style={{ height: THUMB_HEIGHT, backgroundColor: colors.surfaceRaised, alignItems: 'center', justifyContent: 'center' }}>
        {thumb ? <Image source={{ uri: `data:image/jpeg;base64,${thumb}` }} resizeMode="cover" style={{ width: '100%', height: THUMB_HEIGHT, opacity: tag ? 0.55 : 1 }} accessibilityIgnoresInvertColors /> : <ActivityIndicator color={colors.textSubtle} />}
        {tag ? (
          <View style={{ position: 'absolute', top: 8, right: 8, paddingHorizontal: 8, paddingVertical: 3, borderRadius: radii.pill, backgroundColor: colors.glass }}>
            <Text color={colors.text} fontSize={11} fontWeight="600">{tag}</Text>
          </View>
        ) : null}
      </View>
      <XStack alignItems="center" gap="$2" padding="$2.5">
        <AppIcon session={session} bundleId={w.bundleId} png={icon} size={28} />
        <YStack flex={1} minWidth={0}>
          <Text color={colors.text} fontSize={13} fontWeight="650" numberOfLines={1}>{w.title || w.app}</Text>
          <Text color={colors.textMuted} fontSize={11} numberOfLines={1}>{w.app}</Text>
        </YStack>
        <Tap role="button" accessibilityLabel={`Actions for ${name}`} onPress={onActions} width={44} height={44} marginRight={-8} borderRadius={22} alignItems="center" justifyContent="center">
          <Icon as={IconDotsVertical} size="sm" tone="subtle" />
        </Tap>
      </XStack>
    </Tap>
  );
}

function AppRow({ session, app, icon, openable, onOpen, onActions }: { session: RdSession; app: RdApp; icon?: string; openable: boolean; onOpen: () => void; onActions: () => void }) {
  return (
    <Tap role="button" accessibilityLabel={openable ? `Open ${app.name}` : app.name} onPress={openable ? onOpen : undefined} disabled={!openable} flexDirection="row" alignItems="center" gap="$3" paddingVertical="$2" paddingHorizontal="$3">
      <AppIcon session={session} bundleId={app.bundleId} png={icon} size={40} />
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
        <Tap role="button" accessibilityLabel={`Actions for ${app.name}`} onPress={onActions} width={44} height={44} marginRight={-8} borderRadius={22} alignItems="center" justifyContent="center">
          <Icon as={IconDotsVertical} size="sm" tone="subtle" />
        </Tap>
      ) : (
        <Icon as={IconChevronRight} tone="subtle" />
      )}
    </Tap>
  );
}

/** What the actions sheet is about: one window (its app and id) or an app on its own. */
type Target = { kind: 'window'; windowId: string; app: string; bundleId?: string } | { kind: 'app'; app: string; bundleId: string };
/** A destructive step waited for: the person tapped once, the sheet asks once more (Snug's own rule, and the Mac asks the app). */
type Confirm = 'close' | 'quit' | 'force';

/**
 * The window / app actions (2026-11-16). Order is calm first, destructive last: a new window opens on top; closing this
 * window and quitting the app ask once more (the row says so, and the Mac asks the app itself when there is unsaved work);
 * a quit that did not go (a "save changes?" dialog on the Mac) adds a force quit, which says what is lost.
 */
function ActionsSheet({ session, snap, target, onClose }: { session: RdSession; snap: RdSnapshot; target: Target; onClose: () => void }) {
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const name = target.app;
  const bundleId = target.bundleId;
  const pendingForce = bundleId != null && snap.windows.quitPending === bundleId;
  const quitting = bundleId != null && snap.windows.quitting === bundleId;
  // An app whose menu bar has no New Window item (measured once, remembered for the session) gets no such entry.
  const hasNewWindow = bundleId != null && !snap.windows.noNewWindow.includes(bundleId);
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
      {quitting ? <Banner text={`Asking ${name} to quit…`} /> : null}
    </OptionSheet>
  );
}

type Row = { key: string; kind: 'shelf'; title: string; count: string } | { key: string; kind: 'windows'; items: RdWindow[] } | { key: string; kind: 'app'; app: RdApp };

/** Windows two to a row, then the applications; a shelf title before each group. */
function rowsOf(windows: RdWindow[], apps: RdApp[], searching: boolean): Row[] {
  const rows: Row[] = [];
  if (windows.length > 0) {
    rows.push({ key: 'shelf-w', kind: 'shelf', title: 'Open windows', count: String(windows.length) });
    for (let i = 0; i < windows.length; i += 2) rows.push({ key: `w-${windows[i]!.id}`, kind: 'windows', items: windows.slice(i, i + 2) });
  }
  if (searching && apps.length > 0) {
    rows.push({ key: 'shelf-a', kind: 'shelf', title: 'Applications', count: `${apps.length}` });
    for (const app of apps) rows.push({ key: `a-${app.bundleId}`, kind: 'app', app });
  }
  return rows;
}

function Launching({ session, snap, onBack, onDesktop }: { session: RdSession; snap: RdSnapshot; onBack: () => void; onDesktop: () => void }) {
  const { opening, openFailed, apps, icons } = snap.windows;
  const bundleId = openFailed?.bundleId ?? opening ?? '';
  const name = apps?.find((a) => a.bundleId === bundleId)?.name ?? 'the app';
  const failure = openFailed ? (OPEN_FAILURE_COPY[openFailed.reason] ?? OPEN_FAILURE_COPY.failed!) : null;
  return (
    <Screen back={onBack} title={name} subtitle="Opening on the Mac">
      <SafeAreaView style={{ flex: 1 }} edges={['bottom']}>
        <YStack flex={1} alignItems="center" justifyContent="center" gap="$3" padding="$6">
          <AppIcon session={session} bundleId={bundleId} png={icons[bundleId]} size={72} />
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

export function DesktopApps({ session, snap, computer, onBack, onDesktop, onPicked }: { session: RdSession; snap: RdSnapshot; computer: string; onBack: () => void; onDesktop: () => void; onPicked: () => void }) {
  const [query, setQuery] = useState('');
  const [actions, setActions] = useState<Target | null>(null);
  const full = snap.mode === 'full';
  const { windows, apps, icons, thumbs, opening, openFailed, gone } = snap.windows;
  const live = !snap.reconnecting;

  useEffect(() => {
    session.refreshCatalog();
  }, [session]);
  useEffect(() => {
    if (!live) return undefined;
    const id = setInterval(() => session.send.windowsList(), REFRESH_MS);
    return () => clearInterval(id);
  }, [session, live]);

  const result = useMemo(() => searchCatalog(windows ?? [], apps ?? [], query), [windows, apps, query]);
  const searching = query.trim().length > 0;
  const rows = useMemo(() => rowsOf(result.windows, full ? result.apps : [], searching), [result, full, searching]);

  if (opening || openFailed) return <Launching session={session} snap={snap} onBack={() => session.dismissOpenFailure()} onDesktop={onDesktop} />;

  const goneText = gone ? GONE_COPY[gone.reason]?.(gone.app ?? 'The window') : null;
  return (
    <Screen back={onBack} title="Apps" subtitle={windows ? `${computer} · ${windows.length} window${windows.length === 1 ? '' : 's'}` : computer} actions={[{ icon: IconDeviceDesktop, label: 'Whole desktop', onPress: onDesktop }]}>
      <SafeAreaView style={{ flex: 1 }} edges={['bottom']}>
        <View style={{ flexDirection: 'row', paddingHorizontal: 12, paddingTop: 8 }}>
          <SearchField value={query} onChangeText={setQuery} placeholder={full ? 'Search windows, or open an app' : 'Search windows'} autoFocus={false} />
        </View>
        {snap.reconnecting ? <Banner text="Reconnecting to your Mac…" /> : null}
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
            title={searching ? 'Nothing matches' : 'No windows are open'}
            text={searching ? 'No open window or app has that name.' : full ? 'Search for an app above to open it on the Mac, or look at the whole desktop.' : 'Nothing is open on the Mac right now.'}
            action="Whole desktop"
            onAction={onDesktop}
          />
        ) : (
          <FlatList
            data={rows}
            keyExtractor={(r) => r.key}
            keyboardShouldPersistTaps="handled"
            initialNumToRender={6}
            windowSize={5}
            contentContainerStyle={{ padding: 12, gap: 10 }}
            renderItem={({ item }) => {
              if (item.kind === 'shelf') {
                return (
                  <XStack alignItems="center" gap="$2" paddingTop="$1.5" paddingHorizontal="$1">
                    <Text accessibilityRole="header" color={colors.textSubtle} fontSize={11} fontWeight="700" letterSpacing={0.6}>{item.title.toUpperCase()}</Text>
                    <Text color={colors.textSubtle} fontSize={11}>{item.count}</Text>
                  </XStack>
                );
              }
              if (item.kind === 'windows') {
                return (
                  <XStack gap="$2.5">
                    {item.items.map((w) => (
                      <WindowCard
                        key={w.id}
                        session={session}
                        w={w}
                        thumb={thumbs[w.id]}
                        icon={w.bundleId ? icons[w.bundleId] : undefined}
                        onPress={() => (session.selectWindow(w.id), onPicked())}
                        onActions={() => (full ? setActions({ kind: 'window', windowId: w.id, app: w.app, bundleId: w.bundleId }) : undefined)}
                      />
                    ))}
                    {item.items.length === 1 ? <View style={{ flex: 1 }} /> : null}
                  </XStack>
                );
              }
              return (
                <AppRow
                  session={session}
                  app={item.app}
                  icon={icons[item.app.bundleId]}
                  openable={full}
                  onOpen={() => session.openApp(item.app.bundleId)}
                  onActions={() => setActions({ kind: 'app', app: item.app.name, bundleId: item.app.bundleId })}
                />
              );
            }}
          />
        )}
      </SafeAreaView>
      {actions && actions.bundleId ? <ActionsSheet session={session} snap={snap} target={actions} onClose={() => setActions(null)} /> : null}
    </Screen>
  );
}
