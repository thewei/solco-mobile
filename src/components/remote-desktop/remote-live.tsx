// [INPUT]: a live RdSession and its snapshot.
// [OUTPUT]: RemoteLive — the full-bleed session screen (Minimal Floating Capsule layout):
//           one auto-hiding top capsule (End, tappable App menu trigger, link status),
//           a single-channel prioritized notice slot (no overlapping banners),
//           one bottom dock (Touch/Trackpad toggle, Apps, Type, Keys, More — no floating side ball),
//           an on-demand shortcut tray, and a streamlined More sheet (4-tile quick grid + grouped controls + Clipboard sub-view).
// [POS]: Everything a connected user sees. It owns screen-level state only (viewport, gesture mode,
//        which panels are open); all Mac-facing behaviour lives in features/remote-desktop.
// [PROTOCOL]: 变更时更新此头部
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import * as ScreenOrientation from 'expo-screen-orientation';
import { StatusBar } from 'expo-status-bar';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Keyboard as SoftKeyboard, PixelRatio, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, { FadeInDown, FadeInUp, FadeOutDown, FadeOutUp, useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Text, XStack, YStack } from 'tamagui';

import { fillKey } from '@/components/fill-key';
import { Icon, type Glyph } from '@/components/icon';
import { KeyboardDock } from '@/components/keyboard-inset';
import { OptionSheet } from '@/components/option-sheet';
import { AppMenuSheet } from '@/components/remote-desktop/app-menu-sheet';
import { ActionRow, ChoiceRow, Group, SegmentedRow, ToggleRow } from '@/components/remote-desktop/remote-controls';
import { ComposeBar } from '@/components/remote-desktop/remote-keyboard';
import { RemoteSurface } from '@/components/remote-desktop/remote-surface';
import { VirtualKeyboard } from '@/components/remote-desktop/virtual-keyboard';
import { Tap } from '@/components/tap';
import type { RdTier } from '@/contracts/host-v3';
import { appShortcuts } from '@/features/remote-desktop/app-shortcuts';
import { DISPLAY_SIZE_ORDER, stageScalePercent, type DisplaySize } from '@/features/remote-desktop/display-size';
import { IDENTITY_VIEWPORT, type Viewport } from '@/features/remote-desktop/geometry';
import type { GestureMode, Swipe3 } from '@/features/remote-desktop/gestures';
import { APP_EXPOSE, KeyComposer, MISSION_CONTROL, SHOW_DESKTOP, SPACE_LEFT, SPACE_RIGHT, type Shortcut } from '@/features/remote-desktop/keys';
import { hydrateRdPrefs, useRdPrefs } from '@/features/remote-desktop/prefs-store';
import { TIER_LABEL } from '@/features/remote-desktop/quality';
import { FIT_GRACE_MS, type RdSession, type RdSnapshot } from '@/features/remote-desktop/session';
import { transferLine } from '@/features/remote-desktop/transfer-copy';
import { openSink, pickPhoneFile, readPhoneImage, transferDeviceSupported } from '@/features/remote-desktop/transfer-device';
import { useClipboardSync } from '@/features/remote-desktop/use-clipboard-sync';
import { useRdSelector } from '@/features/remote-desktop/use-remote-desktop';
import { ULTRA_STREAM_URL } from '@/lib/rd-ultra';
import {
  IconAdjustmentsHorizontal,
  IconAppWindow,
  IconArrowLeft,
  IconArrowsMaximize,
  IconArrowsMinimize,
  IconChevronDown,
  IconCommand,
  IconCopy,
  IconDeviceDesktop,
  IconEye,
  IconHandStop,
  IconKeyboard,
  IconLayoutGrid,
  IconMinus,
  IconPlus,
  IconPointer,
  IconRefresh,
  IconSwitchHorizontal,
  IconX,
} from '@/theme/glyphs';
import { colors, radii } from '@/theme/tokens';

const HIDE_AFTER_MS = 4_000;
const TOAST_MS = 1_800;

/** Three-finger swipes, as a Mac trackpad does them (natural direction: the content follows the fingers). */
const SWIPE3_KEY: Record<Swipe3, Shortcut> = { up: MISSION_CONTROL, down: APP_EXPOSE, left: SPACE_RIGHT, right: SPACE_LEFT };

/** Quick physical keys surfaced in the unified keyboard accessory bar above ComposeBar. */
const ACCESSORY_KEYS: readonly { label: string; code: string }[] = [
  { label: 'Esc', code: 'Escape' },
  { label: 'Tab', code: 'Tab' },
  { label: '←', code: 'ArrowLeft' },
  { label: '↓', code: 'ArrowDown' },
  { label: '↑', code: 'ArrowUp' },
  { label: '→', code: 'ArrowRight' },
];

const FPS_OPTIONS = [
  { value: '30', title: '30 fps' },
  { value: '60', title: '60 fps' },
] as const;
const TIERS = (['smooth', 'standard', 'high'] as RdTier[]).map((t) => ({ value: t, title: TIER_LABEL[t].title }));

/** ICE's selected candidate type, as the user knows the path: same network, hole-punched, or through a TURN relay. */
function pathLabel(type: string | undefined): string | null {
  switch (type) {
    case 'ultra':
      return 'Ultra';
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

function pathDotColor(type: string | undefined, isUltra: boolean): string {
  if (isUltra || type === 'ultra') return '#30D158'; // Apple System Green (Ultra native HEVC)
  if (type === 'relay') return '#FF9F0A'; // Apple System Orange (Relay)
  return '#0A84FF'; // Apple System Blue (Direct / P2P)
}

const DOCK_ITEM_W = 60;
const ROW_BOX = { maxWidth: '96%' as const, flexGrow: 0, flexShrink: 1, alignSelf: 'center' as const };
const GLASS_CHROME = {
  backgroundColor: 'rgba(18, 20, 26, 0.82)',
  borderWidth: StyleSheet.hairlineWidth,
  borderColor: 'rgba(255, 255, 255, 0.16)',
  shadowColor: '#000',
  shadowOpacity: 0.38,
  shadowRadius: 16,
  shadowOffset: { width: 0, height: 8 },
  elevation: 10,
} as const;
const rowContent = (padding: number, gap: number) => ({
  padding,
  gap,
  alignItems: 'center' as const,
  borderRadius: radii.pill,
  ...GLASS_CHROME,
});
const tickHaptic = () => void Haptics.selectionAsync().catch(() => {});

const ENTER_TOP = FadeInUp.springify().damping(22).stiffness(280).mass(0.8);
const EXIT_TOP = FadeOutUp.duration(150);
const ENTER_BOTTOM = FadeInDown.springify().damping(22).stiffness(280).mass(0.8);
const EXIT_BOTTOM = FadeOutDown.duration(150);

function Pill({ children, shrink = false }: { children: React.ReactNode; shrink?: boolean }) {
  return (
    <XStack
      alignItems="center"
      gap="$1"
      paddingHorizontal="$2"
      paddingVertical="$1.5"
      borderRadius={radii.pill}
      flexShrink={shrink ? 1 : 0}
      minWidth={0}
      style={GLASS_CHROME}>
      {children}
    </XStack>
  );
}

function formatBitrate(kbps: number): string {
  return kbps >= 1000 ? `${(kbps / 1000).toFixed(1)} Mbps` : `${Math.round(kbps)} kbps`;
}

/** Isolated Apple-style translucent telemetry card subscribed via useRdSelector so stats ticks never churn RemoteLive. */
const StatsHud = memo(function StatsHud({ session, top, onDismiss }: { session: RdSession; top: number; onDismiss: () => void }) {
  const { stats, rttMs, isUltra } = useRdSelector(
    session,
    (s) => ({
      stats: s.stats,
      rttMs: s.rttMs,
      isUltra: s.streamURL === ULTRA_STREAM_URL || s.stats?.pathType === 'ultra',
    }),
    (a, b) => a.stats === b.stats && a.rttMs === b.rttMs && a.isUltra === b.isUltra,
  );
  if (!stats) return null;
  const transport = isUltra ? 'Ultra HEVC' : pathLabel(stats.pathType) ?? 'WebRTC';
  const dot = pathDotColor(stats.pathType, isUltra);
  const tabular = { fontVariant: ['tabular-nums'] as ('tabular-nums')[] };
  return (
    <Animated.View entering={ENTER_TOP} exiting={EXIT_TOP} style={{ position: 'absolute', top, left: 12 }}>
      <Tap
        role="button"
        accessibilityLabel="Dismiss connection stats"
        onPress={() => (tickHaptic(), onDismiss())}
        paddingHorizontal="$3"
        paddingVertical="$2"
        borderRadius={radii.lg}
        style={GLASS_CHROME}>
        <YStack gap="$1">
          <XStack alignItems="center" gap="$1.5">
            <View style={{ width: 7, height: 7, borderRadius: 3.5, backgroundColor: dot }} />
            <Text color="#fff" fontSize={11} fontWeight="700">{transport}</Text>
            {rttMs != null ? (
              <Text color={colors.textMuted} fontSize={11} fontWeight="600" style={tabular}>{`${rttMs} ms`}</Text>
            ) : null}
          </XStack>
          <XStack alignItems="center" gap="$2.5">
            <Text color="#fff" fontSize={12} fontWeight="600" style={tabular}>{`${Math.round(stats.fps)} fps`}</Text>
            <Text color={colors.textMuted} fontSize={12} style={tabular}>{formatBitrate(stats.bitrateKbps)}</Text>
            <Text color={stats.framesDropped > 0 ? colors.attention : colors.textSubtle} fontSize={11} style={tabular}>{`drop ${stats.framesDropped}`}</Text>
            <Text color={colors.textSubtle} fontSize={11} style={tabular}>{`kf ${stats.keyframesSent}`}</Text>
          </XStack>
        </YStack>
      </Tap>
    </Animated.View>
  );
});

/** Isolated 2 s link-status badge so pong/rttMs/stats updates do not churn the RemoteLive tree. */
const LinkStatusMeta = memo(function LinkStatusMeta({ session, full, statsActive, onToggleStats }: { session: RdSession; full: boolean; statsActive: boolean; onToggleStats: () => void }) {
  const { linkMeta, dotColor } = useRdSelector(
    session,
    (s) => {
      const isUltra = s.streamURL === ULTRA_STREAM_URL || s.stats?.pathType === 'ultra';
      const label = isUltra ? 'Ultra' : pathLabel(s.stats?.pathType);
      const text = [label, s.rttMs != null ? `${s.rttMs} ms` : null, full ? null : 'View only'].filter(Boolean).join(' · ');
      return { linkMeta: text, dotColor: pathDotColor(s.stats?.pathType, isUltra) };
    },
    (a, b) => a.linkMeta === b.linkMeta && a.dotColor === b.dotColor,
  );
  if (!linkMeta) return null;
  return (
    <Tap
      role="button"
      accessibilityLabel="Toggle connection stats"
      hitSlop={8}
      onPress={() => (tickHaptic(), onToggleStats())}
      flexDirection="row"
      alignItems="center"
      gap={5}
      paddingHorizontal="$2"
      height={28}
      borderRadius={radii.pill}
      backgroundColor={statsActive ? colors.accentSoft : 'transparent'}
      flexShrink={1}>
      <View style={{ width: 7, height: 7, borderRadius: 3.5, backgroundColor: dotColor }} />
      <Text color={statsActive ? colors.accentText : colors.textMuted} fontSize={12} fontWeight="600" numberOfLines={1} flexShrink={1}>
        {linkMeta}
      </Text>
    </Tap>
  );
});

/** Isolated top capsule: subscribes directly to window list for swipe & index pill, with rubber-band drag and tap-vs-swipe guard. */
const TopCapsule = memo(function TopCapsule({
  session,
  top,
  full,
  windowMode,
  winId,
  winApp,
  canOpenAppMenu,
  showStats,
  onEnd,
  onOpenMenu,
  onToggleStats,
  onSwitched,
  onWake,
}: {
  session: RdSession;
  top: number;
  full: boolean;
  windowMode: boolean;
  winId: string | undefined;
  winApp: string | undefined;
  canOpenAppMenu: boolean;
  showStats: boolean;
  onEnd: () => void;
  onOpenMenu: () => void;
  onToggleStats: () => void;
  onSwitched: (appName: string) => void;
  onWake: () => void;
}) {
  const winList = useRdSelector(session, (s) => s.windows.windows);
  const count = windowMode ? (winList?.length ?? 0) : 0;
  const currentIdx = windowMode && winId && winList ? winList.findIndex((w) => w.id === winId) : -1;
  const hasMany = count > 1 && currentIdx >= 0;

  const swipeStartX = useRef<number | null>(null);
  const swipedRef = useRef(false);
  const dragX = useSharedValue(0);
  const dragStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: dragX.value }],
  }));

  const cycle = (dir: -1 | 1) => {
    if (!hasMany || !winList) return;
    const next = winList[(currentIdx + dir + winList.length) % winList.length];
    if (!next || next.id === winId) return;
    tickHaptic();
    session.selectWindow(next.id);
    onSwitched(next.app);
    onWake();
  };

  return (
    <Animated.View
      entering={ENTER_TOP}
      exiting={EXIT_TOP}
      style={{ position: 'absolute', top, left: 10, right: 10, alignItems: 'center' }}
      pointerEvents="box-none"
      onTouchStart={(e) => {
        if (!hasMany) return;
        swipeStartX.current = e.nativeEvent.pageX;
        swipedRef.current = false;
      }}
      onTouchMove={(e) => {
        const startX = swipeStartX.current;
        if (startX === null || !hasMany) return;
        const dx = e.nativeEvent.pageX - startX;
        if (Math.abs(dx) > 10) swipedRef.current = true;
        // Soft rubber-band shift capped at ±18 pt for tactile swipe-to-switch discoverability.
        dragX.value = Math.max(-18, Math.min(18, dx * 0.35));
      }}
      onTouchEnd={(e) => {
        const startX = swipeStartX.current;
        swipeStartX.current = null;
        dragX.value = withSpring(0, { damping: 20, stiffness: 320 });
        if (startX === null || !hasMany) return;
        const dx = e.nativeEvent.pageX - startX;
        if (Math.abs(dx) >= 32) {
          swipedRef.current = true;
          cycle(dx < 0 ? 1 : -1);
        }
      }}
      onTouchCancel={() => {
        swipeStartX.current = null;
        dragX.value = withSpring(0, { damping: 20, stiffness: 320 });
      }}>
      <Animated.View style={dragStyle}>
        <Pill shrink>
          <RoundButton as={IconX} label="End session" onPress={onEnd} />
          {windowMode && winApp ? (
            <Tap
              role="button"
              accessibilityLabel={canOpenAppMenu ? `${winApp} menu` : winApp}
              disabled={!canOpenAppMenu}
              onPress={
                canOpenAppMenu
                  ? () => {
                      if (swipedRef.current) {
                        swipedRef.current = false;
                        return;
                      }
                      tickHaptic();
                      onOpenMenu();
                    }
                  : undefined
              }
              flexDirection="row"
              alignItems="center"
              gap="$1"
              paddingHorizontal="$1.5"
              height={36}
              borderRadius={radii.pill}
              flexShrink={1}>
              {hasMany ? (
                <Text color="rgba(255,255,255,0.45)" fontSize={12} fontWeight="600" paddingHorizontal={1}>
                  ‹
                </Text>
              ) : null}
              <Text color={colors.text} fontSize={13} fontWeight="650" numberOfLines={1} flexShrink={1}>
                {winApp}
              </Text>
              {hasMany ? (
                <Text color={colors.textSubtle} fontSize={11} fontWeight="600" paddingHorizontal={2}>
                  {`${currentIdx + 1}/${count}`}
                </Text>
              ) : null}
              {canOpenAppMenu ? <Icon as={IconChevronDown} size="sm" tone="muted" /> : null}
              {hasMany ? (
                <Text color="rgba(255,255,255,0.45)" fontSize={12} fontWeight="600" paddingHorizontal={1}>
                  ›
                </Text>
              ) : null}
            </Tap>
          ) : (
            <Text color={colors.text} fontSize={13} fontWeight="650" paddingHorizontal="$1.5">
              Desktop
            </Text>
          )}
          <LinkStatusMeta session={session} full={full} statsActive={showStats} onToggleStats={onToggleStats} />
        </Pill>
      </Animated.View>
    </Animated.View>
  );
});

/** Isolated reconnecting banner so the 1 s fit-grace countdown never re-renders RemoteLive. */
const ReconnectingBanner = memo(function ReconnectingBanner({
  top,
  attempt,
  last,
  since,
  fitted,
  onEnd,
}: {
  top: number;
  attempt: number;
  last: string | undefined;
  since: number;
  fitted: boolean;
  onEnd: () => void;
}) {
  const fitLeft = useGraceLeft(fitted ? since : null);
  return (
    <Animated.View entering={ENTER_TOP} exiting={EXIT_TOP} pointerEvents="box-none" style={{ position: 'absolute', top, left: 16, right: 16, alignItems: 'center' }}>
      <Pill shrink>
        <ActivityIndicator color={colors.textMuted} style={{ marginLeft: 10 }} />
        <YStack paddingHorizontal="$2" flexShrink={1}>
          <Text color={colors.text} fontSize={13} fontWeight="600">
            Reconnecting to your Mac…
          </Text>
          {attempt > 1 ? (
            <Text color={colors.textMuted} fontSize={11}>{`Attempt ${attempt} · ${RECONNECT_REASON[last ?? ''] ?? 'retrying'}`}</Text>
          ) : null}
          {fitLeft ? (
            <Text color={colors.textMuted} fontSize={11}>{`The window goes back to its own size in ${fitLeft}`}</Text>
          ) : null}
        </YStack>
        <Tap role="button" accessibilityRole="button" accessibilityLabel="Cancel reconnecting" hitSlop={8} onPress={onEnd} height={36} paddingHorizontal="$3" borderRadius={radii.pill} alignItems="center" justifyContent="center" backgroundColor={colors.surfaceRaised}>
          <Text color={colors.text} fontSize={13} fontWeight="600">
            End
          </Text>
        </Tap>
      </Pill>
    </Animated.View>
  );
});

/** Isolated More sheet so viewport/bars/toast updates never reconcile sheet rows while closed or idle. */
const MoreSheet = memo(function MoreSheet({
  visible,
  tab,
  onTabChange,
  onClose,
  windowMode,
  windowsOk,
  hasChooseApp,
  full,
  landscape,
  blackout,
  clipboardSync,
  canMove,
  macPointer,
  canFit,
  fitWanted,
  sizePercent,
  displaySize,
  short,
  reading,
  canZoomText,
  zoomSteps,
  isUltra,
  tier,
  tierHint,
  fpsPref,
  liveFps,
  displays,
  displayId,
  onSelectDesktop,
  onChooseApp,
  onToggleLandscape,
  onToggleBlackout,
  onSetClipboardSync,
  onSendClipboard,
  onCopyMacClipboard,
  onStartTransfer,
  onSetMacPointer,
  onSetFit,
  onSetDisplaySize,
  onSetReading,
  onZoomText,
  onSetQuality,
  onSetFps,
  onSelectDisplay,
}: {
  visible: boolean;
  tab: 'main' | 'clipboard';
  onTabChange: (t: 'main' | 'clipboard') => void;
  onClose: () => void;
  windowMode: boolean;
  windowsOk: boolean;
  hasChooseApp: boolean;
  full: boolean;
  landscape: boolean;
  blackout: boolean;
  clipboardSync: boolean;
  canMove: boolean;
  macPointer: boolean;
  canFit: boolean;
  fitWanted: boolean;
  sizePercent: number | null;
  displaySize: DisplaySize;
  short: boolean;
  reading: boolean;
  canZoomText: boolean;
  zoomSteps: number;
  isUltra: boolean;
  tier: RdTier;
  tierHint: string | undefined;
  fpsPref: 30 | 60;
  liveFps: number | undefined;
  displays: readonly { id: string; name?: string; stage?: boolean; pixelWidth: number; pixelHeight: number; isMain?: boolean }[];
  displayId: string | undefined;
  onSelectDesktop: () => void;
  onChooseApp?: () => void;
  onToggleLandscape: () => void;
  onToggleBlackout: () => void;
  onSetClipboardSync: (v: boolean) => void;
  onSendClipboard: () => void;
  onCopyMacClipboard: () => void;
  onStartTransfer: (what: 'send-image' | 'send-file' | 'take-image' | 'take-file') => void;
  onSetMacPointer: (v: boolean) => void;
  onSetFit: (on: boolean) => void;
  onSetDisplaySize: (s: DisplaySize) => void;
  onSetReading: (v: boolean) => void;
  onZoomText: (dir: 'in' | 'out' | 'reset') => void;
  onSetQuality: (t: RdTier) => void;
  onSetFps: (f: 30 | 60) => void;
  onSelectDisplay: (id: string) => void;
}) {
  return (
    <OptionSheet visible={visible} title={tab === 'clipboard' ? 'Clipboard & Transfer' : 'Remote Desktop'} onClose={onClose}>
      {tab === 'clipboard' ? (
        <>
          <XStack paddingHorizontal="$4" paddingTop="$2">
            <Tap role="button" accessibilityLabel="Back to controls" onPress={() => onTabChange('main')} flexDirection="row" alignItems="center" gap="$1.5" paddingVertical="$1.5">
              <Icon as={IconArrowLeft} size="sm" tone="accent" />
              <Text color={colors.accentText} fontSize={13} fontWeight="650">
                Back to controls
              </Text>
            </Tap>
          </XStack>
          <Group title="Text clipboard" footer={full ? undefined : 'Clipboard sync needs Control.'}>
            {full ? (
              <>
                <ToggleRow title="Sync automatically" value={clipboardSync} onValueChange={onSetClipboardSync} />
                <ActionRow title="Send phone clipboard to Mac" onPress={onSendClipboard} />
                <ActionRow title="Copy Mac clipboard to phone" onPress={onCopyMacClipboard} />
              </>
            ) : null}
          </Group>
          {canMove ? (
            <Group title="Image & file" footer="One at a time. Images up to 8 MB, files up to 50 MB.">
              <ActionRow title="Send phone image to Mac" onPress={() => onStartTransfer('send-image')} />
              <ActionRow title="Send a file to Mac…" onPress={() => onStartTransfer('send-file')} />
              <ActionRow title="Take the Mac's clipboard image" onPress={() => onStartTransfer('take-image')} />
              <ActionRow title="Take the Mac's clipboard file" onPress={() => onStartTransfer('take-file')} />
            </Group>
          ) : null}
        </>
      ) : (
        <>
          <XStack gap="$2" paddingHorizontal="$4" paddingTop="$3">
            {windowMode ? (
              <QuickTile as={IconDeviceDesktop} label="Desktop" onPress={onSelectDesktop} />
            ) : windowsOk && hasChooseApp && onChooseApp ? (
              <QuickTile as={IconAppWindow} label="Apps" onPress={onChooseApp} />
            ) : null}
            <QuickTile as={landscape ? IconArrowsMinimize : IconArrowsMaximize} label="Landscape" active={landscape} onPress={onToggleLandscape} />
            {full ? <QuickTile as={IconEye} label="Blackout" active={blackout} onPress={onToggleBlackout} /> : null}
            <QuickTile as={IconCopy} label="Clipboard" active={clipboardSync} onPress={() => onTabChange('clipboard')} />
          </XStack>

          <Group title="Display & fit">
            {full ? <ToggleRow title="Show Mac pointer" value={macPointer} onValueChange={onSetMacPointer} /> : null}
            {canFit ? <ToggleRow title="Fit window to phone" hint="Resize the shown window to match this screen." value={fitWanted} onValueChange={onSetFit} /> : null}
            {sizePercent != null ? (
              <SegmentedRow label={`Stage width (${sizePercent}%)`} options={SIZE_OPTIONS} value={displaySize} onChange={onSetDisplaySize} />
            ) : null}
            {windowMode && (short || reading) ? (
              <ToggleRow title="Fill height (reading view)" hint="Scale the window to full height and pan horizontally." value={reading} onValueChange={onSetReading} />
            ) : null}
            {canZoomText ? (
              <XStack alignItems="center" gap="$2" paddingHorizontal="$3.5" paddingVertical="$2.5">
                <YStack flex={1} gap={2}>
                  <Text color={colors.text} fontSize={15} fontWeight="600">
                    {zoomSteps > 0 ? `Text size (+${zoomSteps})` : 'Text size (default)'}
                  </Text>
                  <Text color={colors.textMuted} fontSize={12}>
                    Remembered per app on your Mac.
                  </Text>
                </YStack>
                <RoundButton as={IconMinus} label="Smaller text" disabled={zoomSteps === 0} onPress={zoomSteps > 0 ? () => onZoomText('out') : undefined} />
                <RoundButton as={IconPlus} label="Larger text" disabled={zoomSteps >= 8} onPress={zoomSteps < 8 ? () => onZoomText('in') : undefined} />
                {zoomSteps !== 0 ? <RoundButton as={IconRefresh} label="Reset text size" onPress={() => onZoomText('reset')} /> : null}
              </XStack>
            ) : null}
          </Group>

          <Group title={isUltra ? 'Quality · Ultra HEVC' : 'Quality'} footer={tierHint}>
            <SegmentedRow label="Resolution" options={TIERS} value={tier} onChange={onSetQuality} />
            <SegmentedRow
              label="Frame rate"
              options={FPS_OPTIONS}
              value={liveFps === 60 ? '60' : '30'}
              hint={fpsPref === 60 && liveFps !== 60 ? 'This Mac keeps 30 fps until updated.' : '60 fps uses ~50% more bandwidth.'}
              onChange={(f) => onSetFps(f === '60' ? 60 : 30)}
            />
          </Group>

          {displays.length > 1 && !windowMode ? (
            <Group title="Display">
              {displays.map((d) => (
                <ChoiceRow
                  key={d.id}
                  title={d.name || `Display ${d.id}`}
                  hint={d.stage ? 'A screen of its own, shaped for a phone' : `${d.pixelWidth}×${d.pixelHeight}${d.isMain ? ' · main' : ''}`}
                  selected={displayId === d.id}
                  onPress={() => onSelectDisplay(d.id)}
                />
              ))}
            </Group>
          ) : null}
        </>
      )}
    </OptionSheet>
  );
});

/** Isolated bottom dock so unrelated state changes never recreate dock buttons. */
const BottomDock = memo(function BottomDock({
  bottom,
  full,
  windowMode,
  gestureMode,
  hasChooseApp,
  onToggleMode,
  onChooseApp,
  onMissionControl,
  onShowDesktop,
  onOpenCompose,
  onOpenKeys,
  onOpenMore,
}: {
  bottom: number;
  full: boolean;
  windowMode: boolean;
  gestureMode: GestureMode;
  hasChooseApp: boolean;
  onToggleMode: () => void;
  onChooseApp?: () => void;
  onMissionControl: () => void;
  onShowDesktop: () => void;
  onOpenCompose: () => void;
  onOpenKeys: () => void;
  onOpenMore: () => void;
}) {
  return (
    <Animated.View entering={ENTER_BOTTOM} exiting={EXIT_BOTTOM} style={{ position: 'absolute', bottom, left: 0, right: 0, alignItems: 'center', gap: 8 }} pointerEvents="box-none">
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={ROW_BOX} contentContainerStyle={rowContent(6, 2)} keyboardShouldPersistTaps="always">
        {full ? (
          <DockItem
            as={gestureMode === 'direct' ? IconHandStop : IconPointer}
            label={gestureMode === 'direct' ? 'Touch' : 'Pad'}
            active={gestureMode === 'trackpad'}
            onPress={onToggleMode}
          />
        ) : null}
        {windowMode && hasChooseApp && onChooseApp ? <DockItem as={IconAppWindow} label="Apps" onPress={onChooseApp} /> : null}
        {full && !windowMode ? (
          <>
            <DockItem as={IconLayoutGrid} label="Windows" onPress={onMissionControl} />
            <DockItem as={IconDeviceDesktop} label="Desktop" onPress={onShowDesktop} />
          </>
        ) : null}
        {full ? <DockItem as={IconKeyboard} label="Type" onPress={onOpenCompose} /> : null}
        {full ? <DockItem as={IconCommand} label="Keys" onPress={onOpenKeys} /> : null}
        <DockItem as={IconAdjustmentsHorizontal} label="More" onPress={onOpenMore} />
      </ScrollView>
    </Animated.View>
  );
});

function RoundButton({ as, label, onPress, active = false, disabled = false }: { as: Glyph; label: string; onPress?: () => void; active?: boolean; disabled?: boolean }) {
  return (
    <Tap
      key={fillKey(active)}
      role="button"
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={4}
      onPress={onPress ? () => (tickHaptic(), onPress()) : undefined}
      width={40}
      height={40}
      borderRadius={20}
      alignItems="center"
      justifyContent="center"
      opacity={disabled ? 0.35 : 1}
      backgroundColor={active ? colors.accentSoft : 'transparent'}>
      <Icon as={as} tone={active ? 'accent' : 'text'} />
    </Tap>
  );
}

function DockItem({ as, label, onPress, active = false }: { as: Glyph; label: string; onPress: () => void; active?: boolean }) {
  return (
    <Tap
      key={fillKey(active)}
      role="button"
      accessibilityLabel={label}
      onPress={() => (tickHaptic(), onPress())}
      width={DOCK_ITEM_W}
      height={52}
      flexShrink={0}
      borderRadius={radii.md}
      alignItems="center"
      justifyContent="center"
      gap={3}
      backgroundColor={active ? colors.accentSoft : 'transparent'}>
      <Icon as={as} tone={active ? 'accent' : 'text'} />
      <Text color={active ? colors.accentText : colors.textMuted} fontSize={10} fontWeight="600" numberOfLines={1} flexShrink={0}>
        {label}
      </Text>
    </Tap>
  );
}

function QuickTile({ as, label, active = false, onPress }: { as: Glyph; label: string; active?: boolean; onPress: () => void }) {
  return (
    <Tap
      key={fillKey(active)}
      flex={1}
      role="button"
      accessibilityLabel={label}
      onPress={() => (tickHaptic(), onPress())}
      paddingVertical="$2.5"
      paddingHorizontal="$1.5"
      borderRadius={radii.md}
      alignItems="center"
      justifyContent="center"
      gap="$1.5"
      backgroundColor={active ? colors.accentSoft : colors.surfaceRaised}
      borderWidth={1}
      borderColor={active ? colors.accent : colors.border}>
      <Icon as={as} size="sm" tone={active ? 'accent' : 'text'} />
      <Text color={active ? colors.accentText : colors.text} fontSize={11} fontWeight="650" numberOfLines={1}>
        {label}
      </Text>
    </Tap>
  );
}

/** The apps whose ⌘+ / ⌘- enlarges text (the Mac keeps the same allow list; mirrored so it is not offered elsewhere). */
const ZOOMABLE_APPS = new Set(['com.mitchellh.ghostty', 'com.apple.Terminal', 'com.googlecode.iterm2', 'com.microsoft.VSCode', 'com.todesktop.230313mzl4w4u92', 'dev.zed.Zed']);

const SIZE_SHORT: Record<DisplaySize, string> = { phone: 'Phone', larger: '480', default: '640', more: '960' };
const SIZE_OPTIONS = DISPLAY_SIZE_ORDER.map((value) => ({ value, title: SIZE_SHORT[value] }));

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

export function RemoteLive({
  session,
  snap,
  onEnd,
  windowsOk = false,
  mediaOk = false,
  flingOk = false,
  regionOk = false,
  nativeOk = false,
  onChooseApp,
}: {
  session: RdSession;
  snap: RdSnapshot;
  onEnd: () => void;
  /** The Mac offers window mode (`Info.capabilities.windows`). */
  windowsOk?: boolean;
  /** The Mac moves clipboard images and files (`Info.capabilities.clipboardMedia`). */
  mediaOk?: boolean;
  /** The Mac runs the glide after a flick (`Info.capabilities.scrollFling`). */
  flingOk?: boolean;
  /** The Mac captures just the zoomed-in block on request (`Info.capabilities.region`). */
  regionOk?: boolean;
  /** The Mac sends the whole picture at its display's own pixels on request (`Info.capabilities.native`). */
  nativeOk?: boolean;
  /** Open the Apps page over this session. */
  onChooseApp?: () => void;
}) {
  const insets = useSafeAreaInsets();
  const [viewport, setViewport] = useState<Viewport>(IDENTITY_VIEWPORT);
  const [short, setShort] = useState(false);
  const [reading, setReading] = useState(false);
  const [gestureMode, setGestureMode] = useState<GestureMode>('direct');
  const [bars, setBars] = useState(true);
  const [keys, setKeys] = useState(false);
  const [compose, setCompose] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [sheetTab, setSheetTab] = useState<'main' | 'clipboard'>('main');
  const [menuOpen, setMenuOpen] = useState(false);
  const [landscape, setLandscape] = useState(false);
  const [showStats, setShowStats] = useState(false);
  const [clampedDismissed, setClampedDismissed] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const edgeSwipeY = useRef<number | null>(null);
  const full = snap.mode === 'full';
  const windowMode = snap.state?.target === 'window';
  const win = snap.state?.window;
  const isUltra = snap.streamURL === ULTRA_STREAM_URL || snap.stats?.pathType === 'ultra';
  const offscreen = windowMode && win?.onScreen === false;
  const shortcuts = useMemo(() => new KeyComposer(session.send), [session]);
  const quickKeys = useRdPrefs((p) => p.quickKeys);
  const displaySize = useRdPrefs((p) => p.displaySize);
  const setDisplaySize = useRdPrefs((p) => p.setDisplaySize);
  const fpsPref = useRdPrefs((p) => p.fps);
  const setFpsPref = useRdPrefs((p) => p.setFps);
  const liveFps = snap.state?.fps;

  const askedFps = useRef(false);
  useEffect(() => {
    if (askedFps.current || snap.status !== 'live' || snap.reconnecting || liveFps == null) return;
    askedFps.current = true;
    if (fpsPref === 60 && liveFps !== 60) session.setFps(60);
  }, [session, snap.status, snap.reconnecting, fpsPref, liveFps]);

  const zoomSteps = snap.state?.zoom ?? 0;
  const zoomAllowed = win?.bundleId != null && ZOOMABLE_APPS.has(win.bundleId);
  const clipboardSync = useRdPrefs((p) => p.clipboardSync);
  const setClipboardSync = useRdPrefs((p) => p.setClipboardSync);
  useEffect(() => void hydrateRdPrefs(), []);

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
  const screen = useWindowDimensions();
  useEffect(() => {
    session.setViewport({
      w: Math.round(screen.width),
      h: Math.round(screen.height),
      scale: PixelRatio.get(),
      insets: { top: Math.round(insets.top), bottom: Math.round(insets.bottom), left: Math.round(insets.left), right: Math.round(insets.right) },
    });
  }, [session, screen.width, screen.height, insets.top, insets.bottom, insets.left, insets.right]);


  const canFit = windowMode && full && !snap.fit.blocked;
  const fillMode = reading ? 'height' : 'width';
  useEffect(() => {
    setReading(false);
    setClampedDismissed(null);
  }, [win?.id]);

  const clamped = windowMode ? snap.state?.clamped : undefined;
  const showClampedHint = clamped != null && snap.fit.wanted && !snap.state?.stage && clampedDismissed !== (win?.id ?? 'win');
  const frontApp = windowMode ? win?.bundleId : snap.state?.frontApp;
  const appKeys = full && frontApp ? appShortcuts(frontApp) : null;

  useEffect(() => session.setDisplaySize(displaySize), [session, displaySize]);
  const stageWidth = windowMode && snap.fit.wanted && full ? snap.state?.stageWidth : undefined;
  const sizePercent =
    stageWidth && snap.state?.stage
      ? stageScalePercent(
          { w: Math.round(screen.width), h: Math.round(screen.height), scale: PixelRatio.get(), insets: { top: Math.round(insets.top), bottom: Math.round(insets.bottom), left: Math.round(insets.left), right: Math.round(insets.right) } },
          stageWidth,
        )
      : null;

  useEffect(() => {
    if (locked) wake();
  }, [locked, wake]);

  const say = useCallback((text: string) => {
    setToast(text);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), TOAST_MS);
  }, []);

  const transfer = snap.transfer;
  const transferActive = transfer !== null && transfer.status !== 'done' && transfer.status !== 'failed';
  const canMove = full && mediaOk && transferDeviceSupported;
  const startTransfer = useCallback(
    async (what: 'send-image' | 'send-file' | 'take-image' | 'take-file') => {
      setSheet(false);
      setSheetTab('main');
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

  const awaitingClipboard = useRef(false);
  useEffect(() => {
    if (!snap.clipboardIn || !awaitingClipboard.current) return;
    awaitingClipboard.current = false;
    void Clipboard.setStringAsync(snap.clipboardIn.text);
  }, [snap.clipboardIn]);

  useClipboardSync(session, snap, full && clipboardSync, (dir) => say(dir === 'toMac' ? 'Clipboard sent to Mac' : 'Mac clipboard copied'));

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
  const wasReconnecting = useRef(false);
  useEffect(() => {
    const nowReconnecting = snap.reconnecting !== null;
    if (nowReconnecting && !wasReconnecting.current) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
    } else if (!nowReconnecting && wasReconnecting.current && snap.status === 'live') {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    }
    wasReconnecting.current = nowReconnecting;
  }, [snap.reconnecting, snap.status]);
  const panels = full && (keys || compose);
  const [panelH, setPanelH] = useState(0);
  const [softKb, setSoftKb] = useState(0);
  useEffect(() => {
    const show = SoftKeyboard.addListener('keyboardDidShow', (e) => setSoftKb(e.endCoordinates.height));
    const hide = SoftKeyboard.addListener('keyboardDidHide', () => setSoftKb(0));
    return () => (show.remove(), hide.remove());
  }, []);
  const reserve = panels ? panelH + Math.max(0, softKb - insets.bottom) : 0;
  const homeBar = windowMode && snap.fit.wanted && !snap.fit.blocked ? insets.bottom : 0;

  // Single-channel top notice priority: reconnecting > locked > transfer > degraded > clamped
  const topNoticeKind: 'locked' | 'transfer' | 'degraded' | 'clamped' | null = snap.reconnecting
    ? null
    : locked
      ? 'locked'
      : transfer
        ? 'transfer'
        : snap.degraded
          ? 'degraded'
          : showClampedHint && clamped
            ? 'clamped'
            : null;

  const canOpenAppMenu = windowMode && !snap.menu.unavailable;
  const swipeHintShown = useRef(false);
  useEffect(() => {
    if (!swipeHintShown.current && windowMode && (snap.windows.windows?.length ?? 0) > 1) {
      swipeHintShown.current = true;
      say('Swipe top bar to switch windows');
    }
  }, [windowMode, snap.windows.windows?.length, say]);

  const toggleStats = useCallback(() => {
    setShowStats((prev) => {
      const next = !prev;
      if (next) session.send.statsRequest();
      return next;
    });
    wake();
  }, [session, wake]);

  const handleTouchBegan = useCallback(() => {
    setBars(false);
    clearTimeout(hideTimer.current);
  }, []);

  const handleSwipe3 = useCallback(
    (dir: Swipe3) => {
      if (windowMode) return;
      shortcuts.shortcut(SWIPE3_KEY[dir]);
      say(SWIPE3_KEY[dir].label);
    },
    [windowMode, shortcuts, say],
  );

  const handleBackdropTap = useCallback(() => {
    setBars((prev) => {
      if (prev) {
        clearTimeout(hideTimer.current);
        return false;
      }
      wake();
      return true;
    });
  }, [wake]);

  const handleOpenMenu = useCallback(() => {
    setMenuOpen(true);
    wake();
  }, [wake]);

  const handleDockToggleMode = useCallback(() => {
    toggleMode();
    wake();
  }, [toggleMode, wake]);

  const handleMissionControl = useCallback(() => {
    shortcuts.shortcut(MISSION_CONTROL);
    wake();
  }, [shortcuts, wake]);

  const handleShowDesktop = useCallback(() => {
    shortcuts.shortcut(SHOW_DESKTOP);
    wake();
  }, [shortcuts, wake]);

  const handleOpenCompose = useCallback(() => {
    setKeys(false);
    setCompose(true);
  }, []);

  const handleOpenKeys = useCallback(() => {
    setCompose(false);
    setKeys(true);
  }, []);

  const handleOpenMore = useCallback(() => {
    setSheetTab('main');
    setSheet(true);
  }, []);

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
          onTouchBegan={handleTouchBegan}
          onSwipe3={handleSwipe3}
          onBackdropTap={handleBackdropTap}
        />
      </View>

      {showStats ? <StatsHud session={session} top={insets.top + 60} onDismiss={toggleStats} /> : null}

      {viewport.zoom > 1.01 ? (
        <View style={{ position: 'absolute', right: 12, bottom: insets.bottom + (panels ? 12 : 82) }}>
          <Tap role="button" accessibilityLabel="Reset zoom" onPress={() => setViewport(IDENTITY_VIEWPORT)} paddingHorizontal="$3" paddingVertical="$2" borderRadius={radii.pill} backgroundColor={colors.glass}>
            <Text color={colors.text} fontSize={12} fontWeight="600">{`${viewport.zoom.toFixed(1)}× · Reset`}</Text>
          </Tap>
        </View>
      ) : null}

      {/* Unified single-channel top notice slot — never overlaps */}
      {topNoticeKind ? (
        <View pointerEvents="box-none" style={{ position: 'absolute', top: insets.top + 60, left: 12, right: 12, alignItems: 'center' }}>
          {topNoticeKind === 'locked' ? (
            <Pill>
              <Text color={colors.text} fontSize={13} fontWeight="600" paddingHorizontal="$2">
                The Mac is locked
              </Text>
              {full && snap.state?.canUnlock ? (
                <Tap
                  role="button"
                  accessibilityRole="button"
                  accessibilityLabel="Unlock the Mac"
                  hitSlop={8}
                  onPress={() => (session.send.unlockRequest(), say('Unlocking the Mac…'), wake())}
                  height={36}
                  paddingHorizontal="$3"
                  borderRadius={radii.pill}
                  alignItems="center"
                  justifyContent="center"
                  backgroundColor={colors.accent}>
                  <Text color={colors.onAccent} fontSize={13} fontWeight="650">
                    Unlock
                  </Text>
                </Tap>
              ) : null}
            </Pill>
          ) : null}
          {topNoticeKind === 'transfer' && transfer ? (
            <Pill shrink>
              {transferActive ? <ActivityIndicator color={colors.textMuted} style={{ marginLeft: 8 }} /> : null}
              <Text color={transfer.status === 'failed' ? colors.danger : colors.text} fontSize={13} paddingHorizontal="$2" paddingVertical="$1" flexShrink={1}>
                {transferLine(transfer)}
              </Text>
              <Tap
                role="button"
                accessibilityRole="button"
                accessibilityLabel={transferActive ? 'Cancel transfer' : 'Dismiss'}
                hitSlop={8}
                onPress={() => (transferActive ? session.transferCancel() : session.transferDismiss())}
                width={36}
                height={36}
                borderRadius={18}
                alignItems="center"
                justifyContent="center">
                <Icon as={IconX} tone="muted" />
              </Tap>
            </Pill>
          ) : null}
          {topNoticeKind === 'degraded' ? (
            <Pill>
              <Text color={colors.attention} fontSize={12} fontWeight="600" paddingHorizontal="$2">
                Connection unstable…
              </Text>
            </Pill>
          ) : null}
          {topNoticeKind === 'clamped' && clamped ? (
            <Pill shrink>
              <Text color={colors.textMuted} fontSize={12} paddingHorizontal="$2" flexShrink={1} numberOfLines={2}>
                {`${win?.app ?? 'This app'} min width ${Math.round(clamped.minW)} pt (${Math.round(clamped.scale * 100)}%)`}
              </Text>
              {short && !reading ? (
                <Tap role="button" accessibilityLabel="Fill height" onPress={() => (setReading(true), setClampedDismissed(win?.id ?? 'win'))} height={30} paddingHorizontal="$2.5" borderRadius={radii.pill} alignItems="center" justifyContent="center" backgroundColor={colors.accentSoft}>
                  <Text color={colors.accentText} fontSize={11} fontWeight="650">
                    Fill height
                  </Text>
                </Tap>
              ) : null}
              <Tap role="button" accessibilityLabel="Dismiss width notice" hitSlop={8} onPress={() => setClampedDismissed(win?.id ?? 'win')} width={30} height={30} borderRadius={15} alignItems="center" justifyContent="center">
                <Icon as={IconX} size="sm" tone="muted" />
              </Tap>
            </Pill>
          ) : null}
        </View>
      ) : null}

      {toast || snap.notice ? (
        <Animated.View entering={ENTER_BOTTOM} exiting={EXIT_BOTTOM} pointerEvents="none" style={{ position: 'absolute', bottom: insets.bottom + 88, alignSelf: 'center', maxWidth: '86%' }}>
          <Pill>
            <Text color={colors.text} fontSize={13} paddingHorizontal="$2.5" paddingVertical="$1">
              {toast ?? snap.notice}
            </Text>
          </Pill>
        </Animated.View>
      ) : null}

      {snap.reconnecting ? (
        <ReconnectingBanner
          top={insets.top + 64}
          attempt={snap.reconnecting.attempt}
          last={snap.reconnecting.last}
          since={snap.reconnecting.since}
          fitted={snap.state?.fitted === true}
          onEnd={onEnd}
        />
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
                  <Text color={colors.onAccent} fontSize={14} fontWeight="650">
                    Bring it forward
                  </Text>
                </Tap>
              </YStack>
            ) : null}
          </View>
        </View>
      ) : null}

      {bars ? (
        <>
          <TopCapsule
            session={session}
            top={insets.top + 8}
            full={full}
            windowMode={windowMode}
            winId={win?.id}
            winApp={win?.app}
            canOpenAppMenu={canOpenAppMenu}
            showStats={showStats}
            onEnd={onEnd}
            onOpenMenu={handleOpenMenu}
            onToggleStats={toggleStats}
            onSwitched={say}
            onWake={wake}
          />

          {panels ? null : (
            <BottomDock
              bottom={insets.bottom + 10}
              full={full}
              windowMode={windowMode}
              gestureMode={gestureMode}
              hasChooseApp={Boolean(onChooseApp)}
              onToggleMode={handleDockToggleMode}
              onChooseApp={onChooseApp}
              onMissionControl={handleMissionControl}
              onShowDesktop={handleShowDesktop}
              onOpenCompose={handleOpenCompose}
              onOpenKeys={handleOpenKeys}
              onOpenMore={handleOpenMore}
            />
          )}
        </>
      ) : (
        <>
          <Pressable
            accessibilityLabel="Show toolbar"
            onPress={() => (tickHaptic(), wake())}
            onTouchStart={(e) => (edgeSwipeY.current = e.nativeEvent.pageY)}
            onTouchMove={(e) => {
              if (edgeSwipeY.current !== null && e.nativeEvent.pageY - edgeSwipeY.current > 12) {
                edgeSwipeY.current = null;
                tickHaptic();
                wake();
              }
            }}
            onTouchEnd={() => (edgeSwipeY.current = null)}
            style={{ position: 'absolute', top: 0, left: '22%', right: '22%', height: insets.top + 34, alignItems: 'center', justifyContent: 'flex-end', paddingBottom: 8 }}>
            <View style={{ width: 48, height: 4, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.42)' }} />
          </Pressable>
          {/* Anchored cleanly above the iOS Home Indicator so tapping/swiping up never collides with system home gesture */}
          <Pressable
            accessibilityLabel="Show dock"
            hitSlop={8}
            onPress={() => (tickHaptic(), wake())}
            onTouchStart={(e) => (edgeSwipeY.current = e.nativeEvent.pageY)}
            onTouchMove={(e) => {
              if (edgeSwipeY.current !== null && edgeSwipeY.current - e.nativeEvent.pageY > 12) {
                edgeSwipeY.current = null;
                tickHaptic();
                wake();
              }
            }}
            onTouchEnd={() => (edgeSwipeY.current = null)}
            style={{ position: 'absolute', bottom: Math.max(insets.bottom + 2, 10), left: '24%', right: '24%', height: 32, alignItems: 'center', justifyContent: 'center' }}>
            <View style={{ width: 48, height: 4, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.42)' }} />
          </Pressable>
        </>
      )}

      {panels ? (
        <KeyboardDock>
          <View style={{ flex: 1 }} pointerEvents="box-none" />
          <YStack paddingBottom={insets.bottom} backgroundColor={colors.surface} onLayout={(e) => setPanelH(e.nativeEvent.layout.height)}>
            {/* Unified Keyboard Accessory Bar: quick physical keys + app/pinned shortcuts + 1-tap Type/Full keys switch */}
            <XStack alignItems="center" paddingHorizontal="$2" paddingVertical="$1.5" gap="$1.5" borderTopWidth={StyleSheet.hairlineWidth} borderTopColor={colors.border}>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flex: 1 }} contentContainerStyle={{ gap: 6, alignItems: 'center' }} keyboardShouldPersistTaps="always">
                {compose
                  ? ACCESSORY_KEYS.map((k) => (
                      <Tap
                        key={k.code}
                        role="button"
                        accessibilityLabel={k.label}
                        onPress={() => (tickHaptic(), session.send.tapKey(k.code))}
                        minWidth={34}
                        height={30}
                        paddingHorizontal="$2"
                        borderRadius={radii.sm}
                        alignItems="center"
                        justifyContent="center"
                        backgroundColor={colors.surfaceRaised}>
                        <Text color={colors.text} fontSize={12} fontWeight="600">
                          {k.label}
                        </Text>
                      </Tap>
                    ))
                  : null}
                {(appKeys ?? []).map((q) => (
                  <Tap
                    key={`acc-app-${q.mods.join('+')}+${q.code}+${q.label}`}
                    role="button"
                    accessibilityLabel={q.label}
                    onPress={() => (tickHaptic(), shortcuts.shortcut(q))}
                    minWidth={38}
                    height={30}
                    paddingHorizontal="$2"
                    borderRadius={radii.sm}
                    alignItems="center"
                    justifyContent="center"
                    backgroundColor={colors.accentSoft}>
                    <Text color={colors.accentText} fontSize={12} fontWeight="600">
                      {q.label}
                    </Text>
                  </Tap>
                ))}
                {quickKeys.map((q) => (
                  <Tap
                    key={`acc-pin-${q.mods.join('+')}+${q.code}`}
                    role="button"
                    accessibilityLabel={q.label}
                    onPress={() => (tickHaptic(), shortcuts.shortcut(q))}
                    minWidth={38}
                    height={30}
                    paddingHorizontal="$2"
                    borderRadius={radii.sm}
                    alignItems="center"
                    justifyContent="center"
                    backgroundColor={colors.surfaceRaised}>
                    <Text color={colors.text} fontSize={12} fontWeight="600">
                      {q.label}
                    </Text>
                  </Tap>
                ))}
              </ScrollView>
              <Tap
                role="button"
                accessibilityLabel={compose ? 'Switch to full virtual keyboard' : 'Switch to text keyboard'}
                onPress={() => (tickHaptic(), setCompose(!compose), setKeys(compose))}
                height={30}
                paddingHorizontal="$2.5"
                borderRadius={radii.sm}
                alignItems="center"
                justifyContent="center"
                backgroundColor={colors.surfaceRaised}>
                <Text color={colors.accentText} fontSize={12} fontWeight="650">
                  {compose ? 'Full keys' : 'Type'}
                </Text>
              </Tap>
              <Tap role="button" accessibilityLabel="Hide keyboard panels" hitSlop={8} onPress={() => (setKeys(false), setCompose(false))} width={36} height={32} alignItems="center" justifyContent="center">
                <Icon as={IconChevronDown} tone="muted" />
              </Tap>
            </XStack>
            {keys ? <VirtualKeyboard send={session.send} /> : null}
            {compose ? <ComposeBar send={session.send} /> : null}
          </YStack>
        </KeyboardDock>
      ) : null}

      <AppMenuSheet visible={menuOpen} app={win?.app ?? 'Menu'} items={snap.menu.items} canPress={full} onPress={(path) => session.pressMenu(path)} onRefresh={() => session.loadMenu()} onClose={() => setMenuOpen(false)} />

      <MoreSheet
        visible={sheet}
        tab={sheetTab}
        onTabChange={setSheetTab}
        onClose={() => (setSheet(false), setSheetTab('main'))}
        windowMode={windowMode}
        windowsOk={windowsOk}
        hasChooseApp={Boolean(onChooseApp)}
        full={full}
        landscape={landscape}
        blackout={snap.state?.blackout === true}
        clipboardSync={clipboardSync}
        canMove={canMove}
        macPointer={macPointer}
        canFit={canFit}
        fitWanted={snap.fit.wanted}
        sizePercent={sizePercent}
        displaySize={displaySize}
        short={short}
        reading={reading}
        canZoomText={Boolean(full && windowMode && win && snap.windows.zoomUnavailable !== win.id && zoomAllowed)}
        zoomSteps={zoomSteps}
        isUltra={isUltra}
        tier={snap.state?.tier ?? 'standard'}
        tierHint={snap.state ? TIER_LABEL[snap.state.tier].hint : undefined}
        fpsPref={fpsPref}
        liveFps={liveFps}
        displays={displays}
        displayId={snap.state?.displayId}
        onSelectDesktop={() => (setViewport(IDENTITY_VIEWPORT), session.selectDesktop(), setSheet(false))}
        onChooseApp={onChooseApp ? () => (setSheet(false), onChooseApp()) : undefined}
        onToggleLandscape={() => setLandscape((v) => !v)}
        onToggleBlackout={() => session.send.privacySet(!(snap.state?.blackout === true))}
        onSetClipboardSync={setClipboardSync}
        onSendClipboard={() => {
          setSheet(false);
          setSheetTab('main');
          void Clipboard.getStringAsync().then((t) => t && session.send.clipboardSet(t));
        }}
        onCopyMacClipboard={() => {
          awaitingClipboard.current = true;
          session.send.clipboardGet();
          setSheet(false);
          setSheetTab('main');
        }}
        onStartTransfer={(w) => void startTransfer(w)}
        onSetMacPointer={(v) => session.send.cursorSet(v)}
        onSetFit={(on) => session.setFit(on)}
        onSetDisplaySize={setDisplaySize}
        onSetReading={setReading}
        onZoomText={(dir) => session.zoom(dir)}
        onSetQuality={(t) => session.send.qualitySet(t, fpsPref)}
        onSetFps={(f) => (setFpsPref(f), session.setFps(f))}
        onSelectDisplay={(id) => (setViewport(IDENTITY_VIEWPORT), session.send.displaySelect(id), setSheet(false))}
      />
    </View>
  );
}
