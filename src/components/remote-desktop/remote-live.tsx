// [INPUT]: a live RdSession and its snapshot.
// [OUTPUT]: RemoteLive — the full-bleed session screen: the Mac's picture, an auto-hiding top row (End, link
//           line, landscape) and bottom dock (Windows = Mission Control, Desktop, Type, Keys, More), a
//           floating touch/trackpad button, the App menu sheet (window mode's Menu), the key panel and compose bar docked above the soft keyboard,
//           an options sheet (pointer mode, Mac pointer, quality, displays, landscape, clipboard, stats) and
//           transient notices.
// [POS]: Everything a connected user sees. It owns screen-level state only (viewport, gesture mode,
//        which panels are open); all Mac-facing behaviour lives in features/remote-desktop. Layout follows
//        the apps people already know for this job (a persistent window/desktop/keyboard dock, a mode
//        button that stays under the thumb) and the platform's own switches and sheets.
// [PROTOCOL]: 变更时更新此头部
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import * as ScreenOrientation from 'expo-screen-orientation';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Keyboard as SoftKeyboard, PixelRatio, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Text, XStack, YStack } from 'tamagui';

import { fillKey } from '@/components/fill-key';
import { Icon, type Glyph } from '@/components/icon';
import { KeyboardDock } from '@/components/keyboard-inset';
import { AppMenuSheet } from '@/components/remote-desktop/app-menu-sheet';
import { DragButton } from '@/components/remote-desktop/drag-button';
import { OptionSheet } from '@/components/option-sheet';
import { ActionRow, ChoiceRow, Group, SegmentedRow, ToggleRow } from '@/components/remote-desktop/remote-controls';
import { ComposeBar } from '@/components/remote-desktop/remote-keyboard';
import { VirtualKeyboard } from '@/components/remote-desktop/virtual-keyboard';
import { RemoteSurface } from '@/components/remote-desktop/remote-surface';
import { Tap } from '@/components/tap';
import type { RdTier } from '@/contracts/host-v3';
import type { GestureMode, Swipe3 } from '@/features/remote-desktop/gestures';
import { IDENTITY_VIEWPORT, type Viewport } from '@/features/remote-desktop/geometry';
import { APP_EXPOSE, KeyComposer, MISSION_CONTROL, SHOW_DESKTOP, SPACE_LEFT, SPACE_RIGHT, type Shortcut } from '@/features/remote-desktop/keys';
import { appShortcuts } from '@/features/remote-desktop/app-shortcuts';
import { DISPLAY_SIZE_ORDER, stageScalePercent, type DisplaySize } from '@/features/remote-desktop/display-size';
import { hydrateRdPrefs, useRdPrefs } from '@/features/remote-desktop/prefs-store';
import { TIER_LABEL } from '@/features/remote-desktop/quality';
import { openSink, pickPhoneFile, readPhoneImage, transferDeviceSupported } from '@/features/remote-desktop/transfer-device';
import { transferLine } from '@/features/remote-desktop/transfer-copy';
import { FIT_GRACE_MS, type RdSession, type RdSnapshot } from '@/features/remote-desktop/session';
import { useClipboardSync } from '@/features/remote-desktop/use-clipboard-sync';
import { IconAdjustmentsHorizontal, IconAppWindow, IconArrowsHorizontal, IconArrowsMaximize, IconArrowsMinimize, IconArrowsVertical, IconChevronDown, IconCommand, IconDeviceDesktop, IconHandStop, IconKeyboard, IconLayoutGrid, IconMenu2, IconMinus, IconPlus, IconPointer, IconRefresh, IconSwitchHorizontal, IconX } from '@/theme/glyphs';
import { colors, radii } from '@/theme/tokens';

const HIDE_AFTER_MS = 4_000;
const TOAST_MS = 1_800;

/** Three-finger swipes, as a Mac trackpad does them (natural direction: the content follows the fingers). */
const SWIPE3_KEY: Record<Swipe3, Shortcut> = { up: MISSION_CONTROL, down: APP_EXPOSE, left: SPACE_RIGHT, right: SPACE_LEFT };

const MODES = [
  { value: 'direct', title: 'Touch' },
  { value: 'trackpad', title: 'Trackpad' },
] as const;
const FPS_OPTIONS = [{ value: '30', title: '30 fps' }, { value: '60', title: '60 fps' }] as const;
const TIERS = (['smooth', 'standard', 'high'] as RdTier[]).map((t) => ({ value: t, title: TIER_LABEL[t].title }));

/** ICE's selected candidate type, as the user knows the path: same network, hole-punched, or through a TURN relay. */
function pathLabel(type: string | undefined): string | null {
  switch (type) {
    case 'host':
      return 'Direct';
    case 'srflx':
    case 'prflx':
      return 'P2P';
    case 'relay':
      return 'Relay';
    default:
      return null;
  }
}

/** The dock button's width: fixed, so a crowded row never squeezes the glyph and the label out of shape. */
const DOCK_ITEM_W = 60;

/**
 * The floating rows above the dock. The scroll box itself must not draw a background: a horizontal ScrollView spans its
 * parent, so its glass would be a wide bar with the buttons bunched at the left (that is what "the bar is deformed" was).
 * The content hugs the buttons while they fit and travels with them when they do not.
 */
/** A horizontal ScrollView hugs its content (so the pill is only as wide as the buttons) and caps at this width. */
const ROW_BOX = { maxWidth: '96%' as const, flexGrow: 0, flexShrink: 1, alignSelf: 'center' as const };
/** Read inside the component: `colors` follows the active appearance, so it must never be captured in a constant. */
const rowContent = (padding: number, gap: number) => ({ padding, gap, alignItems: 'center' as const, backgroundColor: colors.glass, borderRadius: radii.pill });

function Pill({ children, shrink = false }: { children: React.ReactNode; shrink?: boolean }) {
  return (
    <XStack alignItems="center" gap="$1" paddingHorizontal="$2" paddingVertical="$1.5" borderRadius={radii.pill} backgroundColor={colors.glass} flexShrink={shrink ? 1 : 0} minWidth={0}>
      {children}
    </XStack>
  );
}

function RoundButton({ as, label, onPress, active = false, disabled = false }: { as: Glyph; label: string; onPress?: () => void; active?: boolean; disabled?: boolean }) {
  return (
    <Tap key={fillKey(active)} role="button" accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} hitSlop={4} onPress={onPress} width={40} height={40} borderRadius={20} alignItems="center" justifyContent="center" opacity={disabled ? 0.35 : 1} backgroundColor={active ? colors.accentSoft : 'transparent'}>
      <Icon as={as} tone={active ? 'accent' : 'text'} />
    </Tap>
  );
}

/** One dock button. Its width is fixed and it never shrinks: a squeezed row used to squash the glyph and the label of
 *  every item at once (the dock "deformed" when the Fill-height item joined it on a narrow phone). */
function DockItem({ as, label, onPress, active = false }: { as: Glyph; label: string; onPress: () => void; active?: boolean }) {
  return (
    <Tap key={fillKey(active)} role="button" accessibilityLabel={label} onPress={onPress} width={DOCK_ITEM_W} height={52} flexShrink={0} borderRadius={radii.md} alignItems="center" justifyContent="center" gap={3} backgroundColor={active ? colors.accentSoft : 'transparent'}>
      <Icon as={as} tone={active ? 'accent' : 'text'} />
      <Text color={active ? colors.accentText : colors.textMuted} fontSize={10} fontWeight="600" numberOfLines={1} flexShrink={0}>{label}</Text>
    </Tap>
  );
}

/** Fit | Original: the shown window at the phone's size, or at its own (the Mac gives it back at once). */
function FitSwitch({ fit, onChange }: { fit: boolean; onChange: (fit: boolean) => void }) {
  const seg = (on: boolean, label: string) => (
    <Tap role="button" accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: fit === on }} hitSlop={8} onPress={() => onChange(on)} height={36} paddingHorizontal="$2.5" borderRadius={radii.pill} alignItems="center" justifyContent="center" backgroundColor={fit === on ? colors.accentSoft : 'transparent'}>
      <Text color={fit === on ? colors.accentText : colors.textMuted} fontSize={12} fontWeight="650">{label}</Text>
    </Tap>
  );
  return (
    <XStack alignItems="center">
      {seg(true, 'Fit')}
      {seg(false, 'Original')}
    </XStack>
  );
}

/** The apps whose ⌘+ / ⌘- enlarges text (the Mac keeps the same allow list; mirrored so it is not offered elsewhere). */
const ZOOMABLE_APPS = new Set(['com.mitchellh.ghostty', 'com.apple.Terminal', 'com.googlecode.iterm2', 'com.microsoft.VSCode', 'com.todesktop.230313mzl4w4u92', 'dev.zed.Zed']);

const SIZE_LABELS: Record<DisplaySize, string> = { phone: 'Phone width', larger: 'Larger text', default: 'Default', more: 'More space' };
/** The same choices in the pill, short enough for a phone: the percentage beside them says what they cost. */
const SIZE_SHORT: Record<DisplaySize, string> = { phone: 'Phone', larger: '480', default: '640', more: '960' };

/** Display Size on the Mac's Stage: the app is laid out as wide as the phone (or 480 | 640 | 960 pt when overridden); the percentage is what the picture really is shown at. */
function SizeSwitch({ size, percent, onChange }: { size: DisplaySize; percent: number; onChange: (size: DisplaySize) => void }) {
  return (
    <XStack alignItems="center">
      {DISPLAY_SIZE_ORDER.map((key) => (
        <Tap key={key} role="button" accessibilityRole="button" accessibilityLabel={SIZE_LABELS[key]} accessibilityState={{ selected: size === key }} hitSlop={8} onPress={() => onChange(key)} height={36} paddingHorizontal="$2.5" borderRadius={radii.pill} alignItems="center" justifyContent="center" backgroundColor={size === key ? colors.accentSoft : 'transparent'}>
          <Text color={size === key ? colors.accentText : colors.textMuted} fontSize={12} fontWeight="650">{SIZE_SHORT[key]}</Text>
        </Tap>
      ))}
      <Text color={colors.textMuted} fontSize={12} paddingHorizontal="$2" accessibilityLabel={`Shown at ${percent} percent`}>{`${percent}%`}</Text>
    </XStack>
  );
}

/** "1:42" — the time left before a fitted window goes back on the Mac after the link was lost. */
function useGraceLeft(since: number | null): string | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (since === null) return undefined;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(id);
  }, [since]);
  if (since === null) return null;
  const left = Math.max(0, Math.ceil((since + FIT_GRACE_MS - now) / 1_000));
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
}

/** Why the last reconnect attempt failed, in the words a person can act on. */
const RECONNECT_REASON: Record<string, string> = {
  unreachable: 'waiting for a route to the Mac',
  busy: 'the Mac is closing the old session',
  internal: 'the Mac is restarting capture',
  helper_failed: 'the Mac is restarting capture',
};

export function RemoteLive({ session, snap, onEnd, windowsOk = false, mediaOk = false, flingOk = false, regionOk = false, nativeOk = false, onChooseApp }: { session: RdSession; snap: RdSnapshot; onEnd: () => void; /** The Mac offers window mode (`Info.capabilities.windows`). */ windowsOk?: boolean; /** The Mac moves clipboard images and files (`Info.capabilities.clipboardMedia`). */ mediaOk?: boolean; /** The Mac runs the glide after a flick (`Info.capabilities.scrollFling`). */ flingOk?: boolean; /** The Mac captures just the zoomed-in block on request (`Info.capabilities.region`). */ regionOk?: boolean; /** The Mac sends the whole picture at its display's own pixels on request (`Info.capabilities.native`). */ nativeOk?: boolean; /** Open the Apps page over this session. */ onChooseApp?: () => void }) {
  const insets = useSafeAreaInsets();
  const [viewport, setViewport] = useState<Viewport>(IDENTITY_VIEWPORT);
  // A window the app would not narrow to the phone shows short (whole width, bars above and below); the user can switch to reading mode: the full height, panned along the width. Never automatic.
  const [short, setShort] = useState(false);
  const [reading, setReading] = useState(false);
  const [gestureMode, setGestureMode] = useState<GestureMode>('direct');
  const [bars, setBars] = useState(true);
  const [keys, setKeys] = useState(false);
  const [compose, setCompose] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [landscape, setLandscape] = useState(false);
  const [showStats, setShowStats] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const full = snap.mode === 'full';
  // Window mode: the picture is one app's window (and its popups); Mission Control and Show Desktop make no sense there.
  const windowMode = snap.state?.target === 'window';
  const win = snap.state?.window;
  const offscreen = windowMode && win?.onScreen === false;
  const shortcuts = useMemo(() => new KeyComposer(session.send), [session]);
  const quickKeys = useRdPrefs((p) => p.quickKeys);
  const modeButton = useRdPrefs((p) => p.modeButton);
  const setModeButton = useRdPrefs((p) => p.setModeButton);
  const displaySize = useRdPrefs((p) => p.displaySize);
  const setDisplaySize = useRdPrefs((p) => p.setDisplaySize);
  const appToolbar = useRdPrefs((p) => p.appToolbar);
  const setAppToolbar = useRdPrefs((p) => p.setAppToolbar);
  const fpsPref = useRdPrefs((p) => p.fps);
  const setFpsPref = useRdPrefs((p) => p.setFps);
  const liveFps = snap.state?.fps;
  // 60 fps is opt-in and the Mac starts a session at 30: ask once it is live. A reconnect asks again by itself (RdSession, a few
  // seconds after the light link has held), so it is not asked here again.
  const askedFps = useRef(false);
  useEffect(() => {
    if (askedFps.current || snap.status !== 'live' || snap.reconnecting || liveFps == null) return;
    askedFps.current = true;
    if (fpsPref === 60 && liveFps !== 60) session.setFps(60);
  }, [session, snap.status, snap.reconnecting, fpsPref, liveFps]);
  const [box, setBox] = useState<{ w: number; h: number } | null>(null);
  // Text size: offered only while a window is shown, in a Full Control session, for an app that has not refused.
  const zoomSteps = snap.state?.zoom ?? 0;
  const zoomAllowed = win?.bundleId != null && ZOOMABLE_APPS.has(win.bundleId);
  const clipboardSync = useRdPrefs((p) => p.clipboardSync);
  const setClipboardSync = useRdPrefs((p) => p.setClipboardSync);
  useEffect(() => void hydrateRdPrefs(), []);

  // the app turned out to have no readable menu while its sheet was open: close it (the button is gone too)
  useEffect(() => {
    if (snap.menu.unavailable) setMenuOpen(false);
  }, [snap.menu.unavailable]);

  const wake = useCallback(() => {
    setBars(true);
    clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setBars(false), HIDE_AFTER_MS);
  }, []);
  useEffect(() => {
    wake();
    return () => clearTimeout(hideTimer.current);
  }, [wake]);
  useEffect(() => () => clearTimeout(toastTimer.current), []);
  const locked = snap.state?.locked === true;
  // Window fit: the session fits the shown window to this screen (and re-fits after a rotation, once it settled).
  const screen = useWindowDimensions();
  useEffect(() => {
    session.setViewport({
      w: Math.round(screen.width),
      h: Math.round(screen.height),
      scale: PixelRatio.get(),
      insets: { top: Math.round(insets.top), bottom: Math.round(insets.bottom), left: Math.round(insets.left), right: Math.round(insets.right) },
    });
  }, [session, screen.width, screen.height, insets.top, insets.bottom, insets.left, insets.right]);
  const fitLeft = useGraceLeft(snap.reconnecting && snap.state?.fitted ? snap.reconnecting.since : null);
  const canFit = windowMode && full && !snap.fit.blocked;
  const fillMode = reading ? 'height' : 'width';
  useEffect(() => setReading(false), [win?.id]); // another window starts at the whole width
  const clamped = windowMode ? snap.state?.clamped : undefined;
  // On the Stage the width switch already says at what percentage the picture is shown (and the Mac re-fits at what the app
  // accepts); the clamp line is for a real screen, where the window itself was widened.
  const showHint = clamped != null && snap.fit.wanted && !snap.state?.stage;
  // The app in front: the shown window's own app, or on the whole desktop what the Mac says is in front (its bundle id only).
  const frontApp = windowMode ? win?.bundleId : snap.state?.frontApp;
  const appKeys = full && appToolbar && frontApp ? appShortcuts(frontApp) : null;
  // Display Size: only when the Mac put the window on its Stage (a real screen has no room to choose a width).
  useEffect(() => session.setDisplaySize(displaySize), [session, displaySize]);
  const stageWidth = windowMode && snap.fit.wanted && full ? snap.state?.stageWidth : undefined;
  const sizePercent = stageWidth && snap.state?.stage ? stageScalePercent({ w: Math.round(screen.width), h: Math.round(screen.height), scale: PixelRatio.get(), insets: { top: Math.round(insets.top), bottom: Math.round(insets.bottom), left: Math.round(insets.left), right: Math.round(insets.right) } }, stageWidth) : null;
  useEffect(() => {
    if (locked) wake(); // the lock banner lives in the menus: bring them up when the Mac locks
  }, [locked, wake]);

  const say = useCallback((text: string) => {
    setToast(text);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), TOAST_MS);
  }, []);

  // Clipboard images and files: only on a tap, only with Control, one at a time (the session says no otherwise).
  const transfer = snap.transfer;
  const transferActive = transfer !== null && transfer.status !== 'done' && transfer.status !== 'failed';
  const canMove = full && mediaOk && transferDeviceSupported;
  const startTransfer = useCallback(
    async (what: 'send-image' | 'send-file' | 'take-image' | 'take-file') => {
      setSheet(false);
      try {
        if (what === 'take-image' || what === 'take-file') {
          if (!session.transferDownload(what === 'take-image' ? 'image' : 'file', openSink)) say('Another transfer is still going.');
          return;
        }
        const source = what === 'send-image' ? await readPhoneImage() : await pickPhoneFile();
        if (!source) {
          if (what === 'send-image') say('There is no image on the phone clipboard.');
          return;
        }
        if (!session.transferUpload(what === 'send-image' ? 'image' : 'file', source)) say('Another transfer is still going.');
      } catch {
        say('That could not be read.');
      }
    },
    [session, say],
  );
  // A finished transfer leaves the bar by itself; a failure stays until it is dismissed.
  useEffect(() => {
    if (transfer?.status !== 'done') return undefined;
    const id = setTimeout(() => session.transferDismiss(), 4_000);
    return () => clearTimeout(id);
  }, [session, transfer?.status]);

  useEffect(() => {
    void activateKeepAwakeAsync('remote-desktop');
    return () => void deactivateKeepAwake('remote-desktop');
  }, []);

  useEffect(() => {
    void (landscape ? ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.LANDSCAPE) : ScreenOrientation.unlockAsync()).catch(() => {});
  }, [landscape]);
  useEffect(() => () => void ScreenOrientation.unlockAsync().catch(() => {}), []);

  // A copied Mac clipboard lands on the phone only after the user asked for it.
  const awaitingClipboard = useRef(false);
  useEffect(() => {
    if (!snap.clipboardIn || !awaitingClipboard.current) return;
    awaitingClipboard.current = false;
    void Clipboard.setStringAsync(snap.clipboardIn.text);
  }, [snap.clipboardIn]);

  useClipboardSync(session, snap, full && clipboardSync, (dir) => say(dir === 'toMac' ? 'Clipboard sent to Mac' : 'Mac clipboard copied'));

  // Auto-dismiss notices.
  useEffect(() => {
    if (!snap.notice) return;
    const id = setTimeout(session.dismissNotice, 3_500);
    return () => clearTimeout(id);
  }, [snap.notice, session]);

  const toggleMode = useCallback(() => {
    setGestureMode((m) => {
      const next: GestureMode = m === 'direct' ? 'trackpad' : 'direct';
      say(next === 'direct' ? 'Touch mode' : 'Trackpad mode');
      return next;
    });
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
  }, [say]);

  const displays = snap.state?.displays ?? [];
  const macPointer = snap.state?.cursor ?? true;
  const line = [windowMode ? win?.app : null, pathLabel(snap.stats?.pathType), snap.rttMs != null ? `${snap.rttMs} ms` : null, full ? null : 'View only'].filter(Boolean).join(' · ');
  const panels = full && (keys || compose);
  // The panels sit over the bottom of the screen: the picture shrinks into what is left instead of hiding behind them.
  const [panelH, setPanelH] = useState(0);
  const [softKb, setSoftKb] = useState(0);
  useEffect(() => {
    const show = SoftKeyboard.addListener('keyboardDidShow', (e) => setSoftKb(e.endCoordinates.height));
    const hide = SoftKeyboard.addListener('keyboardDidHide', () => setSoftKb(0));
    return () => (show.remove(), hide.remove());
  }, []);
  const reserve = panels ? panelH + Math.max(0, softKb - insets.bottom) : 0;
  // The home indicator (Android's gesture bar, iOS's home bar) is not part of the window's room: the fit already leaves
  // `insets.bottom` out of the height it asks the Mac for, so the picture must be laid out in exactly that area too —
  // otherwise the window is drawn full height and the gesture bar covers its last rows (Snug draws a home bar and lets
  // the window give way to it; 2026-11-16). Only while a window is fitted: the whole desktop stays full bleed.
  const homeBar = windowMode && snap.fit.wanted && !snap.fit.blocked ? insets.bottom : 0;

  return (
    <View style={{ flex: 1, backgroundColor: '#000' }}>
      <StatusBar hidden style="light" />
      <View style={{ flex: 1, marginBottom: reserve + homeBar }}>
      <RemoteSurface
        session={session}
        snap={snap}
        gestureMode={gestureMode}
        viewport={viewport}
        onViewport={setViewport}
        fill={fillMode}
        flingOk={flingOk}
        regionOk={regionOk}
        nativeOk={nativeOk}
        onShort={setShort}
        onTouchBegan={() => {
          setBars(false);
          clearTimeout(hideTimer.current);
        }}
        onSwipe3={(dir) => {
          if (windowMode) return; // Spaces and Mission Control belong to the whole desktop
          shortcuts.shortcut(SWIPE3_KEY[dir]);
          say(SWIPE3_KEY[dir].label);
        }}
        onBackdropTap={() => {
          if (bars) {
            setBars(false);
            clearTimeout(hideTimer.current);
          } else wake();
        }}
      />
      </View>

      {snap.degraded && !snap.reconnecting ? (
        <View pointerEvents="none" style={{ position: 'absolute', top: insets.top + 64, alignSelf: 'center' }}>
          <Pill><Text color={colors.attention} fontSize={12} fontWeight="600" paddingHorizontal="$2">Connection unstable…</Text></Pill>
        </View>
      ) : null}

      {showStats && snap.stats ? (
        <View pointerEvents="none" style={{ position: 'absolute', top: insets.top + 64, left: 12, backgroundColor: 'rgba(0,0,0,0.6)', padding: 8, borderRadius: radii.sm }}>
          <Text color="#fff" fontSize={11} fontFamily="$mono">{`${Math.round(snap.stats.bitrateKbps)} kbps · ${Math.round(snap.stats.fps)} fps\ndropped ${snap.stats.framesDropped} · keyframes ${snap.stats.keyframesSent}${snap.stats.pathType ? `\npath ${snap.stats.pathType}` : ''}`}</Text>
        </View>
      ) : null}

      {viewport.zoom > 1.01 ? (
        <View style={{ position: 'absolute', right: 12, bottom: insets.bottom + (panels ? 12 : 84) }}>
          <Tap role="button" accessibilityLabel="Reset zoom" onPress={() => setViewport(IDENTITY_VIEWPORT)} paddingHorizontal="$3" paddingVertical="$2" borderRadius={radii.pill} backgroundColor={colors.glass}>
            <Text color={colors.text} fontSize={12} fontWeight="600">{`${viewport.zoom.toFixed(1)}× · Reset`}</Text>
          </Tap>
        </View>
      ) : null}

      {transfer ? (
        <View pointerEvents="box-none" style={{ position: 'absolute', top: insets.top + 64, alignSelf: 'center', maxWidth: '90%' }}>
          <Pill shrink>
            {transferActive ? <ActivityIndicator color={colors.textMuted} style={{ marginLeft: 8 }} /> : null}
            <Text color={transfer.status === 'failed' ? colors.danger : colors.text} fontSize={13} paddingHorizontal="$2" paddingVertical="$1" flexShrink={1}>{transferLine(transfer)}</Text>
            <Tap role="button" accessibilityRole="button" accessibilityLabel={transferActive ? 'Cancel transfer' : 'Dismiss'} hitSlop={8} onPress={() => (transferActive ? session.transferCancel() : session.transferDismiss())} width={36} height={36} borderRadius={18} alignItems="center" justifyContent="center">
              <Icon as={IconX} tone="muted" />
            </Tap>
          </Pill>
        </View>
      ) : null}

      {toast || snap.notice ? (
        <View pointerEvents="none" style={{ position: 'absolute', bottom: insets.bottom + 92, alignSelf: 'center', maxWidth: '86%' }}>
          <Pill><Text color={colors.text} fontSize={13} paddingHorizontal="$2.5" paddingVertical="$1">{toast ?? snap.notice}</Text></Pill>
        </View>
      ) : null}

      {full ? (
        <View pointerEvents="box-none" style={StyleSheet.absoluteFill} onLayout={(e) => setBox({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}>
          {box ? (
            <DragButton
              box={{ ...box, top: insets.top + 8, bottom: insets.bottom + 8 }}
              pos={modeButton}
              onRest={setModeButton}
              onPress={toggleMode}
              label={gestureMode === 'direct' ? 'Touch mode' : 'Trackpad mode'}
              dim={!bars}>
              <Icon as={gestureMode === 'direct' ? IconHandStop : IconPointer} tone="accent" />
            </DragButton>
          ) : null}
        </View>
      ) : null}

      {snap.reconnecting ? (
        <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, { alignItems: 'center', justifyContent: 'flex-start', paddingTop: insets.top + 72 }]}>
          <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(0,0,0,0.38)' }]} />
          <Pill>
            <ActivityIndicator color={colors.textMuted} style={{ marginLeft: 10 }} />
            <YStack paddingHorizontal="$2" flexShrink={1}>
              <Text color={colors.text} fontSize={13} fontWeight="600">Reconnecting to your Mac…</Text>
              {snap.reconnecting.attempt > 1 ? <Text color={colors.textMuted} fontSize={11}>{`Attempt ${snap.reconnecting.attempt} · ${RECONNECT_REASON[snap.reconnecting.last ?? ''] ?? 'retrying'}`}</Text> : null}
              {fitLeft ? <Text color={colors.textMuted} fontSize={11}>{`The window goes back to its own size in ${fitLeft}`}</Text> : null}
            </YStack>
            <Tap role="button" accessibilityRole="button" accessibilityLabel="Cancel reconnecting" hitSlop={8} onPress={onEnd} height={36} paddingHorizontal="$3" borderRadius={radii.pill} alignItems="center" justifyContent="center" backgroundColor={colors.surfaceRaised}>
              <Text color={colors.text} fontSize={13} fontWeight="600">End</Text>
            </Tap>
          </Pill>
        </View>
      ) : null}

      {offscreen && win ? (
        <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, { alignItems: 'center', justifyContent: 'center', padding: 24 }]}>
          <View style={{ maxWidth: 360, padding: 20, gap: 10, borderRadius: radii.lg, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border }}>
            <Icon as={IconSwitchHorizontal} size="lg" tone="muted" />
            <Text color={colors.text} fontSize={16} fontWeight="700">{`${win.app} is not on the Mac’s screen`}</Text>
            <Text color={colors.textMuted} fontSize={13} lineHeight={19}>
              {full ? 'You can watch it from here. To control it the Mac has to bring it forward, which the person at the Mac will see.' : 'You can watch it from here. Controlling it needs the Control mode.'}
            </Text>
            {full ? (
              <YStack gap="$2" marginTop="$1">
                <Tap role="button" accessibilityLabel="Bring it forward on the Mac" onPress={() => session.send.targetActivate()} height={44} borderRadius={radii.md} alignItems="center" justifyContent="center" backgroundColor={colors.accent}>
                  <Text color={colors.onAccent} fontSize={14} fontWeight="650">Bring it forward</Text>
                </Tap>
              </YStack>
            ) : null}
          </View>
        </View>
      ) : null}

      {bars ? (
        <>
          <View style={{ position: 'absolute', top: insets.top + 8, left: 10, right: 10 }} pointerEvents="box-none">
            <XStack justifyContent="space-between" alignItems="center" gap="$2" pointerEvents="box-none">
              <Pill shrink>
                <RoundButton as={IconX} label="End session" onPress={onEnd} />
                <Text color={colors.textMuted} fontSize={12} paddingRight="$2.5" numberOfLines={1} flexShrink={1}>{line}</Text>
              </Pill>
              <Pill>
                {canFit ? <FitSwitch fit={snap.fit.wanted} onChange={(on) => (session.setFit(on), wake())} /> : null}
                {windowMode && (short || reading) ? (
                  <RoundButton as={reading ? IconArrowsHorizontal : IconArrowsVertical} label={reading ? 'Fit width' : 'Fill height'} active={reading} onPress={() => (setReading(!reading), wake())} />
                ) : null}
                <RoundButton as={landscape ? IconArrowsMinimize : IconArrowsMaximize} label={landscape ? 'Portrait' : 'Landscape'} onPress={() => (setLandscape((v) => !v), wake())} />
              </Pill>
            </XStack>
          </View>
          {sizePercent != null ? (
            <View style={{ position: 'absolute', top: insets.top + 64, left: 10, right: 10, alignItems: 'center' }} pointerEvents="box-none">
              <Pill>
                <SizeSwitch size={displaySize} percent={sizePercent} onChange={(s) => (setDisplaySize(s), wake())} />
              </Pill>
            </View>
          ) : null}
          {showHint && clamped ? (
            <View style={{ position: 'absolute', top: insets.top + (sizePercent != null ? 112 : 64), left: 10, right: 10, alignItems: 'center' }} pointerEvents="none">
              <Pill shrink>
                <Text color={colors.textMuted} fontSize={12} paddingHorizontal="$2" flexShrink={1} numberOfLines={2}>
                  {`${win?.app ?? 'This app'} cannot get narrower than ${Math.round(clamped.minW)} pt — shown at ${Math.round(clamped.scale * 100)}%`}
                </Text>
              </Pill>
            </View>
          ) : null}
          {snap.state?.locked ? (
            <View style={{ position: 'absolute', top: insets.top + 64, left: 10, right: 10, alignItems: 'center' }} pointerEvents="box-none">
              <Pill>
                <Text color={colors.text} fontSize={13} fontWeight="600" paddingHorizontal="$2">The Mac is locked</Text>
                {full && snap.state.canUnlock ? (
                  <Tap role="button" accessibilityRole="button" accessibilityLabel="Unlock the Mac" hitSlop={8} onPress={() => (session.send.unlockRequest(), say('Unlocking the Mac…'), wake())} height={36} paddingHorizontal="$3" borderRadius={radii.pill} alignItems="center" justifyContent="center" backgroundColor={colors.accent}>
                    <Text color={colors.onAccent} fontSize={13} fontWeight="650">Unlock</Text>
                  </Tap>
                ) : null}
              </Pill>
            </View>
          ) : null}
          {panels ? null : (
            <View style={{ position: 'absolute', bottom: insets.bottom + 10, left: 0, right: 0, alignItems: 'center', gap: 8 }} pointerEvents="box-none">
              {appKeys ? (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={ROW_BOX} contentContainerStyle={rowContent(6, 6)} keyboardShouldPersistTaps="always">
                  {appKeys.map((q) => (
                    <Tap key={`app-${q.mods.join('+')}+${q.code}+${q.label}`} role="button" accessibilityRole="button" accessibilityLabel={q.label} hitSlop={6} onPress={() => (shortcuts.shortcut(q), wake())} minWidth={44} height={36} paddingHorizontal="$2.5" borderRadius={radii.pill} alignItems="center" justifyContent="center" backgroundColor={colors.accentSoft}>
                      <Text color={colors.accentText} fontSize={13} fontWeight="600">{q.label}</Text>
                    </Tap>
                  ))}
                </ScrollView>
              ) : null}
              {full && quickKeys.length > 0 ? (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={ROW_BOX} contentContainerStyle={rowContent(6, 6)} keyboardShouldPersistTaps="always">
                  {quickKeys.map((q) => (
                    <Tap key={`${q.mods.join('+')}+${q.code}`} role="button" accessibilityRole="button" accessibilityLabel={q.label} hitSlop={6} onPress={() => (shortcuts.shortcut(q), wake())} minWidth={44} height={36} paddingHorizontal="$2.5" borderRadius={radii.pill} alignItems="center" justifyContent="center" backgroundColor={colors.surfaceRaised}>
                      <Text color={colors.text} fontSize={13} fontWeight="600">{q.label}</Text>
                    </Tap>
                  ))}
                </ScrollView>
              ) : null}
              {/* A crowded dock scrolls sideways rather than squeezing its buttons; the glass belongs to the buttons, so
                  the row is a pill around them and not a full-width bar with everything pushed to the left. */}
              <ScrollView horizontal showsHorizontalScrollIndicator={false} style={ROW_BOX} contentContainerStyle={rowContent(6, 2)} keyboardShouldPersistTaps="always">
                  {windowMode && onChooseApp ? <DockItem as={IconAppWindow} label="Apps" onPress={onChooseApp} /> : null}
                  {windowMode && !snap.menu.unavailable ? <DockItem as={IconMenu2} label="Menu" onPress={() => (setMenuOpen(true), wake())} /> : null}
                  {full ? (
                    <>
                      {windowMode ? null : (
                        <>
                          <DockItem as={IconLayoutGrid} label="Windows" onPress={() => (shortcuts.shortcut(MISSION_CONTROL), wake())} />
                          <DockItem as={IconDeviceDesktop} label="Desktop" onPress={() => (shortcuts.shortcut(SHOW_DESKTOP), wake())} />
                        </>
                      )}
                      <DockItem as={IconKeyboard} label="Type" onPress={() => setCompose(true)} />
                      <DockItem as={IconCommand} label="Keys" onPress={() => setKeys(true)} />
                    </>
                  ) : null}
                <DockItem as={IconAdjustmentsHorizontal} label="More" onPress={() => setSheet(true)} />
              </ScrollView>
            </View>
          )}
        </>
      ) : (
        <>
          <Pressable accessibilityLabel="Show toolbar" onPress={wake} style={{ position: 'absolute', top: 0, left: '30%', right: '30%', height: insets.top + 26, alignItems: 'center', justifyContent: 'flex-end', paddingBottom: 6 }}>
            <View style={{ width: 44, height: 4, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.35)' }} />
          </Pressable>
          <Pressable accessibilityLabel="Show dock" onPress={wake} style={{ position: 'absolute', bottom: 0, left: '30%', right: '30%', height: insets.bottom + 26, alignItems: 'center', justifyContent: 'flex-start', paddingTop: 6 }}>
            <View style={{ width: 44, height: 4, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.35)' }} />
          </Pressable>
        </>
      )}

      {panels ? (
        <KeyboardDock>
          <View style={{ flex: 1 }} pointerEvents="box-none" />
          <YStack paddingBottom={insets.bottom} backgroundColor={colors.surface} onLayout={(e) => setPanelH(e.nativeEvent.layout.height)}>
            <XStack justifyContent="flex-end" paddingHorizontal="$2" paddingTop="$1">
              <Tap role="button" accessibilityLabel="Hide keyboard panels" onPress={() => (setKeys(false), setCompose(false))} width={40} height={32} alignItems="center" justifyContent="center">
                <Icon as={IconChevronDown} tone="muted" />
              </Tap>
            </XStack>
            {keys ? <VirtualKeyboard send={session.send} /> : null}
            {compose ? <ComposeBar send={session.send} /> : null}
          </YStack>
        </KeyboardDock>
      ) : null}

      <AppMenuSheet visible={menuOpen} app={win?.app ?? 'Menu'} items={snap.menu.items} canPress={full} onPress={(path) => session.pressMenu(path)} onRefresh={() => session.loadMenu()} onClose={() => setMenuOpen(false)} />
      <OptionSheet visible={sheet} title="Remote Desktop" onClose={() => setSheet(false)}>
        {full ? (
          <Group title="Pointer">
            <SegmentedRow label="Mode" options={MODES} value={gestureMode} onChange={(m) => setGestureMode(m)} />
            <ToggleRow title="Show Mac pointer" value={macPointer} onValueChange={(v) => session.send.cursorSet(v)} />
          </Group>
        ) : null}
        {/* The shown app's own text size (2026-11-16): ⌘+ / ⌘- posted into the app, exactly as a person would press them,
            and taken back when the window is given back. Only the apps whose ⌘= is a text zoom answer. */}
        {full && windowMode && win && snap.windows.zoomUnavailable !== win.id && zoomAllowed ? (
          <Group
            title="Text size"
            footer={
              // Why the hint matters: on a real screen a window that the app will not narrow leaves the text small for
              // a reason enlarging the font cannot fix — the app lays out for its own minimum width and the picture is
              // scaled down to fit the phone. Naming it here stops "I pressed + and nothing happened" (2026-11-16).
              snap.state?.clamped
                ? `${win?.app ?? 'This app'} lays out at ${Math.round(snap.state.clamped.minW)} pt (its own minimum) and is shown at ${Math.round(snap.state.clamped.scale * 100)}%, so its text is already as large as the picture allows. With the isolated Stage on, the width is the app's own and this makes a real difference.`
                : "The app's own zoom. Your Mac remembers the size for each app and starts its next window there; the window goes back to the app's own size when it is given back, and the phone never shrinks it below that."
            }>
            <XStack alignItems="center" gap="$2" paddingHorizontal="$3.5" paddingVertical="$2.5">
              <YStack flex={1} gap={2}>
                <Text color={colors.text} fontSize={15} fontWeight="600">{zoomSteps > 0 ? `Larger by ${zoomSteps}` : 'The app’s own size'}</Text>
                <Text color={colors.textMuted} fontSize={12}>{zoomSteps > 0 ? 'Up to 8 steps, then back down again.' : 'Nothing to undo: the phone only undoes what it enlarged.'}</Text>
              </YStack>
              <RoundButton as={IconMinus} label="Smaller text" disabled={zoomSteps === 0} onPress={zoomSteps > 0 ? () => (session.zoom('out'), wake()) : undefined} />
              <RoundButton as={IconPlus} label="Larger text" disabled={zoomSteps >= 8} onPress={zoomSteps < 8 ? () => (session.zoom('in'), wake()) : undefined} />
              {zoomSteps !== 0 ? <RoundButton as={IconRefresh} label="Back to the app's own size" onPress={() => (session.zoom('reset'), wake())} /> : null}
            </XStack>
          </Group>
        ) : null}
        {full ? (
          <Group title="Mac screen" footer="Goes black on the Mac while you are connected.">
            <ToggleRow title="Black out the Mac's screen" value={snap.state?.blackout === true} onValueChange={(v) => session.send.privacySet(v)} />
          </Group>
        ) : null}
        <Group title="Quality" footer={snap.state ? TIER_LABEL[snap.state.tier].hint : undefined}>
          <SegmentedRow label="Resolution" options={TIERS} value={snap.state?.tier ?? 'standard'} onChange={(t) => session.send.qualitySet(t, fpsPref)} />
          <SegmentedRow label="Frame rate" options={FPS_OPTIONS} value={liveFps === 60 ? '60' : '30'} hint={fpsPref === 60 && liveFps !== 60 ? 'This Mac keeps 30 fps until it is updated.' : '60 uses about half as much data again; smoother scrolling and dragging.'} onChange={(f) => (setFpsPref(f === '60' ? 60 : 30), session.setFps(f === '60' ? 60 : 30))} />
        </Group>
        {windowMode || (windowsOk && onChooseApp) ? (
          <Group title="Window">
            {windowMode && onChooseApp ? <ActionRow title="Choose another window" onPress={() => (setSheet(false), onChooseApp())} /> : null}
            {windowMode ? <ActionRow title="Look at the whole desktop" onPress={() => (setViewport(IDENTITY_VIEWPORT), session.selectDesktop(), setSheet(false))} /> : null}
            {!windowMode && windowsOk && onChooseApp ? <ActionRow title="Choose an app window" onPress={() => (setSheet(false), onChooseApp())} /> : null}
          </Group>
        ) : null}
        {displays.length > 1 && !windowMode ? (
          <Group title="Display">
            {displays.map((d) => (
              <ChoiceRow
                key={d.id}
                title={d.name || `Display ${d.id}`}
                hint={d.stage ? 'A screen of its own, shaped for a phone' : `${d.pixelWidth}×${d.pixelHeight}${d.isMain ? ' · main' : ''}`}
                selected={snap.state?.displayId === d.id}
                onPress={() => (setViewport(IDENTITY_VIEWPORT), session.send.displaySelect(d.id), setSheet(false))}
              />
            ))}
          </Group>
        ) : null}
        <Group title="View">
          <ToggleRow title="Landscape" value={landscape} onValueChange={setLandscape} />
          {full ? <ToggleRow title="App shortcuts" value={appToolbar} onValueChange={setAppToolbar} /> : null}
          <ToggleRow title="Connection stats" value={showStats} onValueChange={(v) => (setShowStats(v), v && session.send.statsRequest())} />
          {viewport.zoom > 1.01 ? <ActionRow title="Reset zoom" onPress={() => (setViewport(IDENTITY_VIEWPORT), setSheet(false))} /> : null}
        </Group>
        {canMove ? (
          <Group title="Clipboard (image / file)" footer="One at a time. Images up to 8 MB, files up to 50 MB. Only when you tap; the Mac shows a notice when something moved.">
            <ActionRow title="Send phone image to Mac" onPress={() => void startTransfer('send-image')} />
            <ActionRow title="Send a file to Mac…" onPress={() => void startTransfer('send-file')} />
            <ActionRow title="Take the Mac's clipboard image" onPress={() => void startTransfer('take-image')} />
            <ActionRow title="Take the Mac's clipboard file" onPress={() => void startTransfer('take-file')} />
          </Group>
        ) : null}
        <Group title="Clipboard (text)" footer={full ? undefined : 'Clipboard sync needs Control.'}>
          {full ? (
            <>
              <ToggleRow title="Sync automatically" value={clipboardSync} onValueChange={setClipboardSync} />
              <ActionRow
                title="Send phone clipboard to Mac"
                onPress={() => {
                  setSheet(false);
                  void Clipboard.getStringAsync().then((t) => t && session.send.clipboardSet(t));
                }}
              />
              <ActionRow
                title="Copy Mac clipboard to phone"
                onPress={() => {
                  awaitingClipboard.current = true;
                  session.send.clipboardGet();
                  setSheet(false);
                }}
              />
            </>
          ) : null}
        </Group>
      </OptionSheet>
    </View>
  );
}
