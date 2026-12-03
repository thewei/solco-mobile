// [INPUT]: ChatViewModel, NativeChatController, conversationId, optional seedDraft, openSubagent, and onReady.
// [OUTPUT]: NativeChatView — full native React Native Chat View + Dock + Composer + Sub-agent bottom sheet.
// [POS]: Native replacement for WebView-based ChatPageView on mobile; zero WebView / HTML bundle dependency.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';

import { Icon } from '@/components/icon';
import { Fade, Skeleton } from '@/components/motion';
import { OptionSheet } from '@/components/option-sheet';
import { PillButton } from '@/components/pill-button';
import type { ChatTurn, SubagentView } from '@/contracts/host-v3';
import type { NativeChatController } from '@/features/chat/chat-controller';
import type { ChatViewModel } from '@/features/chat/chat-view-model';
import { IconArrowDown, IconSparkles } from '@/theme/glyphs';
import { colors, motion, spacing, type as typeScale } from '@/theme/tokens';

import { NativeChatComposer } from './native-composer';
import { NativeChatDock } from './native-dock';
import { NativeTurnRow } from './native-turn';

export interface NativeChatViewProps {
  state: ChatViewModel;
  controller: NativeChatController;
  conversationId: string;
  seedDraft?: string;
  openSubagent?: string;
  onReady?: () => void;
}

export function NativeChatView({
  state,
  controller,
  conversationId,
  seedDraft = '',
  openSubagent,
  onReady,
}: NativeChatViewProps) {
  const listRef = useRef<FlatList<ChatTurn>>(null);
  const [atBottom, setAtBottom] = useState(true);
  // Mirror of atBottom for callbacks that must not re-create on every scroll event.
  const pinnedRef = useRef(true);
  const [unreadCount, setUnreadCount] = useState(0);
  const [composerFocused, setComposerFocused] = useState(false);
  const [externalDraft, setExternalDraft] = useState<{ seq: number; text: string } | null>(null);
  const [subagentSheet, setSubagentSheet] = useState<{ open: boolean; loading: boolean; view: SubagentView | null; error: string | null }>({
    open: false,
    loading: false,
    view: null,
    error: null,
  });

  const prevTurnCount = useRef(state.turns.length);
  const readyFired = useRef(false);
  const openedSubagentRef = useRef(false);

  // Signal ready immediately on mount (zero WebView warm-up latency)
  useEffect(() => {
    if (!readyFired.current) {
      readyFired.current = true;
      onReady?.();
    }
  }, [onReady]);

  // Unread bookkeeping when new turns arrive while the user is reading history.
  // Following the tail itself is onContentSizeChange's job (below).
  useEffect(() => {
    const count = state.turns.length;
    if (count > prevTurnCount.current && !atBottom) {
      setUnreadCount((n) => n + (count - prevTurnCount.current));
    }
    prevTurnCount.current = count;
  }, [state.turns.length, atBottom]);

  // Stay pinned to the tail while the content grows (first layout, lazily rendered
  // older rows, new turns, streaming text). A one-shot scrollToEnd after mount lands
  // on estimated row heights; following every growth does not.
  const followTail = useCallback((_w: number, h: number) => {
    if (!pinnedRef.current) return;
    // Measured, not estimated: scrollToEnd() works from guessed row heights, and a call made inside the layout event is
    // dropped by the native view. The next frame, with the real content height as the target (the native side clamps it
    // to the true end), lands on the last line.
    requestAnimationFrame(() => {
      if (pinnedRef.current) listRef.current?.scrollToOffset({ offset: h, animated: false });
    });
  }, []);

  // Open requested subagent once it appears in state
  const handleOpenSubagent = useCallback(
    async (id: string) => {
      setSubagentSheet({ open: true, loading: true, view: null, error: null });
      try {
        const view = await controller.openSubagent(id);
        setSubagentSheet({ open: true, loading: false, view, error: view.error ?? null });
      } catch (e) {
        setSubagentSheet({ open: true, loading: false, view: null, error: e instanceof Error ? e.message : String(e) });
      }
    },
    [controller],
  );

  useEffect(() => {
    if (openedSubagentRef.current || !openSubagent) return;
    if (state.subagents?.some((s) => s.id === openSubagent)) {
      openedSubagentRef.current = true;
      void handleOpenSubagent(openSubagent);
    }
  }, [openSubagent, state.subagents, handleOpenSubagent]);

  const handleScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    const distanceFromBottom = contentSize.height - (contentOffset.y + layoutMeasurement.height);
    const nearBottom = distanceFromBottom <= 64;
    pinnedRef.current = nearBottom;
    setAtBottom(nearBottom);
    if (nearBottom) setUnreadCount(0);
  }, []);

  const scrollToBottom = useCallback(() => {
    pinnedRef.current = true;
    setAtBottom(true);
    setUnreadCount(0);
    listRef.current?.scrollToEnd({ animated: true });
  }, []);

  const renderTurn = useCallback(
    ({ item, index }: { item: ChatTurn; index: number }) => {
      const isLast = index === state.turns.length - 1;
      return (
        <NativeTurnRow
          turn={item}
          echoPending={isLast && Boolean(state.echoPending)}
          subagents={state.subagents}
          onEditUser={
            state.readOnly
              ? undefined
              : (text) => setExternalDraft((prev) => ({ seq: (prev?.seq ?? 0) + 1, text }))
          }
          onOpenSubagent={state.features.subagentDrawer ? (id) => void handleOpenSubagent(id) : undefined}
        />
      );
    },
    [state.turns.length, state.echoPending, state.subagents, state.readOnly, state.features.subagentDrawer, handleOpenSubagent],
  );

  const isEmpty = state.turns.length === 0;

  return (
    <View style={[styles.root, { backgroundColor: colors.canvas }]}>
      <View style={styles.listArea}>
        {state.loading && isEmpty ? (
          <Fade style={styles.skeletonWrap}>
            {/* Message-shaped blocks, not a spinner: the page keeps the layout the conversation will fill. */}
            <Skeleton width="38%" height={14} />
            <Skeleton width="86%" height={64} radius={14} />
            <Skeleton width="62%" height={14} />
            <Skeleton width="92%" height={96} radius={14} />
            <Skeleton width="48%" height={14} />
          </Fade>
        ) : isEmpty ? (
          <View style={styles.centerState}>
            {!state.draft ? (
              <>
                <Icon as={IconSparkles} size="md" tone="muted" />
                <Text style={{ color: colors.textMuted, fontSize: typeScale.small.fontSize, textAlign: 'center' }}>
                  {state.waiting ? `Starting ${state.provider || 'Agent'}…` : 'Start the conversation below.'}
                </Text>
                {state.disposition === 'terminal' ? (
                  <PillButton label="Open Terminal" tone="tonal" compact onPress={() => controller.openTerminal()} />
                ) : null}
              </>
            ) : null}
          </View>
        ) : (
          <FlatList
            ref={listRef}
            data={state.turns}
            keyExtractor={(_, idx) => `turn-${idx}`}
            renderItem={renderTurn}
            contentContainerStyle={styles.listContent}
            onScroll={handleScroll}
            onContentSizeChange={followTail}
            scrollEventThrottle={100}
            keyboardShouldPersistTaps="handled"
            ListHeaderComponent={
              state.hasOlder ? (
                <View style={styles.olderWrap}>
                  <PillButton label="Earlier messages" tone="soft" compact onPress={() => controller.older()} />
                </View>
              ) : null
            }
          />
        )}

        {!atBottom && state.turns.length > 0 ? (
          // Fades in and out with the scroll position instead of blinking (Reanimated honours reduce-motion).
          <Animated.View entering={FadeIn.duration(motion.enterMs)} exiting={FadeOut.duration(motion.exitMs)} style={styles.jumpWrap}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Jump to latest"
            onPress={scrollToBottom}
            style={[
              styles.jumpBtn,
              { backgroundColor: colors.surface, borderColor: colors.borderStrong },
            ]}>
            <Icon as={IconArrowDown} size="sm" tone="text" />
            {unreadCount > 0 ? (
              <View style={[styles.jumpBadge, { backgroundColor: colors.accent }]}>
                <Text style={{ color: colors.onAccent, fontSize: typeScale.micro.fontSize, lineHeight: typeScale.micro.fontSize + 2, fontWeight: '700' }}>
                  {unreadCount > 99 ? '99+' : unreadCount}
                </Text>
              </View>
            ) : null}
          </Pressable>
          </Animated.View>
        ) : null}
      </View>

      {!state.readOnly ? (
        <>
          <NativeChatDock
            state={state}
            composerFocused={composerFocused}
            onAnswer={async (id, opt) => {
              await controller.answerInteraction(id, opt);
            }}
            onAnswerMulti={async (id, opts) => {
              await controller.answerInteractionMulti(id, opts);
            }}
            onAnswerText={async (id, opt, txt) => {
              await controller.answerInteractionText(id, opt, txt);
            }}
            onCancelQueued={async () => {
              await controller.cancelQueued();
            }}
            onCancelQueuedItem={async (id) => {
              await controller.cancelQueuedItem(id);
            }}
            onEditQueuedItem={async (id, txt) => {
              await controller.editQueuedItem(id, txt);
            }}
            onReorderQueued={async (id, to) => {
              await controller.reorderQueued(id, to);
            }}
            onCutInQueued={async (id, txt) => {
              await controller.cancelQueuedItem(id);
              await controller.interruptAndSend(txt);
            }}
            onOpenTerminal={() => controller.openTerminal()}
          />
          <NativeChatComposer
            conversationId={conversationId}
            state={state}
            seedDraft={seedDraft}
            externalDraft={externalDraft}
            onFocusChange={setComposerFocused}
            onSend={async (txt) => {
              await controller.send(txt);
            }}
            onInterruptAndSend={async (txt) => {
              await controller.interruptAndSend(txt);
            }}
            onStop={async () => {
              await controller.stop();
            }}
            onLoadCatalog={() => controller.catalog()}
            onSwitchModel={async (id) => {
              await controller.switchModel(id);
            }}
            onListFiles={(tok) => controller.files(tok)}
            onPickAttachment={() => controller.pickAttachment()}
          />
        </>
      ) : null}

      {/* Read-only Sub-agent drawer */}
      <OptionSheet
        visible={subagentSheet.open}
        title={subagentSheet.view?.subagent.description || subagentSheet.view?.subagent.type || 'Sub-agent'}
        onClose={() => setSubagentSheet((s) => ({ ...s, open: false }))}>
        {subagentSheet.loading ? (
          <View style={styles.sheetCenter}>
            <ActivityIndicator size="small" color={colors.textMuted} />
          </View>
        ) : subagentSheet.error ? (
          <Text style={{ color: colors.danger, fontSize: typeScale.small.fontSize }}>{subagentSheet.error}</Text>
        ) : subagentSheet.view ? (
          <ScrollView style={{ maxHeight: 420 }} contentContainerStyle={{ gap: 10, paddingBottom: 16 }}>
            <Text style={{ color: colors.textMuted, fontSize: typeScale.micro.fontSize }}>
              {subagentSheet.view.subagent.provider} · {subagentSheet.view.subagent.status} · {subagentSheet.view.subagent.toolCalls} tool calls
            </Text>
            {subagentSheet.view.turns.map((turn, idx) => (
              <NativeTurnRow key={idx} turn={turn} />
            ))}
          </ScrollView>
        ) : null}
      </OptionSheet>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  listArea: { flex: 1, position: 'relative' },
  listContent: { paddingHorizontal: spacing.screen, paddingTop: 10, paddingBottom: 16, gap: 6 },
  centerState: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 10 },
  olderWrap: { alignItems: 'center', paddingBottom: 12 },
  skeletonWrap: { flex: 1, padding: spacing.screen, paddingTop: 16, gap: 12 },
  jumpWrap: { position: 'absolute', right: 16, bottom: 14 },
  jumpBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
  },
  jumpBadge: {
    position: 'absolute',
    top: -6,
    right: -4,
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    paddingHorizontal: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheetCenter: { paddingVertical: 28, alignItems: 'center' },
});
